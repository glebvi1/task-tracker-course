// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { Task } from "#src/domain/model.ts";

import { WorkspaceBar } from "./WorkspaceBar.tsx";

const createTask = vi.hoisted(() =>
  vi.fn<
    (input: { title: string; projectId: string }) => Promise<Task | null>
  >(),
);

vi.mock(import("#src/store/store.tsx"), () => ({
  useSnapshot: () =>
    ({
      today: "2026-11-04",
      projects: [
        { id: "work", name: "Рабочий проект", archived: false },
        { id: "personal", name: "Личное", archived: false },
        { id: "old", name: "Архив", archived: true },
      ],
      tasks: [
        { id: "first", title: "Рабочий созвон" },
        { id: "second", title: "Прочитать книгу" },
      ],
    }) as never,
  useStore: () => ({ createTask }) as never,
}));

vi.mock(import("./Sheet.tsx"), () => ({
  Sheet: ({ head, children }: { head: ReactNode; children: ReactNode }) => (
    <section>
      {head}
      {children}
    </section>
  ),
}));

let root: Root | undefined;

describe(WorkspaceBar, () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    createTask.mockReset();
  });

  afterEach(async () => {
    await act(async () => {
      await Promise.resolve();
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("ищет настоящие задачи и проекты без учёта регистра и открывает выбранную запись", async () => {
    const host = await mount();
    const search = field(host, "Поиск задач и проектов");
    await input(search, "  РАБОЧИЙ  ");
    expect(host.textContent).toContain("Рабочий проект");
    expect(host.textContent).toContain("Рабочий созвон");
    expect(host.textContent).not.toContain("Прочитать книгу");
    await click(host, "Рабочий проект");
    expect(host.querySelector("output")?.textContent).toBe("/projects/work");
    expect(search.value).toBe("");
    await input(search, "созвон");
    await click(host, "Рабочий созвон");
    expect(host.querySelector("output")?.textContent).toBe("/tasks/first");
    expect(search.value).toBe("");
  });

  it("фокусирует поиск по Ctrl K, сообщает пустой результат и очищает его по Escape", async () => {
    const host = await mount();
    const search = field(host, "Поиск задач и проектов");
    const shortcut = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      cancelable: true,
    });
    await act(async () => {
      await Promise.resolve();
      window.dispatchEvent(shortcut);
    });
    expect(shortcut.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(search);
    await input(search, "Несуществующий запрос");
    expect(host.textContent).toContain("Ничего не найдено");
    await act(async () => {
      await Promise.resolve();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(search.value).toBe("");
    expect(host.textContent).not.toContain("Ничего не найдено");
  });

  it("сохраняет задачу через store в выбранном проекте и открывает серверный id", async () => {
    createTask.mockResolvedValue({ id: "server-task" } as never);
    const host = await mount();
    await click(host, "Новая задача");
    const name = field(host, "Название");
    await input(name, "  Подготовить встречу  ");
    const project = host.querySelector("select");
    assert(project !== null);
    expect(
      Array.from(project.options).map((option) => option.value),
    ).toStrictEqual(["work", "personal"]);
    await act(async () => {
      await Promise.resolve();
      project.value = "personal";
      project.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await submit(host);
    expect(createTask).toHaveBeenCalledExactlyOnceWith({
      title: "Подготовить встречу",
      projectId: "personal",
    });
    expect(host.querySelector("output")?.textContent).toBe(
      "/tasks/server-task",
    );
    expect(host.querySelector("form")).toBeNull();
  });

  it("оставляет черновик и выбранный проект после отказа записи и позволяет повторить", async () => {
    createTask
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "retry" } as never);
    const host = await mount();
    await click(host, "Новая задача");
    await input(field(host, "Название"), "  Сохранить текст  ");
    await submit(host);
    expect(field(host, "Название").value).toBe("  Сохранить текст  ");
    expect(host.querySelector("select")?.value).toBe("work");
    expect(host.querySelector("output")?.textContent).toBe("/projects");
    await submit(host);
    expect(createTask).toHaveBeenCalledTimes(2);
    expect(host.querySelector("output")?.textContent).toBe("/tasks/retry");
  });

  it("не отправляет вторую запись, пока первая сохраняется", async () => {
    const pending = Promise.withResolvers<Task | null>();
    createTask.mockReturnValue(pending.promise);
    const host = await mount();
    await click(host, "Новая задача");
    await input(field(host, "Название"), "Одна задача");
    const form = host.querySelector("form");
    assert(form !== null);
    await act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });
    expect(
      host.querySelector('button[type="submit"]')?.hasAttribute("disabled"),
    ).toBe(true);
    await submit(host);
    expect(createTask).toHaveBeenCalledTimes(1);
    await act(async () => {
      await Promise.resolve();
      pending.resolve({ id: "single" } as never);
    });
    expect(host.querySelector("output")?.textContent).toBe("/tasks/single");
  });
});

async function mount(): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    await Promise.resolve();
    root?.render(
      <MemoryRouter initialEntries={["/projects"]}>
        <WorkspaceBar />
        <Location />
      </MemoryRouter>,
    );
  });
  return host;
}

function Location() {
  return <output>{useLocation().pathname}</output>;
}

function field(host: HTMLElement, label: string): HTMLInputElement {
  const found =
    host.querySelector(`input[aria-label="${label}"]`) ??
    Array.from(host.querySelectorAll("label"))
      .find((item) => item.textContent.startsWith(label))
      ?.querySelector("input");
  assert(found instanceof HTMLInputElement);
  return found;
}

async function input(field: HTMLInputElement, text: string): Promise<void> {
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  );
  const assign = descriptor?.set?.bind(field);
  assert(assign !== undefined);
  await act(async () => {
    await Promise.resolve();
    assign(text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(host: HTMLElement, text: string): Promise<void> {
  const button = Array.from(host.querySelectorAll("button")).find((item) =>
    item.textContent.includes(text),
  );
  assert(button !== undefined);
  await act(async () => {
    await Promise.resolve();
    button.click();
  });
}

async function submit(host: HTMLElement): Promise<void> {
  const form = host.querySelector("form");
  assert(form !== null);
  await act(async () => {
    await Promise.resolve();
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });
}
