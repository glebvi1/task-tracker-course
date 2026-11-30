import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  GoalReportArchive,
  GoalWeeklyAnalysis,
  GoalWeeklyReport,
} from "#src/domain/model.ts";

import { onlyForTesting as goalReport } from "./GoalReport.tsx";

const { ReportContent, fragmentState, replaceLinkState, scopeFor } = goalReport;

describe(fragmentState, () => {
  it("читает capability, горизонт и выбор из fragment", () => {
    expect(
      fragmentState(
        "#key=secret_1&horizon=month&week=2026-08-24&project=p1&goal=g1",
      ),
    ).toStrictEqual({
      key: "secret_1",
      horizon: "month",
      week: "2026-08-24",
      projectId: "p1",
      goalId: "g1",
    });
    expect(fragmentState("#horizon=broken&week=2026-02-30")).toStrictEqual({
      key: "",
      horizon: "year",
      projectId: "",
      goalId: "",
    });
  });
});

describe(scopeFor, () => {
  it("сохраняет общий обзор и выбирает первую цель проекта", () => {
    const selected = report();
    expect(scopeFor(selected, { projectId: "", goalId: "g1" })).toStrictEqual({
      projectId: "",
      goalId: "",
    });
    expect(
      scopeFor(selected, { projectId: "p1", goalId: "missing" }),
    ).toStrictEqual({ projectId: "p1", goalId: "g1" });
  });
});

describe(replaceLinkState, () => {
  it("заменяет решение без дубля", () => {
    const changed = {
      id: "l1",
      kind: "task-goal" as const,
      sourceId: "t1",
      targetGoalId: "g1",
      decision: "confirmed" as const,
      reason: "договор влияет на доход",
      evidence: "подписан договор",
      createdAt: "2026-08-30T18:01:00.000Z",
      decidedAt: "2026-08-30T18:02:00.000Z",
    };
    expect(
      replaceLinkState([{ ...changed, decision: "suggested" }], changed),
    ).toStrictEqual([changed]);
  });
});

describe(ReportContent, () => {
  it("первым показывает короткий план, а полный анализ не рендерит", () => {
    const selected = report();
    const markup = renderToStaticMarkup(
      createElement(ReportContent, {
        archive: archive(selected),
        report: selected,
        scope: { projectId: "", goalId: "" },
        onDecision: async function noDecision() {},
        onGoalChange: noop,
        onHorizonChange: noop,
        onProjectChange: noop,
        onWeekChange: noop,
      }),
    );

    expect(markup).toContain("План на неделю");
    expect(markup).toContain("Получить решение по компенсации");
    expect(markup).toContain("Готово, когда");
    expect(markup).toContain("Открыть полный аналитический разбор");
    expect(markup).toContain("основание: вывод");
    expect(markup).toContain("Доход");
    expect(markup).not.toContain("Что действительно изменилось за неделю");
    expect(markup).not.toContain("Нужно подтвердить связи");
    expect(markup).not.toContain("Создать задачу");
    expect(markup).not.toContain('aria-label="Проект"');
  });

  it("в проекте показывает синтез, цель, основания и числовую модель", () => {
    const selected = report();
    const markup = renderToStaticMarkup(
      createElement(ReportContent, {
        archive: archive(selected),
        report: selected,
        scope: { projectId: "p1", goalId: "g1" },
        onDecision: async function noDecision() {},
        onGoalChange: noop,
        onHorizonChange: noop,
        onProjectChange: noop,
        onWeekChange: noop,
      }),
    );

    expect(markup).toContain("Фактическая метрика и траектория");
    expect(markup).toContain("Повлияло на результат");
    expect(markup).toContain("Основания · 1");
    expect(markup).toContain("Не более трёх действий следующей недели");
  });
});

function noop(): void {}

function archive(selected: GoalWeeklyReport): GoalReportArchive {
  return {
    horizon: selected.horizon,
    availableHorizons: ["year"],
    selected,
    weeks: [
      {
        horizon: selected.horizon,
        generatedAt: selected.generatedAt,
        periodEnd: selected.periodEnd,
        periodStart: selected.periodStart,
      },
    ],
    brief: {
      sourceReportId: selected.id,
      generatedAt: selected.generatedAt,
      outcome: "Подтверждён новый регулярный доход.",
      moves: [
        {
          action: "Получить решение по компенсации",
          doneWhen: "Письменный ответ сохранён",
          why: "Это ближайший измеримый рычаг",
          goalIds: ["g1"],
          certainty: "inference",
          sourceRefs: ["t1"],
        },
      ],
      risk: null,
      stopDoing: null,
      generation: "complete",
      generationNote: "",
    },
    linkStates: [],
  };
}

