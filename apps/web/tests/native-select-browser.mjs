import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";

const baseURL = process.env.BASE_URL ?? "http://127.0.0.1:4173";
const screenshots = process.env.SELECT_SCREENSHOT_DIR;
const member = {
  id: "fixture-membership", household_id: "fixture-household", person_id: "fixture-person",
  role_preset: "member", capabilities: ["household.view"], revision: 1,
  household_name: "Demohusholdning", timezone: "Europe/Oslo", household_locale: "nb",
  display_name: "Mina Eksempel", display_ids: [],
};
const person = { id: member.person_id, displayName: member.display_name, ageGroup: "adult" };

async function mockMemberApi(page, initialTheme, signedIn = true) {
  let theme = initialTheme;
  const responses = new Map([
    ["/setup/status", { claimed: true, demo: false, demoAvailable: false, locale: "nb" }],
    ["/households/fixture-household/people", { people: [{
      id: person.id, display_name: person.displayName, age_group: person.ageGroup,
      role_preset: member.role_preset, display_ids: [],
    }] }],
    ["/households/fixture-household/displays", { displays: [] }],
    ["/households/fixture-household/messages", { messages: [] }],
    ["/households/fixture-household/dashboard", { upcomingBirthday: null }],
    ["/households/fixture-household/settings", { show_upcoming_birthday: false, revision: 1 }],
    ["/households/fixture-household/home", {
      household: { id: member.household_id, name: member.household_name, timezone: member.timezone, locale: "nb" },
      viewer: { personId: person.id, membershipId: member.id }, people: [person],
      items: [], messages: [], upcomingBirthday: null, serverNow: "2026-12-08T10:00:00.000Z",
    }],
    ["/households/fixture-household/media/albums", { albums: [] }],
    ["/households/fixture-household/media/background", { background: null }],
    ["/households/fixture-household/home-assistant/controls", { entities: [] }],
    ["/households/fixture-household/groceries", { items: [] }],
    ["/households/fixture-household/dinner-options", { options: [] }],
    ["/households/fixture-household/dinners", { assignments: [] }],
    ["/households/fixture-household/activities/sources", { sources: [], nextCursor: null }],
    ["/households/fixture-household/activities", { activities: [], nextCursor: null }],
  ]);
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.slice("/api/v1".length);
    if (path === "/me" && signedIn) {
      return route.fulfill({ json: {
        account: { id: "fixture-account", installation_id: "fixture-installation", email: "mina@example.test", locale: "nb", theme },
        csrfToken: "synthetic-fixture", memberships: [member],
      } });
    }
    if (path === "/me/preferences" && route.request().method() === "PATCH") {
      theme = route.request().postDataJSON().theme;
      return route.fulfill({ status: 204 });
    }
    if (path === "/me") return route.fulfill({ status: 401, json: { error: { code: "UNAUTHORIZED" } } });
    if (path === "/households/fixture-household/events") return route.fulfill({
      contentType: "text/event-stream", body: 'event: ready\ndata: {"listenerConnected":true}\n\n',
    });
    if (responses.has(path)) return route.fulfill({ json: responses.get(path) });
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });
}

function luminance(rgb) {
  const channels = rgb.match(/^rgb\((\d+), (\d+), (\d+)\)$/)?.slice(1).map(Number);
  assert.ok(channels, `Expected an opaque computed RGB color, got ${rgb}`);
  const linear = channels.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}
function contrast({ color, backgroundColor }) {
  const lightness = [luminance(color), luminance(backgroundColor)];
  return (Math.max(...lightness) + 0.05) / (Math.min(...lightness) + 0.05);
}

async function measure(select) {
  return select.evaluate((element) => {
    const colors = (node) => {
      const { color, backgroundColor } = getComputedStyle(node);
      return { color, backgroundColor };
    };
    const { appearance, border, borderRadius, padding, backgroundImage, minHeight } = getComputedStyle(element);
    const group = document.createElement("optgroup");
    group.label = "Example group";
    element.append(group);
    try {
      return {
        option: colors(element.querySelector("option:not(:checked)")),
        selected: colors(element.querySelector("option:checked")),
        group: colors(group),
        closed: { appearance, border, borderRadius, padding, backgroundImage, minHeight, height: element.getBoundingClientRect().height },
      };
    } finally {
      group.remove();
    }
  });
}

