import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Projects } from "./Projects.tsx";

const state = vi.hoisted(() => ({
  projects: [
    {
      id: "p1",
      name: "Рабочий проект",
      note: "Настоящее описание",
      archived: false,
      system: false,
    },
    { id: "system", name: "Разное", note: "", archived: false, system: true },
  ],
  tasks: [] as {
    id: string;
    projectId: string;
    title: string;
    status: string;
    plannedFor: string | null;
    eventOn: string | null;
    remindOn: string | null;
    sprintId: string | null;
    plannedWeek?: string | null;
  }[],
  sprints: [
    { id: "s1", projectId: "p1", startsOn: "2026-11-02", endsOn: "2026-11-08" },
  ],
  today: "2026-11-04",
}));

vi.mock(import("#src/store/store.tsx"), () => ({
  useSnapshot: () => state as never,
  useStore: () =>
    ({
      createProject: vi.fn<() => void>(),
      updateProject: vi.fn<() => void>(),
      deleteProject: vi.fn<() => void>(),
    }) as never,
}));

describe(Projects, () => {
  beforeEach(() => {
    state.tasks = [];
  });

  it("показывает текущую неделю и реальные задачи из календарных недель без дублей", () => {
    state.tasks = [
      task("done", "done", "2026-11-04", "s1"),
      { ...task("week", "doing", null, "s1"), plannedWeek: "2026-11-02" },
      task("next", "backlog", "2026-11-09", null),
    ];
    const html = page();
    expect(html).toContain("2 ноября — 8 ноября");
    expect(html).toContain("1 из 2 задач недели завершено");
    expect(html).toContain("50%");
    expect(html).toContain("1 из 3 задач завершено");
    expect(html).toContain("Настоящее описание");
    expect(html).toContain('href="/projects/p1"');
    expect(html).toContain("Служебные");
  });

  it("показывает пустой проект без выдуманных достижений и ближайших событий", () => {
    const html = page();
    expect(html).toContain("0 из 0 задач недели завершено");
    expect(html).toContain("Добавьте первую задачу");
    expect(html).not.toContain("Ближайшее событие");
    expect(html).not.toContain("NaN");
  });
});

function page(): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <Projects />
    </MemoryRouter>,
  );
}

function task(
  id: string,
  status: string,
  plannedFor: string | null,
  sprintId: string | null,
) {
  return {
    id,
    title: id,
    projectId: "p1",
    status,
    plannedFor,
    sprintId,
    eventOn: null,
    remindOn: null,
  };
}
