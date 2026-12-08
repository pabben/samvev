import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";

const baseURL = process.env.BASE_URL ?? "http://127.0.0.1:4173";
const screenshots = process.env.CALENDAR_SCREENSHOT_DIR;
const household = "/api/v1/households/fixture-household";
const calendars = household + "/calendar-connections";
const lastSync = "2026-12-08T09:45:00Z";

async function mockCalendars(page, locale, theme) {
  const source = {
    id: "fixture-ics-source", name: "Kalenderabonnement", bridgeKind: "direct",
    enabled: true, revision: 1, available: true, purpose: "calendar", freshness: "current",
    lastSyncSucceededAt: lastSync, syncWindowDays: { past: 28, future: 364 },
    appliesTo: { household: true, personIds: [] },
    visibility: { household: true, personIds: [], displayIds: [] },
  };
  const connection = {
    id: "fixture-ics", name: "Eksempelkalender", provider: "ics", bridgeKind: "direct",
    ownerAccountId: "fixture-account", state: "connected", revision: 1, syncIntervalMinutes: 15,
    lastSyncSucceededAt: lastSync, nextSyncAt: "2026-12-08T10:00:00Z",
    errorCode: null, disconnectedAt: null, canShare: false, sources: [source],
  };
  const ha = {
    ...connection, id: "fixture-ha", name: "Eksempel via Home Assistant",
    provider: "home_assistant", accountLabel: "Eksempelkonto",
    sources: [{ ...source, id: "fixture-ha-source", name: "Felleskalender via HA" }],
  };
  const updates = [];
  const member = {
    id: "fixture-member", household_id: "fixture-household", person_id: "fixture-person",
    age_group: "adult", calendar_access: true, role_preset: "member",
    capabilities: ["household.view"], revision: 1, display_ids: [],
    household_name: "Demohusholdning", timezone: "Europe/Oslo",
    household_locale: locale, display_name: "Mina Eksempel",
  };
  const responses = new Map([
    ["/api/v1/setup/status", { claimed: true, demo: false, demoAvailable: false, locale }],
    ["/api/v1/me", {
      account: { id: "fixture-account", installation_id: "fixture-installation", email: "mina@example.test", locale, theme },
      memberships: [member], csrfToken: "synthetic-fixture",
    }],
    [household + "/people", { people: [] }],
    [household + "/displays", { displays: [] }],
    [household + "/messages", { messages: [] }],
    [household + "/dashboard", { upcomingBirthday: null }],
    [household + "/settings", { show_upcoming_birthday: false, revision: 1 }],
    [calendars + "/readiness", {
      providers: Object.fromEntries(["ics", "google", "microsoft", "home_assistant"].map(provider => [
        provider, { configured: provider === "ics" || provider === "home_assistant", redirectUri: null },
      ])),
    }],
  ]);
  await page.route("**/api/v1/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === calendars) return route.fulfill({ json: { connections: [connection, ha] } });
    if (path === calendars + "/fixture-ics/sync-schedule" && request.method() === "PATCH") {
      const update = request.postDataJSON();
      if (update.expectedRevision !== connection.revision || ![5, 15].includes(update.syncIntervalMinutes)) {
        return route.fulfill({ status: 409, json: { error: { code: "REVISION_CONFLICT" } } });
      }
      updates.push(update);
      connection.revision++;
      connection.syncIntervalMinutes = update.syncIntervalMinutes;
      connection.nextSyncAt = update.syncIntervalMinutes === 5 ? "2026-12-08T09:50:00Z" : "2026-12-08T10:00:00Z";
      return route.fulfill({ json: { connection } });
    }
    if (path === calendars + "/fixture-ics/sync" && request.method() === "POST") {
      connection.lastSyncSucceededAt = "2026-12-08T10:05:00Z";
      return route.fulfill({ json: { connection } });
    }
    const response = responses.get(path);
    return response ? route.fulfill({ json: response }) :
      route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });
  return updates;
}