const cases = [
  { name: "light", theme: "light", os: "dark", resolved: "light" },
  { name: "dark", theme: "dark", os: "light", resolved: "dark" },
  { name: "system-light", theme: "system", os: "light", resolved: "light" },
  { name: "system-dark", theme: "system", os: "dark", resolved: "dark" },
];
const viewports = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
];

const browser = await chromium.launch();
try {
  if (screenshots) await mkdir(screenshots, { recursive: true });
  for (const viewport of viewports) {
    for (const scenario of cases) {
      const mobile = viewport.name === "mobile";
      const page = await browser.newPage({
        baseURL, viewport: { width: viewport.width, height: viewport.height },
        colorScheme: scenario.os, isMobile: mobile, hasTouch: mobile,
        timezoneId: "Europe/Oslo",
      });
      try {
        await mockMemberApi(page, scenario.theme);
        await page.goto("/");
        await expect(page.locator(".home-background-surface")).toBeVisible();
        const root = page.locator("html");
        await expect(root).toHaveAttribute("data-theme", scenario.resolved);
        await expect(root).toHaveCSS("color-scheme", scenario.resolved);
        await page.getByRole("button", { name: "Dine innstillinger", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Dine innstillinger" });
        const select = dialog.getByLabel("Utseende", { exact: true });
        await expect(select).toHaveValue(scenario.theme);
        await expect(select).toHaveCSS("color-scheme", scenario.resolved);

        const measured = await measure(select);
        const ratios = Object.fromEntries(["option", "selected", "group"].map((key) => [key, contrast(measured[key])]));
        for (const [name, ratio] of Object.entries(ratios)) {
          assert.ok(ratio >= 4.5, `${scenario.name} ${name} contrast ${ratio}`);
        }
        assert.notEqual(measured.selected.backgroundColor, measured.option.backgroundColor);
        assert.deepEqual(measured.group, measured.option);
        assert.equal(measured.closed.appearance, "auto");
        assert.ok(measured.closed.height >= 44);
        console.log(JSON.stringify({ viewport: viewport.name, scenario: scenario.name, ratios, ...measured }));

        if (screenshots && scenario.theme !== "system") {
          await page.screenshot({ path: join(screenshots, `settings-${viewport.name}-${scenario.theme}.png`), animations: "disabled" });
        }
        if (scenario.theme === "system") {
          await page.emulateMedia({ colorScheme: scenario.os === "light" ? "dark" : "light" });
          await expect(root).toHaveCSS("color-scheme", scenario.os === "light" ? "dark" : "light");
          await expect(select).toHaveValue("system");
        } else if (!mobile) {
          await dialog.getByLabel("Språk", { exact: true }).focus();
          await page.keyboard.press("Tab");
          await expect(select).toBeFocused();
          await expect(select).toHaveCSS("outline-style", "solid");
          await expect(select).toHaveCSS("outline-width", "3px");
          await select.press(scenario.theme === "light" ? "ArrowDown" : "ArrowUp");
          await expect(select).toHaveValue(scenario.theme === "light" ? "dark" : "light");
          await expect(root).toHaveCSS("color-scheme", scenario.theme === "light" ? "dark" : "light");
        }
      } finally {
        await page.close();
      }
    }
  }

  const publicPage = await browser.newPage({ baseURL, colorScheme: "dark" });
  await mockMemberApi(publicPage, "system", false);
  await publicPage.goto("/");
  const publicSelect = publicPage.getByLabel("Utseende", { exact: true });
  await expect(publicSelect).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await publicSelect.click();
  await expect(publicSelect).toHaveCSS("background-color", "rgb(16, 33, 49)");
  assert.equal(await publicSelect.evaluate((element) => element.matches(":open")), true);
  await publicPage.keyboard.press("Escape");
  await expect(publicSelect).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await publicPage.close();
  console.log("PASS the native control has an opaque background only while open");

  const display = await browser.newPage({ baseURL, colorScheme: "dark" });
  await display.addInitScript(() => {
    localStorage.setItem("samvev.display.preferences", JSON.stringify({ locale: "nb", theme: "system" }));
  });
  await display.route("**/api/v1/**", (route) =>
    route.fulfill({ status: 401, json: { error: { code: "UNAUTHORIZED" } } }),
  );
  await display.goto("/display");
  await expect(display.locator("html")).toHaveCSS("color-scheme", "dark");
  await display.emulateMedia({ colorScheme: "light" });
  await expect(display.locator("html")).toHaveCSS("color-scheme", "light");
  console.log("PASS /display follows both system themes");
} finally {
  await browser.close();
}
