import * as v from "valibot";

import type {
  GoalActionBrief,
  GoalActionMove,
  GoalTrajectory,
  GoalWeeklyAnalysis,
  GoalWeeklyReport,
} from "#src/domain/model.ts";
import { GoalActionBriefSchema } from "#src/domain/model.ts";

/** Немодельный запасной план нужен, пока отдельная краткая проекция ещё не построена. */
export function fallbackGoalActionBrief(
  report: GoalWeeklyReport,
  note = "Краткий план собран из сохранённого полного отчёта.",
): GoalActionBrief {
  const ranked = [...report.goals].sort(
    (a, b) =>
      trajectoryRank(a.state.trajectory) - trajectoryRank(b.state.trajectory),
  );
  const moves = fallbackMoves(ranked, report);
  const riskInsight = report.overview.risks.at(0);
  const riskGoal = ranked.find((goal) =>
    riskInsight?.goalIds.includes(goal.goalId),
  );
  const response = riskGoal?.priorities.at(0)?.action ?? moves.at(0)?.action;
  const idle = report.overview.activityWithoutResult.at(0);
  const brief: GoalActionBrief = {
    sourceReportId: report.id,
    generatedAt: report.generatedAt,
    outcome: shortOr(
      report.overview.weeklyOutcome || report.headline,
      "Подтверждённого итога недели пока нет.",
      120,
    ),
    moves,
    risk:
      riskInsight === undefined || response === undefined
        ? null
        : {
            problem: shortOr(
              riskInsight.title || riskInsight.detail,
              "Риск пока не описан конкретно.",
              110,
            ),
            response: shortOr(
              response,
              "Зафиксировать следующий проверяемый шаг.",
              100,
            ),
            goalIds: riskInsight.goalIds.slice(0, 3),
            certainty: riskInsight.certainty,
            sourceRefs: evidenceRefs(report, riskInsight.sourceRefs),
          },
    stopDoing:
      idle === undefined
        ? null
        : {
            text: shortOr(
              idle.title,
              "Не добавлять активность без проверяемого результата.",
              90,
            ),
            why: shortOr(
              idle.detail,
              "Это освобождает внимание для главного хода недели.",
              120,
            ),
            certainty: idle.certainty,
            sourceRefs: evidenceRefs(report, idle.sourceRefs),
          },
    generation: "fallback",
    generationNote: note,
  };
  return v.parse(GoalActionBriefSchema, brief);
}

export function compactText(text: string, limit: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= limit) {
    return clean;
  }
  const candidate = clean.slice(0, limit - 1);
  const boundary = candidate.lastIndexOf(" ");
  const clipped =
    boundary >= Math.floor(limit * 0.55)
      ? candidate.slice(0, boundary)
      : candidate;
  return `${clipped.replace(/[,:;.!?—-]+$/u, "")}…`;
}

function fallbackMoves(
  goals: readonly GoalWeeklyAnalysis[],
  report: GoalWeeklyReport,
): GoalActionMove[] {
  const seen = new Set<string>();
  const moves: GoalActionMove[] = [];
  const maxPriorities = Math.max(
    0,
    ...goals.map((goal) => goal.priorities.length),
  );
  for (
    let priorityIndex = 0;
    priorityIndex < maxPriorities;
    priorityIndex += 1
  ) {
    for (const goal of goals) {
      const priority = goal.priorities.at(priorityIndex);
      if (priority === undefined || priority.action.trim() === "") {
        continue;
      }
      const action = compactText(priority.action, 90);
      const key = action.toLocaleLowerCase("ru");
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const sourceRefs = evidenceRefs(report, [
        ...goal.evidence.map((item) => item.sourceId),
        ...goal.actions.flatMap((item) => item.sourceRefs),
      ]);
      moves.push({
        action,
        doneWhen: shortOr(
          priority.evidenceNextWeek,
          "Результат можно проверить к концу недели.",
          100,
        ),
        why: shortOr(
          priority.whyNow || goal.constraint || goal.resultSummary,
          "Это ближайший проверяемый шаг к критерию цели.",
          120,
        ),
        goalIds: [goal.goalId],
        certainty: sourceRefs.length === 0 ? "unknown" : "inference",
        sourceRefs,
      });
      if (moves.length === 3) {
        return moves;
      }
    }
  }
  const first = goals.at(0);
  if (moves.length === 0 && first !== undefined) {
    const sourceRefs = evidenceRefs(report, [
      ...first.evidence.map((item) => item.sourceId),
      ...first.actions.flatMap((item) => item.sourceRefs),
    ]);
    moves.push({
      action: shortOr(
        first.state.nextCheckpoint || "Зафиксировать ближайший результат",
        "Зафиксировать ближайший результат.",
        90,
      ),
      doneWhen: shortOr(
        first.completionCriterion,
        "Результат можно проверить к концу недели.",
        100,
      ),
      why: shortOr(
        first.constraint || first.resultSummary,
        "Это ближайший проверяемый шаг к критерию цели.",
        120,
      ),
      goalIds: [first.goalId],
      certainty: sourceRefs.length === 0 ? "unknown" : "inference",
      sourceRefs,
    });
  }
  return moves;
}

function evidenceRefs(
  report: GoalWeeklyReport,
  preferred: readonly string[],
): string[] {
  const known = concreteSourceRefs(report);
  return [...new Set(preferred.filter((id) => known.has(id)))].slice(0, 4);
}

function concreteSourceRefs(report: GoalWeeklyReport): Set<string> {
  const insights = [
    ...report.overview.confirmedProgress,
    ...report.overview.risks,
    ...report.overview.activityWithoutResult,
    ...report.overview.conflicts,
    ...report.overview.dependencies,
  ];
  return new Set([
    ...report.goals.flatMap((goal) =>
      goal.evidence.map((evidence) => evidence.sourceId),
    ),
    ...report.goals.flatMap((goal) =>
      goal.actions.flatMap((action) => action.sourceRefs),
    ),
    ...report.projects.flatMap((project) =>
      project.evidence.map((evidence) => evidence.sourceId),
    ),
    ...insights.flatMap((insight) => insight.sourceRefs),
    ...report.suggestedLinks.flatMap((link) => link.sourceRefs),
  ]);
}

function shortOr(text: string, fallback: string, limit: number): string {
  const compacted = compactText(text, limit);
  return compacted === "" ? compactText(fallback, limit) : compacted;
}

function trajectoryRank(trajectory: GoalTrajectory): number {
  switch (trajectory) {
    case "off-track":
      return 0;
    case "at-risk":
      return 1;
    case "unknown":
      return 2;
    case "on-track":
      return 3;
  }
}
