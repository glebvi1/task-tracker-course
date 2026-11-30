import { describe, expect, it } from "vitest";

import type { Goal, Task } from "#src/domain/model.ts";

import { numericReport } from "./numeric-report.ts";

describe(numericReport, () => {
  it("разделяет состояние плана и все завершения, не считает отмену завершением", () => {
    const tasks = [
      task("planned-done", {
        plannedFor: "2026-10-15",
        status: "done",
        doneAt: "2026-10-14T21:05:00.000Z",
      }),
      task("planned-killed", {
        plannedFor: "2026-10-15",
        status: "killed",
        doneAt: "2026-10-15T10:00:00.000Z",
      }),
      task("planned-open", { plannedFor: "2026-10-15" }),
      task("unplanned-done", {
        status: "done",
        doneAt: "2026-10-15T20:59:00.000Z",
      }),
      task("tomorrow-done", {
        status: "done",
        doneAt: "2026-10-15T21:00:00.000Z",
      }),
    ];
    expect(numericReport(tasks, [], "day", "2026-10-15")).toMatchObject({
      planned: 3,
      plannedDone: 1,
      plannedKilled: 1,
      plannedOpen: 1,
      completed: 2,
    });
  });

  it("учитывает неделю без дня в неделе и месяце, но не назначает фиктивный день", () => {
    const tasks = [
      task("week", { plannedWeek: "2026-10-12" }),
      task("many-dates", {
        plannedFor: "2026-10-15",
        eventOn: "2026-10-16",
        remindOn: "2026-10-15",
      }),
    ];
    expect(numericReport(tasks, [], "week", "2026-10-15").planned).toBe(2);
    expect(numericReport(tasks, [], "month", "2026-10-15").planned).toBe(2);
    expect(numericReport(tasks, [], "day", "2026-10-15").planned).toBe(1);
  });

  it("другие даты и старый спринт не переносят план в соседнюю неделю", () => {
    const tasks = [
      task("dated", {
        plannedFor: "2026-11-03",
        eventOn: "2026-11-10",
        remindOn: "2026-11-10",
        status: "done",
        doneAt: "2026-11-10T12:00:00Z",
      }),
      task("week-only", { plannedWeek: "2026-11-02", remindOn: "2026-11-10" }),
      task("legacy", { sprintId: "ambiguous" }),
    ];
    expect(numericReport(tasks, [], "week", "2026-11-04").planned).toBe(2);
    expect(numericReport(tasks, [], "week", "2026-11-10")).toMatchObject({
      planned: 0,
      completed: 1,
    });
    expect(numericReport(tasks, [], "day", "2026-11-10").planned).toBe(0);
  });

  it("учитывает неделю на границе месяца без назначения дня", () => {
    const tasks = [task("week", { plannedWeek: "2026-10-26" })];
    expect(numericReport(tasks, [], "month", "2026-11-04").planned).toBe(1);
    expect(numericReport(tasks, [], "day", "2026-11-01").planned).toBe(0);
  });

  it("берёт месячные цели для месяца и годовые для выбранной даты дня и недели", () => {
    const goals = [
      goal("year-active", { period: "year", startsOn: "2026-01-01" }),
      goal("year-done", {
        period: "year",
        startsOn: "2026-01-01",
        status: "done",
      }),
      goal("month-done", { status: "done" }),
      goal("other-month", { startsOn: "2026-09-01" }),
      goal("other-year", { period: "year", startsOn: "2025-01-01" }),
    ];
    expect(numericReport([], goals, "month", "2026-10-15")).toMatchObject({
      activeGoals: 0,
      doneGoals: 1,
    });
    expect(numericReport([], goals, "day", "2026-10-15")).toMatchObject({
      activeGoals: 1,
      doneGoals: 1,
    });
    expect(numericReport([], goals, "week", "2026-10-15")).toMatchObject({
      activeGoals: 1,
      doneGoals: 1,
    });
  });
});

function task(id: string, patch: Partial<Task> = {}): Task {
  return {
    id,
    projectId: "p",
    sprintId: null,
    title: id,
    status: "backlog",
    plannedFor: null,
    remindOn: null,
    remindTime: null,
    eventOn: null,
    eventTime: null,
    calendarEventId: null,
    recurrenceId: null,
    occurrenceOn: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    doneAt: null,
    source: "web",
    ...patch,
  };
}

function goal(id: string, patch: Partial<Goal> = {}): Goal {
  return {
    id,
    projectId: "p",
    description: id,
    completionCriterion: id,
    period: "month",
    startsOn: "2026-10-01",
    status: "active",
    createdAt: "2026-10-01T00:00:00.000Z",
    doneAt: null,
    ...patch,
  };
}
