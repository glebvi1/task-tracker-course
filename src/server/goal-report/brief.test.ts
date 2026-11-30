import { describe, expect, it, vi } from "vitest";

import type {
  GoalActionBrief,
  GoalWeeklyAnalysis,
  GoalWeeklyReport,
} from "#src/domain/model.ts";

import { buildGoalActionBriefs, onlyForTesting as brief } from "./brief.ts";

const { briefBudget, briefOf, schema } = brief;

describe(briefOf, () => {
  it("принимает короткий план с известными целями и основаниями", () => {
    const parsed = briefOf(JSON.stringify(output()), report());

    expect(parsed?.moves).toHaveLength(1);
    expect(parsed?.moves.at(0)?.action).toBe("Получить письменный ответ");
    expect(briefBudget(parsed ?? output())).toBeLessThanOrEqual(1_100);
  });

  it("отклоняет неизвестные ссылки и повторяющиеся действия", () => {
    const valid = output();
    expect(
      briefOf(
        JSON.stringify({
          ...valid,
          moves: [{ ...valid.moves[0], sourceRefs: ["unknown"] }],
        }),
        report(),
      ),
    ).toBeNull();
    expect(
      briefOf(
        JSON.stringify({
          ...valid,
          moves: [{ ...valid.moves[0], sourceRefs: ["g1"] }],
        }),
        report(),
      ),
    ).toBeNull();
    expect(
      briefOf(
        JSON.stringify({
          ...valid,
          moves: [valid.moves[0], valid.moves[0]],
        }),
        report(),
      ),
    ).toBeNull();
  });

  it("разрешает отсутствие основания только с честной неизвестностью", () => {
    const valid = output();
    expect(
      briefOf(
        JSON.stringify({
          ...valid,
          moves: [
            {
              ...valid.moves[0],
              certainty: "unknown",
              sourceRefs: [],
            },
          ],
          risk: null,
        }),
        report(),
      ),
    ).not.toBeNull();
    expect(
      briefOf(
        JSON.stringify({
          ...valid,
          moves: [{ ...valid.moves[0], sourceRefs: [] }],
        }),
        report(),
      ),
    ).toBeNull();
  });

  it("закрепляет лимиты в JSON Schema", () => {
    expect(schema).toMatchObject({
      properties: {
        outcome: { maxLength: 120 },
        moves: { minItems: 1, maxItems: 3 },
      },
      additionalProperties: false,
    });
  });
});

describe(buildGoalActionBriefs, () => {
  it("не пробрасывает отказ краткой проекции в доставку полного отчёта", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const build = vi
      .fn<(report: GoalWeeklyReport) => Promise<GoalActionBrief>>()
      .mockRejectedValue(new Error("temporary"));
    const source = report();

    await expect(
      buildGoalActionBriefs([source], build),
    ).resolves.toBeUndefined();

    expect(build.mock.calls).toStrictEqual([[source]]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[0]).toBe("краткий план недели не собрался:");
    expect(error.mock.calls[0]?.[1]).toBeInstanceOf(Error);
    error.mockRestore();
  });
});

function output() {
  return {
    outcome:
      "Результат не изменился: ответ по главному ограничению не получен.",
    moves: [
      {
        action: "Получить письменный ответ",
        doneWhen: "Ответ сохранён в материалах проекта",
        why: "Он разблокирует две цели",
        goalIds: ["g1"],
        certainty: "inference" as const,
        sourceRefs: ["source-1"],
      },
    ],
    risk: {
      problem: "Ответ может снова не прийти",
      response: "Назначить конкретный срок ответа",
      goalIds: ["g1"],
      certainty: "inference" as const,
      sourceRefs: ["source-1"],
    },
    stopDoing: null,
  };
}

function report(): GoalWeeklyReport {
  const goal = analysis();
  return {
    id: "r1",
    horizon: "year",
    periodStart: "2026-08-24",
    periodEnd: "2026-08-30",
    cutoffAt: "2026-08-30T18:00:00.000Z",
    generatedAt: "2026-08-30T18:05:00.000Z",
    historyFrom: null,
    headline: "Ответ не получен",
    sources: [],
    generation: "complete",
    generationNote: "",
    overview: {
      weeklyOutcome: "Ответ не получен.",
      nextFocus: "Получить ответ.",
      confirmedProgress: [],
      risks: [],
      activityWithoutResult: [],
      conflicts: [],
      dependencies: [],
      changeVsPreviousWeek: "Без изменения.",
    },
    projects: [],
    goals: [goal],
    suggestedLinks: [],
  };
}

function analysis(): GoalWeeklyAnalysis {
  return {
    goalId: "g1",
    projectId: "p1",
    projectName: "Научка",
    description: "Закрыть научный вопрос",
    completionCriterion: "Ответ получен",
    model: "research",
    progress: {
      kind: "research",
      closedQuestions: [],
      testedHypotheses: [],
      decisions: [],
      explanation: "",
    },
    state: {
      trajectory: "at-risk",
      current: "ответа нет",
      weeklyChange: "без изменения",
      forecast: "зависит от ответа",
      nextCheckpoint: "письменный ответ",
    },
    actions: [],
    activitySummary: "",
    resultSummary: "ответа нет",
    history: [],
    previousRecommendationResult: "",
    changeExplanation: "",
    constraint: "нет ответа",
    recommendation: [],
    priorities: [
      {
        action: "Получить письменный ответ",
        whyNow: "разблокирует цель",
        expectedContribution: "снимает ограничение",
        evidenceNextWeek: "ответ сохранён",
        risk: "зависит от другого человека",
      },
    ],
    unknowns: [],
    evidence: [
      {
        label: "переписка",
        detail: "ответа нет",
        sourceKind: "task",
        sourceId: "source-1",
        certainty: "fact",
      },
    ],
  };
}
