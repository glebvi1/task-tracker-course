import { describe, expect, it } from "vitest";

import { onlyForTesting } from "./task-week.ts";

const { legacyWeek } = onlyForTesting;

describe(legacyWeek, () => {
  it("дата важнее противоречащего спринта", () => {
    expect(
      legacyWeek({
        planned_for: "2026-11-04",
        event_on: null,
        starts_on: "2026-10-01",
        ends_on: "2026-12-01",
      }),
    ).toBe("2026-11-02");
  });

  it("границы внутри одной недели однозначны", () => {
    expect(
      legacyWeek({
        planned_for: null,
        event_on: null,
        starts_on: "2026-11-03",
        ends_on: "2026-11-08",
      }),
    ).toBe("2026-11-02");
  });

  it.each([
    { starts_on: "2026-11-02", ends_on: "2026-11-09" },
    { starts_on: "2026-11-08", ends_on: "2026-11-02" },
    { starts_on: "2026-02-30", ends_on: "2026-03-02" },
    { starts_on: null, ends_on: null },
    { starts_on: "oops", ends_on: "oops" },
  ])("не угадывает неделю по неоднозначным границам", (sprint) => {
    expect(
      legacyWeek({ planned_for: null, event_on: null, ...sprint }),
    ).toBeNull();
  });
});
