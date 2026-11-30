import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { JournalEntry } from "#src/domain/model.ts";

import { Journal, onlyForTesting } from "./Journal.tsx";

const { ordered, savedDraft } = onlyForTesting;

describe(Journal, () => {
  it("показывает дневник с новой записью до загрузки данных", () => {
    const markup = renderToStaticMarkup(
      <MemoryRouter>
        <Journal />
      </MemoryRouter>,
    );
    expect(markup).toContain("Дневник");
    expect(markup).toContain("Новая запись");
    expect(markup).toContain("Вид дневника");
    expect(markup).not.toContain("Все дни");
  });
});

describe(ordered, () => {
  it("фильтрует день, сохраняет все отдельные записи и порядок создания", () => {
    const entries: JournalEntry[] = [
      entry("b", "2026-10-14", "2026-10-15T09:00:00Z"),
      entry("c", "2026-10-15", "2026-10-15T10:00:00Z"),
      entry("a", "2026-10-14", "2026-10-15T08:00:00Z"),
    ];
    expect(ordered(entries, "2026-10-14").map((item) => item.id)).toStrictEqual(
      ["a", "b"],
    );
    expect(entries.map((item) => item.id)).toStrictEqual(["b", "c", "a"]);
    expect(ordered(entries, "2026-10-13")).toStrictEqual([]);
  });
});

describe(savedDraft, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("восстанавливает текст без изменения пробелов, дату и ключ повтора", () => {
    const draft = {
      text: "  Мой день\n\nвторая строка  ",
      day: "2026-09-16",
      requestId: "123e4567-e89b-42d3-a456-426614174000",
    };
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(draft) });
    expect(savedDraft("draft")).toStrictEqual(draft);
  });
  it.each([
    "{",
    "null",
    JSON.stringify({ text: "запись", day: "2026-02-30", requestId: "id" }),
    JSON.stringify({ text: 123, day: "2026-09-16", requestId: "id" }),
  ])("игнорирует повреждённый черновик %s", (raw) => {
    vi.stubGlobal("localStorage", { getItem: () => raw });
    expect(savedDraft("draft")).toBeNull();
  });
  it("не ломает экран при недоступном хранилище", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("storage unavailable");
      },
    });
    expect(savedDraft("draft")).toBeNull();
  });
});

function entry(id: string, day: string, at: string): JournalEntry {
  return { id, day, at, text: id, source: "web" };
}
