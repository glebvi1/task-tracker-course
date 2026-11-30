import type { Day, Goal, Task } from "#src/domain/model.ts";
import {
  monthEnd,
  monthStart,
  moscowDay,
  weekEnd,
  weekStart,
  yearStart,
} from "#src/domain/time.ts";

export type ReportPeriod = "day" | "week" | "month";

export function numericReport(
  tasks: readonly Task[],
  goals: readonly Goal[],
  period: ReportPeriod,
  anchor: Day,
) {
  const from =
    period === "week"
      ? weekStart(anchor)
      : period === "month"
        ? monthStart(anchor)
        : anchor;
  const to =
    period === "week"
      ? weekEnd(anchor)
      : period === "month"
        ? monthEnd(anchor)
        : anchor;
  const planned = tasks.filter(function inPlan(task) {
    const day = task.plannedFor ?? task.eventOn;
    if (day !== null) {
      return day >= from && day <= to;
    }
    if (task.plannedWeek != null) {
      return (
        period !== "day" &&
        task.plannedWeek <= to &&
        weekEnd(task.plannedWeek) >= from
      );
    }
    return (
      task.remindOn !== null && task.remindOn >= from && task.remindOn <= to
    );
  });
  const goalPeriod = period === "month" ? "month" : "year";
  const goalStart = period === "month" ? monthStart(anchor) : yearStart(anchor);
  const ownGoals = goals.filter(
    (g) => g.period === goalPeriod && g.startsOn === goalStart,
  );
  const completed = tasks.filter(
    (task) =>
      task.status === "done" &&
      task.doneAt !== null &&
      moscowDay(new Date(task.doneAt)) >= from &&
      moscowDay(new Date(task.doneAt)) <= to,
  );
  return {
    from,
    to,
    planned: planned.length,
    plannedDone: planned.filter((t) => t.status === "done").length,
    plannedKilled: planned.filter((t) => t.status === "killed").length,
    plannedOpen: planned.filter(
      (t) => t.status === "backlog" || t.status === "doing",
    ).length,
    completed: completed.length,
    activeGoals: ownGoals.filter((g) => g.status === "active").length,
    doneGoals: ownGoals.filter((g) => g.status === "done").length,
  };
}
