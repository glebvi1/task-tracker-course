import { describe, expect, it } from "vitest";

import type {
  GoalWeeklyAnalysis,
  GoalWeeklyReport,
} from "#src/domain/model.ts";

import { compactText, fallbackGoalActionBrief } from "./goal-report-brief.ts";

describe(compactText, () => {
  it("сохраняет короткий текст и сокращает длинный по границе слова", () => {
    expect(compactText("  короткий   текст  ", 40)).toBe("короткий текст");
    expect(compactText("один два три четыре пять", 18)).toBe("один два три…");
  });
});

describe(fallbackGoalActionBrief, () => {
  it("выбирает не более трёх уникальных действий на весь отчёт", () => {
    const report = snapshot();
    const brief = fallbackGoalActionBrief(report);

    expect(brief.moves).toHaveLength(3);
    expect(brief.moves.map((move) => move.action)).toStrictEqual([
      "Снять общий блокер",
      "Закрыть риск",
      "Зафиксировать результат",
    ]);
    expect(brief.outcome.length).toBeLessThanOrEqual(120);
    expect(brief.risk?.response).toBe("Снять общий блокер");
    expect(brief.stopDoing?.text).toBe("Много чтения без решения");
  });

  it("не сохраняет пустые поля старого снимка и честно помечает отсутствие оснований", () => {
    const report = snapshot();
    report.overview.weeklyOutcome = "";
    report.headline = "";
    report.overview.risks = [];
    report.overview.activityWithoutResult = [];
    report.goals = report.goals.map((item) => ({
      ...item,
      evidence: [],
      actions: [],
      priorities: item.priorities.map((priority) => ({
        ...priority,
        action: "",
        whyNow: "",
        evidenceNextWeek: "",
      })),
      state: { ...item.state, nextCheckpoint: "" },
      completionCriterion: "",
      constraint: "",
      resultSummary: "",
    }));

    const brief = fallbackGoalActionBrief(report);

    expect(brief.outcome).not.toBe("");
    expect(brief.moves).toHaveLength(1);
    expect(brief.moves[0]).toMatchObject({
      certainty: "unknown",
      sourceRefs: [],
    });
    expect(brief.moves[0]?.action).not.toBe("");
    expect(brief.moves[0]?.doneWhen).not.toBe("");
    expect(brief.moves[0]?.why).not.toBe("");
  });
});

function snapshot(): GoalWeeklyReport {
  const risky = goal("g1", "at-risk", ["Снять общий блокер", "Закрыть риск"]);
  const unknown = goal("g2", "unknown", [
    "Снять общий блокер",
    "Зафиксировать результат",
  ]);
  return {
    id: "r1",
    horizon: "year",
    periodStart: "2026-08-24",
    periodEnd: "2026-08-30",
    cutoffAt: "2026-08-30T18:00:00.000Z",
    generatedAt: "2026-08-30T18:05:00.000Z",
    historyFrom: null,
    headline: "Очень длинный итог",
    sources: [],
    generation: "complete",
    generationNote: "",
    overview: {
      weeklyOutcome:
        "Подтверждён один сдвиг, но главное ограничение ещё не снято.",
      nextFocus: "Снять общий блокер",
      confirmedProgress: [],
      risks: [
        {
          title: "Главный блокер",
          detail: "Без ответа две цели не сдвинутся.",
          evidence: "Ответа нет.",
          certainty: "fact",
          goalIds: ["g1"],
          sourceRefs: ["source-1"],
        },
      ],
      activityWithoutResult: [
        {
          title: "Много чтения без решения",
          detail: "Материалы добавлены, но вывод не зафиксирован.",
          evidence: "Три ссылки в backlog.",
          certainty: "fact",
          goalIds: ["g2"],
          sourceRefs: ["source-2"],
        },
      ],
      conflicts: [],
      dependencies: [],
      changeVsPreviousWeek: "",
    },
    projects: [],
    goals: [unknown, risky],
    suggestedLinks: [],
  };
}

function goal(
  goalId: string,
  trajectory: GoalWeeklyAnalysis["state"]["trajectory"],
  actions: readonly string[],
): GoalWeeklyAnalysis {
  return {
    goalId,
    projectId: `p-${goalId}`,
    projectName: goalId,
    description: goalId,
    completionCriterion: "критерий выполнен",
    model: "project",
    progress: {
      kind: "project",
      completed: [],
      current: "текущее состояние",
      next: "следующая веха",
      explanation: "",
    },
    state: {
      trajectory,
      current: "текущее состояние",
      weeklyChange: "без изменения",
      forecast: "неизвестно",
      nextCheckpoint: actions.at(0) ?? "следующая веха",
    },
    actions: [],
    activitySummary: "",
    resultSummary: "результат",
    history: [],
    previousRecommendationResult: "",
    changeExplanation: "",
    constraint: "ограничение",
    recommendation: [],
    priorities: actions.map((action) => ({
      action,
      whyNow: "снимает ограничение",
      expectedContribution: "двигает цель",
      evidenceNextWeek: "результат зафиксирован",
      risk: "",
    })),
    unknowns: [],
    evidence: [
      {
        label: "источник",
        detail: "свидетельство",
        sourceKind: "goal",
        sourceId: goalId,
        certainty: "fact",
      },
    ],
  };
}