function report(): GoalWeeklyReport {
  const goal = analysis();
  return {
    id: "r1",
    horizon: "year",
    cutoffAt: "2026-08-30T18:00:00.000Z",
    generatedAt: "2026-08-30T18:02:00.000Z",
    generation: "complete",
    generationNote: "все источники прочитаны",
    goals: [goal],
    headline: "Новый договор приблизил годовую цель",
    historyFrom: "2026-08-17",
    periodEnd: "2026-08-30",
    periodStart: "2026-08-24",
    sources: [{ count: 3, kind: "tasks", label: "задачи" }],
    overview: {
      weeklyOutcome: "Подтверждён новый регулярный доход",
      nextFocus: "Получить решение по компенсации",
      confirmedProgress: [
        {
          title: "Контракт подписан",
          detail: "Регулярный доход вырос на 35к",
          evidence: "подписанный договор",
          certainty: "fact",
          goalIds: ["g1"],
          sourceRefs: ["t1"],
        },
      ],
      risks: [],
      activityWithoutResult: [],
      conflicts: [],
      dependencies: [],
      changeVsPreviousWeek: "Появился подтверждённый сдвиг.",
    },
    projects: [
      {
        projectId: "p1",
        projectName: "Доход",
        goalIds: ["g1"],
        weeklyOutcome: "Подписан договор",
        goalStates: "Цель по плану",
        actionsContribution: "Договор дал прямой вклад",
        resultChanges: "+35к регулярного дохода",
        obstacles: "Нет решения по компенсации",
        conflicts: "Не обнаружены",
        trajectory: "on-track",
        nextWeekPriorities: ["Получить решение"],
        evidence: goal.evidence,
      },
    ],
    suggestedLinks: [
      {
        id: "l1",
        kind: "task-goal",
        sourceId: "t1",
        sourceLabel: "Подписать договор",
        targetGoalId: "g1",
        targetGoalLabel: goal.description,
        reason: "Договор увеличивает регулярный доход",
        evidence: "В договоре зафиксирована сумма",
        certainty: "hypothesis",
        sourceRefs: ["t1"],
      },
    ],
  };
}

function analysis(): GoalWeeklyAnalysis {
  return {
    goalId: "g1",
    projectId: "p1",
    projectName: "Доход",
    description: "Достичь дохода 300к",
    completionCriterion: "Регулярный доход 300к в декабре",
    model: "numeric",
    progress: {
      kind: "numeric",
      actual: "245к",
      required: "240к",
      forecast: "285–310к",
      explanation: "Факт сопоставлен с необходимой траекторией.",
    },
    state: {
      current: "245к",
      forecast: "285–310к",
      nextCheckpoint: "решение по компенсации",
      trajectory: "on-track",
      weeklyChange: "+35к регулярного дохода",
    },
    actions: [
      {
        certainty: "fact",
        contribution: "direct-result",
        evidence: "контракт подписан",
        relation: "регулярный доход",
        title: "Подписан контракт",
        sourceRefs: ["t1"],
      },
    ],
    activitySummary: "Закрыто одно значимое действие.",
    changeExplanation: "Подтверждён новый регулярный доход.",
    constraint: "Не получено решение по компенсации.",
    history: [
      {
        actual: "245к",
        evidence: "договор и поступление",
        forecast: "285–310к",
        label: "24–30 августа",
        required: "240к",
      },
    ],
    previousRecommendationResult: "Контракт закрыт, эффект появился.",
    priorities: [
      {
        action: "Получить решение по компенсации",
        evidenceNextWeek: "письменный ответ",
        expectedContribution: "сократить разрыв",
        risk: "зависит от руководителя",
        whyNow: "ближайший измеримый рычаг",
      },
    ],
    recommendation: [
      "Главное ограничение — неопределённость по компенсации.",
      "На следующей неделе стоит довести переговоры до ответа.",
    ],
    resultSummary: "Измеримый сдвиг дал новый контракт.",
    unknowns: ["итоговая сумма компенсации"],
    evidence: [
      {
        label: "Подписанный договор",
        detail: "В договоре зафиксировано 35к",
        sourceKind: "task",
        sourceId: "t1",
        certainty: "fact",
      },
    ],
  };
}
