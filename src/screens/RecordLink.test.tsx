import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { TaskLink, onlyForTesting } from "./RecordLink.tsx";

const { JournalContent } = onlyForTesting;

vi.mock(import("#src/store/store.tsx"), () => ({
  useSnapshot: () =>
    ({
      tasks: [{ id: "task-1", title: "Вопросы вики", projectId: "project-1" }],
      projects: [{ id: "project-1", name: "Вики" }],
    }) as never,
}));

vi.mock(import("./TaskCard.tsx"), () => ({
  TaskCard: ({ task }: { task: { title: string } }) =>
    createElement("aside", null, task.title),
}));

describe(TaskLink, () => {
  it("открывает нужную задачу непосредственно по постоянному адресу", () => {
    const markup = taskPage("/tasks/task-1");
    expect(markup).toContain("Вопросы вики");
    expect(markup).toContain('href="/projects/project-1"');
    expect(markup).toContain("<aside>Вопросы вики</aside>");
  });

  it("после удаления показывает отсутствие записи, сохраняя путь к проектам", () => {
    const markup = taskPage("/tasks/deleted");
    expect(markup).toContain("Задача не найдена");
    expect(markup).toContain('href="/projects"');
    expect(markup).not.toContain("<aside>");
  });
});

describe(JournalContent, () => {
  it("сохраняет полный текст дневника и экранирует HTML из записи", () => {
    const markup = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(JournalContent, {
          entry: {
            id: "j1",
            day: "2026-10-25",
            at: "2026-10-25T18:00:00.000Z",
            text: "Начало\n<script>alert(1)</script>\nКонец",
            source: "web",
          },
        }),
      ),
    );
    expect(markup).toContain(
      "Начало\n&lt;script&gt;alert(1)&lt;/script&gt;\nКонец",
    );
    expect(markup).toContain("Записано:");
    expect(markup).not.toContain("<script>");
  });
});

function taskPage(path: string): string {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: [path] },
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: "/tasks/:id",
          element: createElement(TaskLink),
        }),
      ),
    ),
  );
}
