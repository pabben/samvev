import assert from "node:assert/strict";
import test from "node:test";
import {
  derivePlanPeriod,
  interpretPlanText,
  isoWeek,
} from "./plan-inbox/service.ts";

test("ISO weeks remain correct across week 53 and New Year", () => {
  assert.deepEqual(isoWeek("2020-12-31"), {
    year: 2020,
    week: 53,
    from: "2020-12-28",
    to: "2021-01-03",
  });
  assert.deepEqual(isoWeek("2021-01-01"), {
    year: 2020,
    week: 53,
    from: "2020-12-28",
    to: "2021-01-03",
  });
  assert.deepEqual(isoWeek("2021-01-04"), {
    year: 2021,
    week: 1,
    from: "2021-01-04",
    to: "2021-01-10",
  });
});

test("Norwegian dates are validated and reminders stay within a non-Monday span", () => {
  const period = derivePlanPeriod(
    "Plan 10.12.2026 til 13.12.2026. Ugyldig 31.02.2026.",
    "2026-12-11",
  );
  assert.deepEqual(period, {
    from: "2026-12-10",
    to: "2026-12-13",
    week: 50,
    source: "document",
  });
  const interpreted = interpretPlanText(
    "Torsdag 10.12.2026 kl. 08:15 Sted: Syntetisk hall. Mandag ta med bok. Søndag fri.",
    period,
  );
  assert.deepEqual(
    interpreted.reminders.map((item) => item.date),
    ["2026-12-10", "2026-12-13"],
  );
  assert.equal(interpreted.reminders[0]?.time, "08:15");
  assert.equal(interpreted.reminders[0]?.place, "Syntetisk hall");
});

test("dates without year choose the nearest year around New Year", () => {
  assert.deepEqual(derivePlanPeriod("30.12–03.01", "2026-12-31"), {
    from: "2026-12-30",
    to: "2027-01-03",
    week: 53,
    source: "document",
  });
});
