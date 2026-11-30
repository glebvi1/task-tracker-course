// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import type { Snapshot } from "#src/domain/model.ts";
import type { useStore } from "#src/store/store.tsx";

import { RoutineDay } from "./RoutineDay.tsx";

const fixture = vi.hoisted(() => ({
  snapshot: {} as Snapshot,
  setRoutineCheck: vi.fn<ReturnType<typeof useStore>["setRoutineCheck"]>(),
}));

vi.mock(import("#src/store/store.tsx"), () => ({
  useSnapshot: () => fixture.snapshot,
  useStore: () => ({ setRoutineCheck: fixture.setRoutineCheck }) as never,
}));

let root: Root | undefined;

describe(RoutineDay, () => {
  afterEach(async () => {
    await act(async () => {
      await Promise.resolve();
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.resetAllMocks();
  });

  it("показывает четыре плашки, отметки относятся к конкретному дню", async () => {
    const container = await mount();
    const buttons = container.querySelectorAll("button");
    expect(buttons).toHaveLength(4);
    expect(buttons[0].getAttribute("aria-pressed")).toBe("true");
    expect(buttons[1].getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      await Promise.resolve();
      buttons[0].click();
    });
    expect(fixture.setRoutineCheck).toHaveBeenCalledExactlyOnceWith(
      "0",
      "2026-10-26",
      false,
    );
  });

  it("защищает сохранение от повторного нажатия", async () => {
    let finish: (() => void) | undefined;
    fixture.setRoutineCheck.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const container = await mount();
    const button = container.querySelector("button:nth-of-type(2)");
    assert(button instanceof HTMLButtonElement);
    await act(async () => {
      await Promise.resolve();
      button.click();
      button.click();
    });
    expect(button.disabled).toBe(true);
    expect(fixture.setRoutineCheck).toHaveBeenCalledExactlyOnceWith(
      "1",
      "2026-10-26",
      true,
    );
    await act(async () => {
      await Promise.resolve();
      finish?.();
    });
    expect(button.disabled).toBe(false);
  });

  it("учитывает проект и архивирование, старый снапшот не ломает экран", async () => {
    const container = await mount("other");
    expect(container.querySelectorAll("button")).toHaveLength(1);
    fixture.snapshot = {} as never;
    await act(async () => {
      await Promise.resolve();
      root?.render(<RoutineDay day="2026-10-26" />);
    });
    expect(container.textContent).toBe("");
  });
});

async function mount(projectId: string | null = null): Promise<HTMLElement> {
  fixture.snapshot = {
    routines: ["УР", "ВР", "Питание", "Креатин"]
      .map((name, i) => ({
        id: String(i),
        projectId: i === 3 ? "other" : "project",
        name,
        archived: false,
        createdAt: "2026-10-26T00:00:00Z",
      }))
      .concat([
        {
          id: "archived",
          projectId: "other",
          name: "Архив",
          archived: true,
          createdAt: "2026-10-26T00:00:00Z",
        },
      ]),
    routineChecks: [
      { id: "0:2026-10-26", routineId: "0", day: "2026-10-26", done: true },
      { id: "1:2026-10-27", routineId: "1", day: "2026-10-27", done: true },
    ],
  } as never;
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    await Promise.resolve();
    root?.render(<RoutineDay day="2026-10-26" projectId={projectId} />);
  });
  return container;
}
