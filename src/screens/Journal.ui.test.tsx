// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import {
  afterEach,
  beforeEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import * as api from "#src/api/client.ts";
import type { JournalEntry } from "#src/domain/model.ts";

import { Journal } from "./Journal.tsx";

vi.mock(import("#src/api/client.ts"), async (original) => ({
  ...(await original()),
  journal: vi.fn<typeof api.journal>(() => Promise.resolve([])),
  addJournal: vi.fn<typeof api.addJournal>(),
  updateJournal: vi.fn<typeof api.updateJournal>(),
  deleteJournal: vi.fn<typeof api.deleteJournal>(),
}));
vi.mock(import("#src/ui/Sheet.tsx"), () => ({
  Sheet: ({
    head,
    foot,
    children,
  }: {
    head: React.ReactNode;
    foot?: React.ReactNode;
    children: React.ReactNode;
  }) => (
    <section>
      {head}
      {children}
      {foot}
    </section>
  ),
}));
vi.mock(import("#src/ui/VoiceInput.tsx"), () => ({
  VoiceInput: () => <span />,
}));

describe(Journal, () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-15T10:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    localStorage.clear();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("оставляет полный текст и дату после ошибки, сохраняет повтором без дублей", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const draft = {
      text: "  Мой полный текст\n\nконец  ",
      day: "2026-09-16",
      requestId: "123e4567-e89b-42d3-a456-426614174000",
    };
    localStorage.setItem("tracker:journal:draft:new", JSON.stringify(draft));
    vi.mocked(api.addJournal)
      .mockRejectedValueOnce(new Error("сеть недоступна"))
      .mockResolvedValueOnce({
        id: "saved",
        text: draft.text,
        day: draft.day,
        at: "2026-10-15T10:00:00Z",
        source: "web",
      });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <Journal />
        </MemoryRouter>,
      );
      await Promise.resolve();
    });
    await click(host, "Продолжить запись");
    await click(host, "Сохранить");
    expect(host.querySelector("textarea")?.value).toBe(draft.text);
    expect(host.textContent).toContain("сеть недоступна");
    expect(
      JSON.parse(localStorage.getItem("tracker:journal:draft:new") ?? "null"),
    ).toStrictEqual(draft);
    await click(host, "Сохранить");
    expect(api.addJournal).toHaveBeenNthCalledWith(
      1,
      draft.text,
      draft.day,
      draft.requestId,
    );
    expect(api.addJournal).toHaveBeenNthCalledWith(
      2,
      draft.text,
      draft.day,
      draft.requestId,
    );
    expect(host.querySelector("textarea")).toBeNull();
    expect(api.journal).toHaveBeenLastCalledWith(draft.day, draft.day);
    expect(localStorage.getItem("tracker:journal:draft:new")).toBeNull();
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
  it("при конфликте повтора создаёт отдельную запись только по явному выбору", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const draft = {
      text: "Изменённый черновик",
      day: "2026-09-16",
      requestId: "123e4567-e89b-42d3-a456-426614174000",
    };
    localStorage.setItem("tracker:journal:draft:new", JSON.stringify(draft));
    vi.mocked(api.addJournal)
      .mockRejectedValueOnce(new api.ApiError(409, "Запись уже сохранена"))
      .mockResolvedValueOnce({
        id: "separate",
        text: draft.text,
        day: draft.day,
        at: "2026-10-15T10:00:00Z",
        source: "web",
      });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <Journal />
        </MemoryRouter>,
      );
      await Promise.resolve();
    });
    await click(host, "Продолжить запись");
    await click(host, "Сохранить");
    expect(api.addJournal).toHaveBeenCalledTimes(1);
    expect(host.querySelector("textarea")?.value).toBe(draft.text);
    await click(host, "Сохранить отдельной записью");
    const retry = vi.mocked(api.addJournal).mock.calls.at(1);
    expect(retry?.at(0)).toBe(draft.text);
    expect(retry?.at(2)).not.toBe(draft.requestId);
    expect(host.querySelector("textarea")).toBeNull();
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
  it("удаляет только после подтверждения и позволяет отменить", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.mocked(api.journal).mockResolvedValueOnce([
      {
        id: "delete-test",
        day: "2026-10-15",
        text: "Проверка удаления",
        at: "2026-10-15T10:00:00Z",
        source: "web",
      },
    ]);
    vi.mocked(api.deleteJournal).mockResolvedValue(undefined);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <Journal />
        </MemoryRouter>,
      );
      await Promise.resolve();
    });
    await click(host, "Изменить");
    await click(host, "Удалить");
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(api.deleteJournal).not.toHaveBeenCalled();
    await click(host, "Отмена");
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(api.deleteJournal).not.toHaveBeenCalled();
    await click(host, "Удалить");
    await click(host, "Удалить запись");
    expect(api.deleteJournal).toHaveBeenCalledTimes(1);
    expect(api.deleteJournal).toHaveBeenCalledWith("delete-test");
    expect(host.querySelector("article")).toBeNull();
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
  it("открывает только сегодняшний московский день при UTC-переходе суток", async () => {
    vi.setSystemTime(new Date("2026-10-15T21:30:00Z"));
    const { host, root } = await renderJournal();
    expect(api.journal).toHaveBeenCalledWith("2026-10-16", "2026-10-16");
    expect(host.querySelector('button[aria-pressed="true"]')?.textContent).toBe(
      "День",
    );
    expect(host.textContent).toContain("16 октября");
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("показывает в месяце только отметки и открывает две записи выбранного дня", async () => {
    const entries: JournalEntry[] = [
      {
        id: "one",
        day: "2026-10-13",
        text: "Первая запись тринадцатого",
        at: "2026-10-13T10:00:00Z",
        source: "web",
      },
      {
        id: "two",
        day: "2026-10-13",
        text: "Вторая запись тринадцатого",
        at: "2026-10-13T11:00:00Z",
        source: "web",
      },
      {
        id: "other",
        day: "2026-10-04",
        text: "Запись другого дня",
        at: "2026-10-04T10:00:00Z",
        source: "web",
      },
    ];
    vi.mocked(api.journal).mockImplementation((from, to) =>
      Promise.resolve(
        entries.filter((entry) => entry.day >= from && entry.day <= to),
      ),
    );
    const { host, root } = await renderJournal();
    expect(host.querySelectorAll("article")).toHaveLength(0);
    await click(host, "Месяц");
    expect(api.journal).toHaveBeenLastCalledWith("2026-09-28", "2026-11-01");
    expect(host.textContent).not.toContain("Первая запись тринадцатого");
    const day = host.querySelector(
      'button[aria-label="вторник, 13 октября — записей: 2"]',
    );
    assert(day instanceof HTMLButtonElement);
    await act(async () => {
      day.click();
      await Promise.resolve();
    });
    expect(api.journal).toHaveBeenLastCalledWith("2026-10-13", "2026-10-13");
    expect(host.querySelectorAll("article")).toHaveLength(2);
    expect(host.textContent).toContain("Первая запись тринадцатого");
    expect(host.textContent).not.toContain("Запись другого дня");
    await click(host, "Неделя");
    expect(api.journal).toHaveBeenLastCalledWith("2026-10-12", "2026-10-18");
    expect(host.querySelectorAll("article")).toHaveLength(0);
    await click(host, "Предыдущий период");
    expect(api.journal).toHaveBeenLastCalledWith("2026-10-05", "2026-10-11");
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    vi.mocked(api.journal).mockResolvedValue([]);
  });
});

async function renderJournal() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <Journal />
      </MemoryRouter>,
    );
    await Promise.resolve();
  });
  return { host, root };
}

async function click(host: HTMLElement, title: string): Promise<void> {
  const button = Array.from(host.querySelectorAll("button")).find(
    (item) =>
      item.textContent === title || item.getAttribute("aria-label") === title,
  );
  assert(button !== undefined);
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
}
