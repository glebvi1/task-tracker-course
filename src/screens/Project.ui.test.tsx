// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import { Project } from "./Project.tsx";

const state = vi.hoisted(() => ({
  updateProject:
    vi.fn<(id: string, patch: { note: string }) => Promise<void>>(),
}));

vi.mock(import("#src/store/store.tsx"), () => ({
  useSnapshot: () =>
    ({
      today: "2026-11-04",
      projects: [
        {
          id: "p1",
          name: "Рабочий проект",
          note: "Существующая цель",
          archived: false,
          system: false,
        },
      ],
      sprints: [
        {
          id: "current",
          projectId: "p1",
          title: "Текущий спринт",
          startsOn: "2026-11-02",
          endsOn: "2026-11-08",
        },
        {
          id: "future",
          projectId: "p1",
          title: "Будущий спринт",
          startsOn: "2026-11-09",
          endsOn: "2026-11-15",
        },
        {
          id: "past",
          projectId: "p1",
          title: "Прошедший спринт",
          startsOn: "2026-10-26",
          endsOn: "2026-11-01",
        },
      ],
      contexts: [{ id: "file", projectId: "p1" }],
      tasks: [
        {
          id: "active",
          projectId: "p1",
          sprintId: "current",
          plannedWeek: "2026-11-02",
          plannedFor: null,
          eventOn: null,
          title: "Текущая задача",
          status: "doing",
        },
        {
          id: "future-task",
          projectId: "p1",
          sprintId: "future",
          plannedWeek: "2026-11-09",
          plannedFor: null,
          eventOn: null,
          title: "Будущая задача",
          status: "backlog",
        },
        {
          id: "carry",
          projectId: "p1",
          sprintId: "past",
          plannedWeek: "2026-10-26",
          plannedFor: null,
          eventOn: null,
          title: "Незавершённая задача",
          status: "doing",
        },
        {
          id: "closed",
          projectId: "p1",
          sprintId: null,
          plannedWeek: null,
          plannedFor: null,
          eventOn: null,
          title: "Закрытая задача",
          status: "done",
          doneAt: "2026-11-03T12:00:00Z",
        },
      ],
    }) as never,
  useStore: () => ({ updateProject: state.updateProject }) as never,
}));
vi.mock(import("#src/store/planning.tsx"), () => ({
  usePlanning: () => ({ goal: null }) as never,
}));
vi.mock(import("./ProjectContext.tsx"), () => ({
  ContextDrop: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ProjectContextBlock: ({ projectId }: { projectId: string }) => (
    <div>Материалы проекта {projectId}</div>
  ),
}));
vi.mock(import("./TaskRow.tsx"), () => ({
  TaskRow: ({ task }: { task: { title: string } }) => <div>{task.title}</div>,
}));
vi.mock(import("./QuickAdd.tsx"), () => ({
  QuickAdd: () => <span>Добавление задачи</span>,
}));
vi.mock(import("#src/ui/DateField.tsx"), () => ({
  DateField: ({ value }: { value: string | null }) => <span>{value}</span>,
}));

let root: Root | undefined;

describe(Project, () => {
  afterEach(async () => {
    await act(async () => {
      await Promise.resolve();
      root?.unmount();
      await Promise.resolve();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it("показывает текущую неделю и задачи без срока без управления спринтами", async () => {
    const host = await mount();
    const panel = host.querySelector<HTMLElement>("#project-panel-tasks");
    expect(panel?.hidden).toBe(false);
    expect(panel?.textContent).toContain("Текущая задача");
    expect(panel?.textContent).not.toContain("Будущая задача");
    expect(panel?.textContent).not.toContain("Незавершённая задача");
    expect(host.textContent).not.toContain("Спринт");
    expect(panel?.textContent).toContain("Закрытая задача");
    expect(panel?.textContent).toContain("1 из 4 задач завершено");
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(3);
  });

  it("переключает календарные недели, сохраняя незавершённые задачи в прошлом", async () => {
    const host = await mount();
    const next = host.querySelector('[aria-label="Следующая неделя проекта"]');
    assert(next instanceof HTMLButtonElement);
    await act(async () => {
      await Promise.resolve();
      next.click();
    });
    expect(host.querySelector("#project-panel-tasks")?.textContent).toContain(
      "Будущая задача",
    );
    expect(
      host.querySelector("#project-panel-tasks")?.textContent,
    ).not.toContain("Текущая задача");
    const previous = host.querySelector(
      '[aria-label="Предыдущая неделя проекта"]',
    );
    assert(previous instanceof HTMLButtonElement);
    await act(async () => {
      await Promise.resolve();
      previous.click();
    });
    await act(async () => {
      await Promise.resolve();
      previous.click();
    });
    expect(host.querySelector("#project-panel-tasks")?.textContent).toContain(
      "Незавершённая задача",
    );
    expect(
      host.querySelector("#project-panel-tasks")?.textContent,
    ).not.toContain("Текущая задача");
  });

  it("редактирует существующую заметку как цель и открывает настоящие материалы", async () => {
    const host = await mount();
    await tab(host, "Цель проекта");
    const input = host.querySelector('textarea[aria-label="Цель проекта"]');
    assert(input instanceof HTMLTextAreaElement);
    expect(input.value).toBe("Существующая цель");
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    );
    const assign = descriptor?.set?.bind(input);
    assert(assign !== undefined);
    await act(async () => {
      await Promise.resolve();
      assign("Новая цель");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await Promise.resolve();
    });
    expect(state.updateProject).toHaveBeenCalledExactlyOnceWith("p1", {
      note: "Новая цель",
    });
    await tab(host, "Материалы");
    expect(host.querySelector<HTMLElement>("#project-panel-goal")?.hidden).toBe(
      true,
    );
    expect(
      host.querySelector<HTMLElement>("#project-panel-materials")?.hidden,
    ).toBe(false);
    expect(
      host.querySelector("#project-panel-materials")?.textContent,
    ).toContain("Материалы проекта p1");
    await tab(host, "Цель проекта");
    expect(input.value).toBe("Новая цель");
  });

  it("переключает вкладки с клавиатуры и переносит фокус", async () => {
    const host = await mount();
    const first = host.querySelector('[role="tab"]');
    assert(first instanceof HTMLButtonElement);
    await act(async () => {
      await Promise.resolve();
      first.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
      await Promise.resolve();
    });
    expect(document.activeElement?.textContent).toContain("Цель проекта");
    expect(host.querySelector<HTMLElement>("#project-panel-goal")?.hidden).toBe(
      false,
    );
  });
});

async function mount(): Promise<HTMLElement> {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    await Promise.resolve();
    root?.render(
      <MemoryRouter initialEntries={["/projects/p1"]}>
        <Routes>
          <Route element={<Project />} path="/projects/:id" />
        </Routes>
      </MemoryRouter>,
    );
    await Promise.resolve();
  });
  return host;
}

async function tab(host: HTMLElement, label: string): Promise<void> {
  const button = Array.from(host.querySelectorAll('[role="tab"]')).find(
    (item) => item.textContent.includes(label),
  );
  assert(button instanceof HTMLButtonElement);
  await act(async () => {
    await Promise.resolve();
    button.click();
    await Promise.resolve();
  });
}
