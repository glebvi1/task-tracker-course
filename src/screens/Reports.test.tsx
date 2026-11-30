import { describe, expect, it } from "vitest";

import { onlyForTesting } from "./Reports.tsx";

const { dailyCompletions } = onlyForTesting;

describe(dailyCompletions, () => {
  it("считает только выполненные задачи по московскому дню и включает обе границы", () => {
    const tasks: Parameters<typeof dailyCompletions>[0] = [
      { status: "done", doneAt: "2026-11-01T21:00:00Z" },
      { status: "done", doneAt: "2026-11-02T12:00:00Z" },
      { status: "done", doneAt: "2026-11-08T20:59:59Z" },
      { status: "done", doneAt: "2026-11-01T20:59:59Z" },
      { status: "done", doneAt: "2026-11-08T21:00:00Z" },
      { status: "killed", doneAt: "2026-11-03T12:00:00Z" },
      { status: "doing", doneAt: "2026-11-03T12:00:00Z" },
      { status: "done", doneAt: null },
    ];
    const days = dailyCompletions(tasks, "2026-11-02", "2026-11-08");
    expect(days).toStrictEqual([
      { day: "2026-11-02", count: 2 },
      { day: "2026-11-03", count: 0 },
      { day: "2026-11-04", count: 0 },
      { day: "2026-11-05", count: 0 },
      { day: "2026-11-06", count: 0 },
      { day: "2026-11-07", count: 0 },
      { day: "2026-11-08", count: 1 },
    ]);
  });

  it("показывает нулевое значение для пустого дня", () => {
    expect(dailyCompletions([], "2026-11-04", "2026-11-04")).toStrictEqual([
      { day: "2026-11-04", count: 0 },
    ]);
  });

  it("строит все дни високосного месяца", () => {
    const days = dailyCompletions([], "2028-02-01", "2028-02-29");
    expect(days).toHaveLength(29);
    expect(days.at(-1)).toStrictEqual({ day: "2028-02-29", count: 0 });
  });
});
