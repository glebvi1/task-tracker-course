import { describe, expect, it } from "vitest";

import type { Task } from "#src/domain/model.ts";

import { calendarMove } from "./calendar-move.ts";

describe(calendarMove, () => {
  it("переносит совпадающие даты вместе, сохраняя независимые даты и время", () => {
    const original = task({
      eventOn: "2026-10-26",
      eventTime: "12:30",
      plannedFor: "2026-10-26",
      remindOn: "2026-10-25",
      remindTime: "18:00",
    });

    expect(calendarMove(original, "2026-10-26", "2026-10-28")).toStrictEqual({
      eventOn: "2026-10-28",
      plannedFor: "2026-10-28",
    });
    expect(original.remindOn).toBe("2026-10-25");
    expect(original.eventTime).toBe("12:30");
  });

  it("переносит отдельно напоминание, не добавляя план и событие", () => {
    expect(
      calendarMove(
        task({ remindOn: "2026-10-26" }),
        "2026-10-26",
        "2026-10-27",
      ),
    ).toStrictEqual({ remindOn: "2026-10-27" });
  });

  it("не меняет исторический факт завершения и ничего не пишет при переносе в тот же день", () => {
    const completed = task({ status: "done", doneAt: "2026-10-26T10:00:00Z" });
    expect(calendarMove(completed, "2026-10-26", "2026-10-27")).toBeNull();
    expect(
      calendarMove(
        task({ plannedFor: "2026-10-26" }),
        "2026-10-26",
        "2026-10-26",
      ),
    ).toBeNull();
  });
});

function task(patch: Partial<Task>): Task {
  return {
    calendarEventId: null,
    createdAt: "2026-10-26T10:00:00Z",
    doneAt: null,
    eventOn: null,
    eventTime: null,
    id: "task",
    occurrenceOn: null,
    plannedFor: null,
    projectId: "project",
    recurrenceId: null,
    remindOn: null,
    remindTime: null,
    source: "web",
    sprintId: null,
    status: "backlog",
    title: "Задача",
    ...patch,
  };
}