const browser = await chromium.launch();
try {
  if (screenshots) await mkdir(screenshots, { recursive: true });
  for (const scenario of [
    { name: "mobile-light", width: 390, height: 844, theme: "light", locale: "nb" },
    { name: "mobile-dark", width: 390, height: 844, theme: "dark", locale: "nb" },
    { name: "desktop-light", width: 1440, height: 900, theme: "light", locale: "nb" },
    { name: "mobile-english", width: 390, height: 844, theme: "light", locale: "en" },
  ]) {
    const { name, width, height, theme, locale } = scenario;
    const mobile = width === 390;
    const page = await browser.newPage({
      baseURL, viewport: { width, height }, isMobile: mobile, hasTouch: mobile,
      colorScheme: theme, timezoneId: "Europe/Oslo",
    });
    try {
      const updates = await mockCalendars(page, locale, theme);
      await page.goto("/?tab=integrations");
      const card = page.locator(".integration-card").filter({ has: page.getByRole("heading", { name: "Eksempelkalender", exact: true }) });
      const ha = page.locator(".integration-card").filter({ has: page.getByRole("heading", { name: "Eksempel via Home Assistant", exact: true }) });
      const interval = card.getByLabel(locale === "nb" ? "Se etter oppdateringer" : "Check for updates");
      const hint = card.locator(".calendar-ics-delay");
      const next = card.getByText(locale === "nb" ? "Neste planlagte oppdatering:" : "Next planned update:", { exact: false });
      const sync = card.getByRole("button", { name: locale === "nb" ? "Synkroniser aktiviteter nå" : "Sync activities now" });
      await expect(interval).toHaveValue("15");
      const appliesTo = locale === "nb" ? "Gjelder: Husstanden" : "Applies to: The household";
      await expect(card.getByText(appliesTo, { exact: true })).toBeVisible();
      await expect(hint).toContainText(locale === "nb" ? "Google kan bruke flere timer" : "Google can take hours");
      await expect(ha).toContainText(locale === "nb" ? "Home Assistants egen hentefrekvens" : "own refresh interval");
      await expect(ha.locator(".calendar-ics-schedule")).toHaveCount(0);
      const times = (iso) => new Intl.DateTimeFormat(locale, { timeZone: "Europe/Oslo", timeStyle: "short" }).format(new Date(iso));
      await expect(card).toContainText(times(lastSync));
      await expect(next).toContainText(times("2026-12-08T10:00:00Z"));
      const control = await interval.boundingBox();
      const nextUpdate = await next.boundingBox();
      const button = await sync.boundingBox();
      assert.ok(control && nextUpdate && button && button.height >= 44 && button.width >= 44);
      if (mobile) {
        const contentWidth = await card.locator(".calendar-ics-schedule").evaluate(node => {
          const style = getComputedStyle(node);
          return node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        });
        assert.ok(control.height >= 44 && Math.abs(control.width - contentWidth) < 1);
        assert.ok(nextUpdate.y >= control.y + control.height);
        const lines = await hint.evaluate(node => node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight));
        assert.ok(lines <= 2.02, `${name}: delay hint uses ${lines} lines`);

        for (const [value, revision, nextTime] of [[5, 1, "2026-12-08T09:50:00Z"], [15, 2, "2026-12-08T10:00:00Z"]]) {
          const saved = page.waitForResponse(response => response.url().endsWith("/sync-schedule") && response.request().method() === "PATCH");
          await interval.selectOption(String(value));
          assert.equal((await saved).status(), 200);
          assert.deepEqual(updates.at(-1), { expectedRevision: revision, syncIntervalMinutes: value });
          await expect(next).toContainText(times(nextTime));
          await page.reload();
          await expect(interval).toHaveValue(String(value));
          await expect(next).toContainText(times(nextTime));
        }
        assert.equal(updates.length, 2);
      } else {
        assert.ok(nextUpdate.x >= control.x + control.width);
      }

      if (screenshots && locale === "nb") {
        await card.evaluate(node => {
          node.scrollIntoView({ block: "start", behavior: "instant" });
          window.scrollBy(0, -14);
        });
        const box = await card.boundingBox();
        assert.ok(box && box.y >= 0 && box.y + box.height < height - (mobile ? 72 : 0));
        await page.screenshot({ path: join(screenshots, `ics-sync-delay-${name}.png`), animations: "disabled" });
      }

      if (mobile) {
        const synced = page.waitForResponse(response => response.url().endsWith("/fixture-ics/sync") && response.request().method() === "POST");
        await sync.click();
        assert.equal((await synced).status(), 200);
        await expect(card).toContainText(times("2026-12-08T10:05:00Z"));
      }
      console.log(`PASS ${name} ${width}×${height}`);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
