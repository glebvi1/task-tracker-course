import { describe, expect, it } from "vitest";

import type { GoalPeriod, GoalWeeklyReport } from "#src/domain/model.ts";

import { goalReportUrl, renderGoalReportMessage } from "./telegram.ts";

describe(renderGoalReportMessage, () => {
  it("содержит один общий вывод и две самостоятельные ссылки", () => {
    const text = renderGoalReportMessage(
      [report("year"), report("month")],
      "secret",
    );

    expect(text).toContain("2026-08-24 — 2026-08-30");
    expect(text).toContain("Подтверждён общий сдвиг");
    expect(text.match(/<a /g)).toHaveLength(2);
    expect(text).toContain("Годовые цели");
    expect(text).toContain("Месячные цели");
    expect(text.length).toBeLessThan(4096);
  });

  it("не добавляет ссылку пустого горизонта", () => {
    const emptyMonth = { ...report("month"), goals: [] };
    const text = renderGoalReportMessage(
      [report("year"), emptyMonth],
      "secret",
    );

    expect(text.match(/href=/g)).toHaveLength(1);
    expect(text).not.toContain("Месячные цели");
  });

  it("экранирует пользовательский текст и обрезает чрезмерный вывод", () => {
    const yearly = report("year");
    const text = renderGoalReportMessage(
      [
        {
          ...yearly,
          overview: {
            ...yearly.overview,
            weeklyOutcome: `<b>${"я".repeat(1000)}</b>`,
          },
        },
      ],
      "secret",
    );

    expect(text).not.toContain("<b>яя");
    expect(text).toContain("&lt;b&gt;");
    expect(text.length).toBeLessThan(1000);
  });
});

describe(goalReportUrl, () => {
  it("держит capability, неделю и горизонт во fragment", () => {
    const url = new URL(goalReportUrl("секрет+/", "2026-08-24", "month"));

    expect(url.pathname).toBe("/goal-report");
    expect(url.search).toBe("");
    const params = new URLSearchParams(url.hash.slice(1));
    expect(params.get("key")).toBe("секрет+/");
    expect(params.get("week")).toBe("2026-08-24");
    expect(params.get("horizon")).toBe("month");
  });
});

function report(horizon: GoalPeriod): GoalWeeklyReport {
  return {
    id: `r-${horizon}`,
    horizon,
    periodStart: "2026-08-24",
    periodEnd: "2026-08-30",
    cutoffAt: "2026-08-30T18:00:00.000Z",
    generatedAt: "2026-08-30T18:02:00.000Z",
    historyFrom: "2026-08-01",
    headline: "Две цели по траектории.",
    sources: [],
    generation: "complete",
    generationNote: "",
    overview: {
      weeklyOutcome: "Подтверждён общий сдвиг",
      nextFocus: "Снять главное ограничение",
      confirmedProgress: [],
      risks: [],
      activityWithoutResult: [],
      conflicts: [],
      dependencies: [],
      changeVsPreviousWeek: "Появился результат",
    },
    projects: [],
    goals: [{} as never],
    suggestedLinks: [],
  };
}
