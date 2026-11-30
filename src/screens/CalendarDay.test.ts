import { describe, expect, it } from "vitest";

import type { Task } from "#src/domain/model.ts";

import { dayTasks } from "./CalendarDay.tsx";

describe(dayTasks, () => {
  it("собирает план, события и напоминания без дублей одной задачи", () => {
    const planned = { ...task("plan"), plannedFor: "2026-10-26" };
    const event = { ...task("event"), eventOn: "2026-10-26" };
    const reminder = { ...task("reminder"), remindOn: "2026-10-26" };
    const multiple = {
      ...task("multiple"),
      eventOn: "2026-10-26",
      plannedFor: "2026-10-26",
      remindOn: "2026-10-26",
    };
    const previous = { ...task("previous"), plannedFor: "2026-10-25" };
    const next = { ...task("next"), plannedFor: "2026-10-27" };

    const selected = dayTasks(
      [planned, event, reminder, multiple, previous, next, task("undated")],
      "2026-10-26",
    );

    expect(selected.map((t) => t.id)).toStrictEqual([
      "multiple",
      "reminder",
      "event",
      "plan",
    ]);
  });

  it("не добавляет закрытые задачи по дню выполнения, сохраняя исходный массив", () => {
    const completed: Task = {
      ...task("completed"),
      doneAt: "2026-10-25T21:15:00Z",
      status: "done",
    };
    const previous: Task = {
      ...task("previous"),
      doneAt: "2026-10-25T20:59:00Z",
      status: "done",
    };
    const doing: Task = {
      ...task("doing"),
      plannedFor: "2026-10-26",
      status: "doing",
    };
    const tasks = [completed, previous, doing];

    expect(dayTasks(tasks, "2026-10-26").map((t) => t.id)).toStrictEqual([
      "doing",
    ]);
    expect(tasks.map((t) => t.id)).toStrictEqual([
      "completed",
      "previous",
      "doing",
    ]);
  });
  it("показывает одну карточку при независимых датах плана, события и напоминания", () => {
    const dated: Task = {
      ...task("dated"),
      plannedFor: "2026-11-03",
      eventOn: "2026-11-04",
      remindOn: "2026-11-09",
    };
    expect(dayTasks([dated], "2026-11-03")).toStrictEqual([dated]);
    expect(dayTasks([dated], "2026-11-04")).toStrictEqual([]);
    expect(dayTasks([dated], "2026-11-09")).toStrictEqual([]);
    expect(dated.eventOn).toBe("2026-11-04");
    expect(dated.remindOn).toBe("2026-11-09");
  });

  it("недельная задача с напоминанием остаётся без дня в своей неделе", () => {
    const weekly: Task = {
      ...task("week"),
      plannedWeek: "2026-11-02",
      remindOn: "2026-11-10",
    };
    expect(dayTasks([weekly], "2026-11-10")).toStrictEqual([]);
    expect(weekly.plannedWeek).toBe("2026-11-02");
  });

  it("оставляет карточку в плановом дне после выполнения на следующей неделе", () => {
    const completed: Task = {
      ...task("completed"),
      plannedFor: "2026-11-03",
      plannedWeek: "2026-11-02",
      status: "done",
      doneAt: "2026-11-10T12:00:00Z",
    };
    expect(dayTasks([completed], "2026-11-03")).toStrictEqual([completed]);
    expect(dayTasks([completed], "2026-11-10")).toStrictEqual([]);
    expect(
      dayTasks([{ ...completed, plannedFor: null }], "2026-11-10"),
    ).toStrictEqual([]);
    expect(
      dayTasks(
        [{ ...completed, plannedWeek: null, plannedFor: null }],
        "2026-11-10",
      ),
    ).toStrictEqual([]);
  });
});

function task(id: string): Task {
  return {
    calendarEventId: null,
    createdAt: "2026-10-26T10:00:00Z",
    doneAt: null,
    eventOn: null,
    eventTime: null,
    id,
    occurrenceOn: null,
    plannedFor: null,
    projectId: "project",
    recurrenceId: null,
    remindOn: null,
    remindTime: null,
    source: "web",
    sprintId: null,
    status: "backlog",
    title: id,
  };
}
