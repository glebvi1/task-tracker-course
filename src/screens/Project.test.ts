import { describe, expect, it } from "vitest";

import type { Task } from "#src/domain/model.ts";

import { onlyForTesting as project } from "./Project.tsx";

const { completedTasks, taskWeek } = project;

describe(completedTasks, () => {
  it("оставляет только завершённые задачи и кладёт свежие выполненные сверху", () => {
    const tasks = [
      task("open", "backlog", null),
      task("old", "done", "2026-07-20T10:00:00.000Z"),
      task("killed", "killed", null),
      task("new", "done", "2026-07-22T10:00:00.000Z"),
    ];

    expect(completedTasks(tasks).map((task) => task.id)).toStrictEqual([
      "new",
      "old",
      "killed",
    ]);
  });

  it("не меняет исходный порядок", () => {
    const tasks = [
      task("old", "done", "2026-07-20T10:00:00.000Z"),
      task("new", "done", "2026-07-22T10:00:00.000Z"),
    ];

    completedTasks(tasks);

    expect(tasks.map((task) => task.id)).toStrictEqual(["old", "new"]);
  });
});

describe(taskWeek, () => {
  it("определяет неделю по дате, затем по явной неделе", () => {
    expect(
      taskWeek({
        ...task("dated", "done", "2026-11-10T12:00:00Z"),
        plannedFor: "2026-11-04",
      }),
    ).toBe("2026-11-02");
    expect(
      taskWeek({ ...task("week", "doing", null), plannedWeek: "2026-11-02" }),
    ).toBe("2026-11-02");
    expect(taskWeek(task("loose", "done", "2026-11-04T12:00:00Z"))).toBeNull();
  });
  it("сохраняет разные недели у воскресенья, понедельника и границы года", () => {
    expect(
      taskWeek({ ...task("sun", "backlog", null), plannedFor: "2026-11-08" }),
    ).toBe("2026-11-02");
    expect(
      taskWeek({ ...task("mon", "backlog", null), plannedFor: "2026-11-09" }),
    ).toBe("2026-11-09");
    expect(
      taskWeek({ ...task("year", "backlog", null), plannedFor: "2027-01-01" }),
    ).toBe("2026-12-28");
  });
});

function task(
  id: string,
  status: Task["status"],
  doneAt: string | null,
  sprintId: string | null = null,
): Task {
  return {
    calendarEventId: null,
    createdAt: "2026-07-01T10:00:00.000Z",
    doneAt,
    eventOn: null,
    eventTime: null,
    id,
    occurrenceOn: null,
    plannedFor: null,
    projectId: "p1",
    recurrenceId: null,
    remindOn: null,
    remindTime: null,
    source: "web",
    sprintId,
    status,
    title: id,
  };
}
