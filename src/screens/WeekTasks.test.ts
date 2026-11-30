import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import type { Project, Task } from "#src/domain/model.ts";

import { onlyForTesting as weekTasks, weekGroups } from "./WeekTasks.tsx";

const { GroupHead } = weekTasks;

// Неделя 20–26 июля 2026 (понедельник — воскресенье), соседняя — 27 июля.
const WEEK = "2026-07-20";
const WEEK_END = "2026-07-26";

describe(weekGroups, () => {
  it("показывает назначенное по дате и неделе, не по старому спринту", () => {
    const dated = {
      ...task("date", "p1", "legacy", "Дата"),
      plannedFor: "2026-07-22",
      plannedWeek: "2026-07-20",
    };
    const noDay = { ...task("week", "p1", null, "Без дня"), plannedWeek: WEEK };
    const outside = {
      ...task("outside", "p1", null, "Другая неделя"),
      plannedWeek: "2026-07-27",
    };
    const old = task("ambiguous", "p1", "legacy", "Разобрать");
    const groups = weekGroups(
      [dated, noDay, outside, old],
      [project("p1", "Трекер")],
      WEEK,
      WEEK_END,
    );
    expect(groups[0]?.tasks.map((task) => task.id)).toStrictEqual([
      "week",
      "date",
    ]);
    expect(
      weekGroups(
        [dated, noDay],
        [project("p1", "Трекер")],
        "2026-07-27",
        "2026-08-02",
      ),
    ).toStrictEqual([]);
  });

  it("сохраняет завершённую задачу в её неделе независимо от времени выполнения", () => {
    const done: Task = {
      ...task("done", "p1", null, "Сделана"),
      plannedWeek: WEEK,
      status: "done",
      doneAt: "2026-07-28T12:00:00Z",
    };
    const groups = weekGroups(
      [done],
      [project("p1", "Трекер")],
      WEEK,
      WEEK_END,
    );
    expect(groups[0]?.tasks).toStrictEqual([done]);
    expect(groups[0]?.done).toBe(1);
    expect(
      weekGroups([done], [project("p1", "Трекер")], "2026-07-27", "2026-08-02"),
    ).toStrictEqual([]);
  });

  it("считает сделанное и сортирует работу перед закрытыми задачами", () => {
    const tasks: Task[] = [
      {
        ...task("done", "p1", null, "Сделана"),
        plannedWeek: WEEK,
        status: "done",
      },
      {
        ...task("doing", "p1", null, "В работе"),
        plannedWeek: WEEK,
        status: "doing",
      },
      { ...task("backlog", "p1", null, "Бэклог"), plannedWeek: WEEK },
    ];
    const [group] = weekGroups(
      tasks,
      [project("p1", "Трекер")],
      WEEK,
      WEEK_END,
    );
    expect(group.done).toBe(1);
    expect(group.tasks.map((task) => task.id)).toStrictEqual([
      "doing",
      "backlog",
      "done",
    ]);
  });
});

describe(GroupHead, () => {
  it("ведёт по названию группы на экран проекта", () => {
    const own = task("t1", "p1", "s1", "Лендинг");
    const markup = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(GroupHead, {
          group: {
            done: 0,
            project: project("p1", "Трекер"),
            tasks: [own],
          },
        }),
      ),
    );

    expect(markup).toContain('href="/projects/p1"');
    expect(markup).toContain(">Трекер</a>");
  });
});

function task(
  id: string,
  projectId: string,
  sprintId: string | null,
  title: string,
): Task {
  return {
    calendarEventId: null,
    createdAt: "2026-07-20T10:00:00.000Z",
    doneAt: null,
    eventOn: null,
    eventTime: null,
    id,
    occurrenceOn: null,
    plannedFor: null,
    projectId,
    recurrenceId: null,
    remindOn: null,
    remindTime: null,
    source: "web",
    sprintId,
    status: "backlog",
    title,
  };
}

function project(id: string, name: string): Project {
  return {
    archived: false,
    createdAt: "2026-07-01T10:00:00.000Z",
    id,
    name,
    note: "",
    system: false,
  };
}
