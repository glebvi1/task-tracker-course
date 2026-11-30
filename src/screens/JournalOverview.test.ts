import { describe, expect, it } from "vitest";

import { onlyForTesting } from "./JournalOverview.tsx";

const { overviewDays } = onlyForTesting;

describe(overviewDays, () => {
  it("строит неделю с понедельника через границу года", () => {
    const days = overviewDays("2027-01-01", "week");
    expect(days).toHaveLength(7);
    expect(days[0]).toBe("2026-12-28");
    expect(days.at(-1)).toBe("2027-01-03");
  });
  it("покрывает весь високосный февраль и соседние дни сетки", () => {
    const days = overviewDays("2028-02-29", "month");
    expect(days).toHaveLength(35);
    expect(days[0]).toBe("2028-01-31");
    expect(days.at(-1)).toBe("2028-03-05");
    expect(days).toContain("2028-02-29");
  });
});
