// Run from apps/web with Node 24: node --import tsx tests/issue29-avatar.browser.ts
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { displayFixture, fixtureBrand } from './issue22-display-fixture';

process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
const baselineStyles = process.env.ISSUE29_BASELINE_CSS;
const phase = baselineStyles ? 'before' : 'after';
const output = process.env.ISSUE29_ARTIFACT_DIR;
if (output) await mkdir(output, { recursive: true });

const styles = (await Promise.all([
  'packages/design-tokens/tokens.css',
  'apps/web/src/style.css',
  'apps/web/src/home.css',
  'apps/web/src/home-assistant-controls.css',
  'apps/web/src/member-shell.css',
  'apps/web/src/round9.css',
  baselineStyles ?? 'apps/web/src/display-board.css',
].map(file => readFile(file, 'utf8')))).join('\n');
const people = [
  'Ada', 'Mikkel', 'Robin', 'Sofia', 'Alexandria Eksempel Langt Familienavn',
].map((displayName, index) => ({
  id: `synthetic-avatar-${index}`,
  displayName,
  photo: index === 4 ? { revision: 1, url96: '/profile.webp', url512: '/profile.webp' } : null,
}));
const scenarios = [
  { name: 'display-portrait', width: 800, height: 1280 },
  { name: 'display-portrait', width: 1200, height: 1920 },
  { name: 'display-landscape', width: 1920, height: 1080 },
  { name: 'home-desktop', width: 1440, height: 900 },
  { name: 'home-mobile', width: 390, height: 844 },
];
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1, reducedMotion: 'reduce' });
  await page.route('http://synthetic.invalid/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith('/fonts/')) return route.fulfill({ body: await readFile(`apps/web/public${path}`) });
    if (path === '/profile.webp') return route.fulfill({
      contentType: 'image/webp', body: await readFile('apps/web/src/assets/avatars/avatar-01.webp'),
    });
    if (path.endsWith('.png')) return route.fulfill({
      contentType: 'image/png', body: await readFile('apps/web/src/assets/nordic-dusk-v2.png'),
    });
    return route.abort();
  });

  for (const { name, width, height } of scenarios) for (const theme of ['light', 'dark'] as const) {
    const key = `${name}-${width}x${height}-${theme}`;
    const member = name.startsWith('home');
    const mobile = name === 'home-mobile';
    const orientation = name === 'display-portrait' ? 'portrait' : 'landscape';
    const hub = displayFixture({ member, mobile, theme, orientation, empty: true, fixturePeople: people });
    const shell = member
      ? `<div class="member-shell"><header class="sidebar">${fixtureBrand()}</header><div class="main-wrap"><main class="member-main">${hub}</main></div></div>`
      : `<div class="display-page family-display-page"><header class="display-header"><div>${fixtureBrand()}</div></header><main class="display-main"><div class="display-ordered-card">${hub}</div></main></div>`;
    await page.setViewportSize({ width, height });
    await page.setContent(`<!doctype html><html lang="nb" data-theme="${theme}"><head><base href="http://synthetic.invalid/"><style>${styles}</style></head><body><div id="root">${shell}</div></body></html>`);
    await page.evaluate('globalThis.__name = fn => fn');
    await page.evaluate(() => document.fonts.ready);

    const measurements = await page.locator(mobile ? '.hub-identities button' : '.hub-person-identity').evaluateAll(identities => identities.map(identity => {
      const avatar = identity.querySelector<HTMLElement>('.avatar')!;
      const image = avatar.querySelector('img');
      const range = document.createRange();
      range.selectNodeContents(avatar);
      const circle = avatar.getBoundingClientRect();
      const content = image?.getBoundingClientRect() ?? range.getBoundingClientRect();
      const label = identity.querySelector('.hub-person-name strong, :scope > strong')!;
      return {
        label: label.textContent,
        labelWidth: label.getBoundingClientRect().width,
        labelScrollWidth: label.scrollWidth,
        withinViewport: identity.getBoundingClientRect().right <= innerWidth + 1,
        initial: avatar.textContent?.trim(),
        photoLoaded: Boolean(image?.complete && image.naturalWidth > 0),
        width: circle.width,
        height: circle.height,
        fontSize: getComputedStyle(avatar).fontSize,
        lineHeight: getComputedStyle(avatar).lineHeight,
        insets: [content.left - circle.left, content.top - circle.top, circle.right - content.right, circle.bottom - content.bottom] as const,
      };
    }));

    assert.deepEqual(measurements.map(item => item.label?.trim()), people.map(person => person.displayName), key);
    assert.deepEqual(measurements.slice(0, 4).map(item => item.initial), ['A', 'M', 'R', 'S'], key);
    assert.ok(measurements[4]?.photoLoaded, `${key}: profile image loaded`);
    for (const { width, height, insets, initial, withinViewport, labelWidth, labelScrollWidth, ...details } of measurements) {
      const context = `${key}: ${JSON.stringify({ initial, width, height, insets, ...details })}`;
      assert.ok(width >= 30 && Math.abs(width - height) <= 1, `square avatar: ${context}`);
      assert.ok(withinViewport && labelScrollWidth <= labelWidth + 1, `name fits: ${context}`);
      if (phase === 'after') {
        assert.ok(insets.every(inset => inset >= -1), `avatar content stays inside the circle: ${context}`);
        const [left, top, right, bottom] = insets;
        assert.ok(Math.abs(left - right) <= 2 && Math.abs(top - bottom) <= 3, `avatar content is centered: ${context}`);
      }
    }
    if (phase === 'before' && key === 'display-portrait-800x1280-light') {
      assert.ok(measurements.slice(0, 4).every(item => item.insets[3] < -1), 'baseline reproduces clipping below every initial');
    }

    if (output) await page.screenshot({ path: resolve(output, `${phase}-${key}.png`) });
    console.log(`PASS ${phase} ${key} ${JSON.stringify(measurements[0])}`);
  }
} finally {
  await browser.close();
}
