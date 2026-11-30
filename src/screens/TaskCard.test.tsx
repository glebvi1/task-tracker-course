// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import type { Task } from "#src/domain/model.ts";
import type { useStore } from "#src/store/store.tsx";

import { TaskCard } from "./TaskCard.tsx";

const commands = vi.hoisted(() => ({
  updateTask: vi.fn<ReturnType<typeof useStore>["updateTask"]>(),
  deleteTask: vi.fn<ReturnType<typeof useStore>["deleteTask"]>(),
}));

vi.mock(import("#src/store/store.tsx"), () => ({
  useStore: () => commands as never,
  useSnapshot: () =>
    ({
      projects: [{ id: "project", name: "Проект", system: false }],
      today: "2026-11-04",
      tomorrow: "2026-11-05",
    }) as never,
}));
vi.mock(import("#src/ui/Sheet.tsx"), () => ({
  Sheet: ({ head, children }: { head: ReactNode; children: ReactNode }) => (
    <section>
      {head}
      {children}
    </section>
  ),
}));
vi.mock(import("#src/ui/DateField.tsx"), () => ({
  DateField: ({
    title,
    placeholder,
    value,
    onChange,
  }: {
    title?: string;
    placeholder?: string;
    value: string | null;
    onChange: (day: string | null) => void;
  }) => (
    <input
      aria-label={title ?? placeholder}
      type="date"
      value={value ?? ""}
      onChange={(event) => {
        onChange(event.target.value || null);
      }}
    />
  ),
}));
vi.mock(import("./TaskLog.tsx"), () => ({ TaskLog: () => <span /> }));

let root: Root | undefined;

describe(TaskCard, () => {
  afterEach(async () => {
    await act(async () => {
      await Promise.resolve();
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it("назначает только неделю без фиктивного дня", async () => {
    const host = await mount({
      ...task(),
      plannedFor: null,
      plannedWeek: null,
    });
    await date(host, "Неделя задачи", "2026-11-11");
    expect(commands.updateTask).toHaveBeenCalledExactlyOnceWith("task", {
      plannedWeek: "2026-11-09",
    });
    expect(host.textContent).not.toContain("Перенос задачи");
  });

  it("требует явное решение при переносе задачи с датой", async () => {
    const host = await mount(task());
    await date(host, "Неделя задачи", "2026-11-09");
    expect(commands.updateTask).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Выберите день либо перенесите без дня");
    await click(host, "Перенести без дня");
    expect(commands.updateTask).toHaveBeenCalledExactlyOnceWith("task", {
      plannedWeek: "2026-11-09",
      plannedFor: null,
      eventOn: null,
      eventTime: null,
    });
  });

  it("принимает только явно выбранный день новой недели", async () => {
    const host = await mount(task());
    await date(host, "Неделя задачи", "2026-11-09");
    await date(host, "День в новой неделе", "2026-11-04");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Выберите день новой недели.",
    );
    expect(commands.updateTask).not.toHaveBeenCalled();
    await date(host, "День в новой неделе", "2026-11-10");
    expect(commands.updateTask).toHaveBeenCalledExactlyOnceWith("task", {
      plannedWeek: "2026-11-09",
      plannedFor: "2026-11-10",
      eventOn: null,
    });
  });

  it("снятие даты сохраняет неделю, снятие недели выполняется отдельно", async () => {
    const host = await mount(task());
    await date(host, "другой день", "");
    expect(commands.updateTask).toHaveBeenLastCalledWith("task", {
      plannedFor: null,
    });
    await act(async () => {
      await Promise.resolve();
      root?.render(
        <TaskCard
          task={{ ...task(), plannedFor: null }}
          onClose={() => undefined}
        />,
      );
    });
    await date(host, "Неделя задачи", "");
    expect(commands.updateTask).toHaveBeenLastCalledWith("task", {
      plannedWeek: null,
    });
  });

  it("выполнение меняет только статус, сохраняя план", async () => {
    const host = await mount(task());
    await click(host, "Сделана");
    expect(commands.updateTask).toHaveBeenCalledExactlyOnceWith("task", {
      status: "done",
    });
  });
});

async function mount(task: Task): Promise<HTMLElement> {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    await Promise.resolve();
    root?.render(<TaskCard task={task} onClose={() => undefined} />);
  });
  return host;
}

async function date(
  host: HTMLElement,
  label: string,
  day: string,
): Promise<void> {
  const input = host.querySelector(`[aria-label="${label}"]`);
  assert(input instanceof HTMLInputElement);
  const assign = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set?.bind(input);
  assert(assign !== undefined);
  await act(async () => {
    await Promise.resolve();
    assign(day);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(host: HTMLElement, text: string): Promise<void> {
  const button = Array.from(host.querySelectorAll("button")).find(
    (item) => item.textContent === text,
  );
  assert(button !== undefined);
  await act(async () => {
    await Promise.resolve();
    button.click();
  });
}

function task(): Task {
  return {
    id: "task",
    projectId: "project",
    sprintId: null,
    title: "Задача",
    status: "backlog",
    plannedFor: "2026-11-04",
    plannedWeek: "2026-11-02",
    eventOn: null,
    eventTime: null,
    remindOn: null,
    remindTime: null,
    calendarEventId: null,
    recurrenceId: null,
    occurrenceOn: null,
    createdAt: "2026-11-04T10:00:00Z",
    doneAt: null,
    source: "web",
  };
}
