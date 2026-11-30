// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import type { Project, Snapshot, Task } from "#src/domain/model.ts";
import type { useStore } from "#src/store/store.tsx";

import { CalendarBoard } from "./CalendarBoard.tsx";

const commands = vi.hoisted(() => ({
  createTask: vi.fn<ReturnType<typeof useStore>["createTask"]>(),
  updateTask: vi.fn<ReturnType<typeof useStore>["updateTask"]>(),
  setRoutineCheck: vi.fn<ReturnType<typeof useStore>["setRoutineCheck"]>(),
}));
const fixture = vi.hoisted(
  (): {
    snapshot: Pick<Snapshot, "today" | "routines" | "routineChecks">;
  } => ({
    snapshot: { today: "2026-10-26" },
  }),
);

vi.mock(import("#src/store/store.tsx"), () => ({
  useSnapshot: () => fixture.snapshot as never,
  useStore: () => commands as never,
}));
vi.mock(import("#src/ui/Sheet.tsx"), () => ({
  Sheet: ({
    head,
    children,
  }: {
    head: React.ReactNode;
    children: React.ReactNode;
  }) => (
    <section>
      {head}
      {children}
    </section>
  ),
}));
vi.mock(import("./TaskCard.tsx"), () => ({
  TaskCard: () => <div role="dialog">Карточка задачи</div>,
}));

let root: Root | undefined;

