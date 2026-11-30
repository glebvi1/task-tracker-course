import { describe, expect, it } from "vitest";

import type {
  Goal,
  GoalWeeklyAnalysis,
  GoalWeeklyReport,
  Project,
  Task,
  TaskLog,
} from "#src/domain/model.ts";

import { missedWeekStarts, onlyForTesting as generator } from "./generate.ts";

const {
  analysisHistory,
  completedWeekStart,
  fallbackAnalysis,
  generationNote,
  generationKind,
  goalAtCutoff,
  inferredModel,
  outputOf,
  period,
  periodCompleted,
  taskAtCutoff,
} = generator;

type TestInput = Parameters<typeof fallbackAnalysis>[2];
type TestTask = TestInput["tasks"][number];

describe(completedWeekStart, () => {
  it("в понедельник выбирает предыдущую полностью завершённую неделю", () => {
    expect(completedWeekStart("2026-08-31")).toBe("2026-08-24");
  });

  it("при позднем догоне во вторник выбирает тот же период", () => {
    expect(completedWeekStart("2026-09-01")).toBe("2026-08-24");
  });
});

describe(missedWeekStarts, () => {
  it("после простоя возвращает все завершённые недели по порядку", () => {
    expect(
      missedWeekStarts("2026-09-21", [reportAt("2026-08-24")]),
    ).toStrictEqual(["2026-08-31", "2026-09-07", "2026-09-14"]);
  });

  it("без истории не пытается задним числом пересобрать всё существование трекера", () => {
    expect(missedWeekStarts("2026-09-21", [])).toStrictEqual(["2026-09-14"]);
  });
});

describe(period, () => {
  it("делает срез в воскресенье в час запуска анализа по Москве", () => {
    expect(period("2026-08-24")).toStrictEqual({
      periodEnd: "2026-08-30",
      cutoffAt: "2026-08-30T09:00:00.000Z",
      windowStartAt: "2026-08-23T09:00:00.000Z",
    });
  });

  it("начинает окно ровно там, где кончилось окно прошлой недели", () => {
    expect(period("2026-08-31").windowStartAt).toBe(
      period("2026-08-24").cutoffAt,
    );
  });
});

describe(periodCompleted, () => {
  it("не разрешает текущую или будущую незавершённую неделю", () => {
    expect(
      periodCompleted("2026-08-30T18:00:00.000Z", "2026-08-30T17:59:59.999Z"),
    ).toBe(false);
    expect(
      periodCompleted("2026-08-30T18:00:00.000Z", "2026-08-30T18:00:00.000Z"),
    ).toBe(true);
  });
});

describe(generationNote, () => {
  it("явно показывает границу старых данных, когда cutoff был до аудита", () => {
    const oldInput = input({
      constraints: {
        ...input().constraints,
        auditStartedAt: "2026-09-01T00:00:00.000Z",
        exactAtCutoff: false,
      },
    });
    expect(generationNote("Ответ проверен.", oldInput)).toContain(
      "редакции, исчезнувшие до его установки",
    );
    expect(generationKind(true, oldInput)).toBe("partial");
  });
});

describe(taskAtCutoff, () => {
  it("не протаскивает завершение, которое случилось после среза", () => {
    const kept = taskAtCutoff(
      rawTask({ doneAt: "2026-08-31T09:00:00.000Z", status: "done" }),
      "2026-08-30T18:00:00.000Z",
    );

    expect(kept.doneAt).toBeNull();
    expect(kept.statusAtCutoff).toBe("unknown");
  });
});

describe(goalAtCutoff, () => {
  it("не показывает достижение цели, случившееся после среза", () => {
    const kept = goalAtCutoff(
      goal({
        doneAt: "2026-08-31T09:00:00.000Z",
        status: "done",
      }),
      "2026-08-30T18:00:00.000Z",
    );

    expect(kept.status).toBe("active");
    expect(kept.doneAt).toBeNull();
  });
});

describe(inferredModel, () => {
  it("различает числовую, исследовательскую и поддерживаемую цель", () => {
    expect(inferredModel(goal({ completionCriterion: "Доход 300000 ₽" }))).toBe(
      "numeric",
    );
    expect(
      inferredModel(goal({ description: "Проверить гипотезу канала продаж" })),
    ).toBe("research");
    expect(
      inferredModel(
        goal({ completionCriterion: "Не реже 4 тренировок каждую неделю" }),
      ),
    ).toBe("system");
  });
});

describe(fallbackAnalysis, () => {
  it("отделяет активность от результата и не изобретает процент", () => {
    const analysis = fallbackAnalysis(
      goal(),
      project(),
      input({ tasks: [task()], logs: [log()] }),
    );

    expect(analysis.actions).toHaveLength(2);
    expect(
      analysis.actions.every((action) => action.contribution === "unconfirmed"),
    ).toBe(true);
    expect(analysis.activitySummary).toContain("выполненных задач: 1");
    expect(analysis.resultSummary).toContain("не доказывает продвижение");
    expect(JSON.stringify(analysis)).not.toMatch(/\d+\s*%/);
    expect(analysis.priorities).toHaveLength(1);
    expect(analysis.previousRecommendationResult).toContain("первая");
  });

  it("со второй недели явно проверяет прежнюю рекомендацию", () => {
    const first = fallbackAnalysis(goal(), project(), input());
    const previous = report(first);
    const second = fallbackAnalysis(
      goal(),
      project(),
      input({ previousGoalReports: [previous] }),
    );

    expect(second.previousRecommendationResult).toContain(
      "прежней рекомендации",
    );
    expect(second.history).toHaveLength(2);
  });

  it("при позднем догоне сохраняет историю, но не изображает недоступную тогда рекомендацию", () => {
    const previous = report(fallbackAnalysis(goal(), project(), input()));
    const caughtUp = fallbackAnalysis(goal(), project(), input(), [previous]);

    expect(caughtUp.history).toHaveLength(2);
    expect(caughtUp.previousRecommendationResult).toContain("первая");
  });
});

describe(analysisHistory, () => {
  it("строит хронологию из неизменяемых отчётов, а не из ответа модели", () => {
    const first = reportAt("2026-08-10");
    const second = reportAt("2026-08-17");
    const history = analysisHistory(
      "g1",
      input({ previousGoalReports: [second, first] }),
      {
        actual: "текущее состояние",
        required: "следующая веха",
        forecast: "текущий прогноз",
        evidence: "текущее свидетельство",
      },
    );

    expect(history.map((point) => point.label)).toStrictEqual([
      "2026-08-10 — 2026-08-16",
      "2026-08-17 — 2026-08-23",
      "2026-08-24 — 2026-08-30",
    ]);
    expect(history.at(-1)?.actual).toBe("текущее состояние");
  });
});

describe(outputOf, () => {
  it("не принимает текст и неполный JSON вместо отчёта", () => {
    expect(outputOf("не JSON")).toBeNull();
    expect(outputOf('{"headline":"x"}')).toBeNull();
  });
});

function input(patch: Partial<TestInput> = {}): TestInput {
  return {
    horizon: "year",
    reportPeriod: { from: "2026-08-24", to: "2026-08-30" },
    windowStartAt: "2026-08-23T18:00:00.000Z",
    cutoffAt: "2026-08-30T18:00:00.000Z",
    goals: [goal()],
    allGoals: [goal()],
    projects: [project()],
    sprints: [],
    tasks: [],
    logs: [],
    journal: [],
    previousReports: [],
    previousGoalReports: [],
    goalLinks: { confirmed: [], rejected: [], suggested: [] },
    constraints: {
      note: "",
      auditStartedAt: "2026-08-01T00:00:00.000Z",
      exactAtCutoff: true,
      projectContextFiles: [],
      ownerContextFiles: [],
    },
    ...patch,
  };
}

function goal(patch: Partial<Goal> = {}): Goal {
  return {
    id: "g1",
    projectId: "p1",
    period: "year",
    startsOn: "2026-01-01",
    description: "Запустить продукт",
    completionCriterion: "Релиз принят пользователем",
    status: "active",
    createdAt: "2026-08-01T09:00:00.000Z",
    doneAt: null,
    ...patch,
  };
}

function project(): Project {
  return {
    id: "p1",
    name: "Продукт",
    note: "",
    archived: false,
    system: false,
    createdAt: "2026-08-01T09:00:00.000Z",
  };
}

function task(): TestTask {
  const { status, ...raw } = rawTask();
  return { ...raw, statusAtCutoff: status };
}

function rawTask(patch: Partial<Task> = {}): Task {
  return {
    id: "t1",
    projectId: "p1",
    sprintId: null,
    title: "Подписать акт",
    status: "done",
    plannedFor: null,
    remindOn: null,
    remindTime: null,
    eventOn: null,
    eventTime: null,
    calendarEventId: null,
    recurrenceId: null,
    occurrenceOn: null,
    createdAt: "2026-08-24T09:00:00.000Z",
    doneAt: "2026-08-28T10:00:00.000Z",
    source: "web",
    ...patch,
  };
}

function log(): TaskLog {
  return {
    id: "l1",
    taskId: "t1",
    at: "2026-08-28T10:00:00.000Z",
    text: "Акт принят заказчиком",
    source: "web",
  };
}

function report(analysis: GoalWeeklyAnalysis): GoalWeeklyReport {
  return {
    id: "r1",
    horizon: "year",
    periodStart: "2026-08-17",
    periodEnd: "2026-08-23",
    cutoffAt: "2026-08-23T18:00:00.000Z",
    generatedAt: "2026-08-24T05:00:00.000Z",
    historyFrom: "2026-08-01",
    headline: "Первая неделя",
    sources: [],
    generation: "partial",
    generationNote: "",
    overview: {
      weeklyOutcome: analysis.resultSummary,
      nextFocus: analysis.state.nextCheckpoint,
      confirmedProgress: [],
      risks: [],
      activityWithoutResult: [],
      conflicts: [],
      dependencies: [],
      changeVsPreviousWeek: analysis.state.weeklyChange,
    },
    projects: [
      {
        projectId: analysis.projectId,
        projectName: analysis.projectName,
        goalIds: [analysis.goalId],
        weeklyOutcome: analysis.resultSummary,
        goalStates: analysis.state.current,
        actionsContribution: analysis.activitySummary,
        resultChanges: analysis.state.weeklyChange,
        obstacles: analysis.constraint,
        conflicts: "Не обнаружены.",
        trajectory: analysis.state.trajectory,
        nextWeekPriorities: analysis.priorities.map(
          (priority) => priority.action,
        ),
        evidence: analysis.evidence,
      },
    ],
    goals: [analysis],
    suggestedLinks: [],
  };
}

function reportAt(periodStart: string): GoalWeeklyReport {
  const ends: Record<string, string> = {
    "2026-08-10": "2026-08-16",
    "2026-08-17": "2026-08-23",
    "2026-08-24": "2026-08-30",
  };
  const analysis = fallbackAnalysis(goal(), project(), input());
  return {
    ...report(analysis),
    periodStart,
    periodEnd: ends[periodStart] ?? periodStart,
  };
}