describe(CalendarBoard, () => {
  afterEach(async () => {
    await act(async () => {
      await Promise.resolve();
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.clearAllMocks();
    fixture.snapshot = { today: "2026-10-26" };
  });

  it("показывает обычные задачи со старым снапшотом без рутин", async () => {
    const container = await mount();
    expect(container.querySelectorAll("article")).toHaveLength(1);
    expect(container.querySelector('[aria-label^="Рутины"]')).toBeNull();
  });

  it.each([undefined, "2026-10"])(
    "скрывает задачи рутин и показывает четыре плашки по дням (%s)",
    async (currentMonth) => {
      fixture.snapshot = {
        today: "2026-10-26",
        routines: ["УР", "ВР", "Питание", "Креатин"].map((name, index) => ({
          id: String(index),
          name,
          projectId: "project",
          archived: false,
          createdAt: "2026-10-26T00:00:00Z",
        })),
        routineChecks: [
          { id: "0:2026-10-26", routineId: "0", day: "2026-10-26", done: true },
        ],
      };
      const linked = {
        ...task(),
        id: "linked",
        routineId: "0",
        title: "Старая УР",
      };
      const container = await mount(task(), [linked], currentMonth);
      expect(container.querySelectorAll("article")).toHaveLength(1);
      expect(container.textContent).not.toContain("Старая УР");
      const days = container.querySelectorAll("section");
      const monday = days[0].querySelectorAll('[aria-label^="Рутины"] button');
      const tuesday = days[1].querySelectorAll('[aria-label^="Рутины"] button');
      expect(Array.from(monday, (button) => button.textContent)).toStrictEqual([
        "УР",
        "ВР",
        "Питание",
        "Креатин",
      ]);
      expect(tuesday).toHaveLength(4);
      expect(monday[0].getAttribute("aria-pressed")).toBe("true");
      expect(tuesday[0].getAttribute("aria-pressed")).toBe("false");
      const nextMorning = tuesday[0];
      assert(nextMorning instanceof HTMLButtonElement);
      await act(async () => {
        await Promise.resolve();
        nextMorning.click();
      });
      expect(commands.setRoutineCheck).toHaveBeenCalledExactlyOnceWith(
        "0",
        "2026-10-27",
        true,
      );
      expect(commands.updateTask).not.toHaveBeenCalled();
      expect(container.querySelector('[role="dialog"]')).toBeNull();
    },
  );

  it.each(["backlog", "doing"] as const)(
    "отмечает %s выполненной одним нажатием без открытия карточки",
    async (status) => {
      const container = await mount({ ...task(), status });
      const done = container.querySelector('button[aria-pressed="false"]');
      assert(done instanceof HTMLButtonElement);
      await act(async () => {
        await Promise.resolve();
        done.click();
      });
      expect(commands.updateTask).toHaveBeenCalledExactlyOnceWith("task", {
        status: "done",
      });
      expect(container.querySelector('[role="dialog"]')).toBeNull();
    },
  );

  it("возвращает выполненную задачу в работу и показывает галочку", async () => {
    const container = await mount({ ...task(), status: "done" });
    const done = container.querySelector('button[aria-pressed="true"]');
    assert(done instanceof HTMLButtonElement);
    expect(done.querySelector("svg")).not.toBeNull();
    expect(container.querySelector("article")?.className).toContain("_done");
    await act(async () => {
      await Promise.resolve();
      done.click();
    });
    expect(commands.updateTask).toHaveBeenCalledExactlyOnceWith("task", {
      status: "backlog",
    });
  });

  it("не отмечает отменённую задачу выполненной, но позволяет открыть её", async () => {
    const container = await mount({ ...task(), status: "killed" });
    const done = container.querySelector('button[aria-pressed="false"]');
    const open = container.querySelector(
      'button[aria-label^="Открыть задачу"]',
    );
    assert(done instanceof HTMLButtonElement);
    assert(open instanceof HTMLButtonElement);
    expect(done.disabled).toBe(true);
    expect(container.querySelector("article")?.className).not.toContain(
      "_done",
    );
    await act(async () => {
      await Promise.resolve();
      done.click();
      open.click();
    });
    expect(commands.updateTask).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("переносит карточку реальным drag/drop без изменения других дней задачи", async () => {
    const container = await mount();
    const card = container.querySelector('[draggable="true"]');
    const target = Array.from(container.querySelectorAll("section")).at(1);
    assert(card !== null);
    assert(target !== undefined);

    await act(async () => {
      await Promise.resolve();
      drag(card, "dragstart");
    });
    await act(async () => {
      await Promise.resolve();
      drag(target, "dragover");
    });
    await act(async () => {
      await Promise.resolve();
      drag(target, "drop");
    });

    expect(commands.updateTask).toHaveBeenCalledExactlyOnceWith("task", {
      plannedFor: "2026-10-27",
    });
  });

  it("создаёт задачу в выбранный день и защищает отправку от двойного submit", async () => {
    const container = await mount();
    const add = container.querySelectorAll(
      'button[aria-label^="Новая задача"]',
    )[1];
    assert(add instanceof HTMLButtonElement);
    await act(async () => {
      await Promise.resolve();
      add.click();
    });
    const input = container.querySelector("input");
    const form = container.querySelector("form");
    assert(input !== null);
    assert(form !== null);
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    );
    const assign = descriptor?.set?.bind(input);
    assert(assign !== undefined);
    await act(async () => {
      await Promise.resolve();
      assign("План на вторник");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    commands.createTask.mockResolvedValue({ ...task(), id: "created" });
    await act(async () => {
      await Promise.resolve();
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });

    expect(commands.createTask).toHaveBeenCalledExactlyOnceWith({
      plannedFor: "2026-10-27",
      projectId: "project",
      title: "План на вторник",
    });
    expect(container.querySelector("form")).toBeNull();
  });
});

async function mount(
  visible: Task = task(),
  additional: readonly Task[] = [],
  currentMonth?: string,
): Promise<HTMLDivElement> {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    await Promise.resolve();
    root?.render(
      <CalendarBoard
        days={["2026-10-26", "2026-10-27"]}
        {...(currentMonth === undefined ? {} : { currentMonth })}
        projectId={null}
        projects={[project()]}
        tasks={[visible, ...additional]}
        onOpenDay={vi.fn<(day: string) => void>()}
      />,
    );
  });
  return container;
}

function drag(target: Element, type: string): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      effectAllowed: "none",
      dropEffect: "none",
      setData: vi.fn<(format: string, content: string) => void>(),
    },
  });
  target.dispatchEvent(event);
}

function project(): Project {
  return {
    archived: false,
    createdAt: "2026-10-26T10:00:00Z",
    id: "project",
    name: "Проект",
    note: "",
    system: false,
  };
}

function task(): Task {
  return {
    calendarEventId: null,
    createdAt: "2026-10-26T10:00:00Z",
    doneAt: null,
    eventOn: null,
    eventTime: null,
    id: "task",
    occurrenceOn: null,
    plannedFor: "2026-10-26",
    projectId: "project",
    recurrenceId: null,
    remindOn: "2026-10-29",
    remindTime: null,
    source: "web",
    sprintId: null,
    status: "backlog",
    title: "Рабочая задача",
  };
}
