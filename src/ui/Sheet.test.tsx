// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import * as pointer from "#src/ui/pointer.ts";

import { Sheet } from "./Sheet.tsx";

vi.mock(import("#src/ui/pointer.ts"), () => ({
  useNarrow: vi.fn<() => boolean>(() => false),
  useCoarse: vi.fn<() => boolean>(() => false),
}));

const roots: Root[] = [];

describe(Sheet, () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(async () => {
    await act(async () => {
      await Promise.resolve();
      for (const root of roots.splice(0)) {
        root.unmount();
      }
    });
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
    vi.mocked(pointer.useNarrow).mockReturnValue(false);
  });

  it("даёт диалогу название, фокус и доступную кнопку закрытия", async () => {
    const { dialog } = await mount();
    const labelId = dialog.getAttribute("aria-labelledby");
    assert(labelId !== null);
    expect(document.getElementById(labelId)?.textContent).toBe(
      "Карточка задачи",
    );
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(dialog);
    expect(dialog.querySelector('button[aria-label="Закрыть"]')).not.toBeNull();
    expect(
      dialog.querySelector('[title="Потяните вниз, чтобы закрыть"]'),
    ).toBeNull();
  });

  it("закрывается крестиком один раз при переходе и следующем таймере", async () => {
    const { dialog, onClose } = await mount();
    const button = dialog.querySelector('button[aria-label="Закрыть"]');
    assert(button instanceof HTMLButtonElement);
    await act(async () => {
      await Promise.resolve();
      button.click();
    });
    await transition(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
    await advance(1000);
    await transition(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("закрывается Escape через резервный таймер без события перехода", async () => {
    const { dialog, onClose } = await mount();
    await act(async () => {
      await Promise.resolve();
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    await advance(349);
    expect(onClose).not.toHaveBeenCalled();
    await advance(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    await transition(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("оставляет Escape внутри редактируемого поля самому полю", async () => {
    const { dialog, onClose } = await mount();
    const input = dialog.querySelector("textarea");
    assert(input !== null);
    await act(async () => {
      await Promise.resolve();
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    await advance(1000);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("игнорирует повторный тап по фону до 320 мс и закрывается после", async () => {
    const { dialog, onClose } = await mount();
    const backdrop = dialog.previousElementSibling;
    assert(backdrop instanceof HTMLElement);
    await act(async () => {
      await Promise.resolve();
      backdrop.click();
    });
    await advance(319);
    await act(async () => {
      await Promise.resolve();
      backdrop.click();
    });
    await transition(dialog);
    expect(onClose).not.toHaveBeenCalled();
    await advance(1);
    await act(async () => {
      await Promise.resolve();
      backdrop.click();
    });
    await transition(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
    await advance(500);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("на мобильном показывает ручку и закрывается свайпом вниз", async () => {
    vi.mocked(pointer.useNarrow).mockReturnValue(true);
    const { dialog, onClose } = await mount();
    const grip = dialog.querySelector('[title="Потяните вниз, чтобы закрыть"]');
    assert(grip instanceof HTMLElement);
    Object.defineProperty(grip, "setPointerCapture", {
      value: vi.fn<(id: number) => void>(),
    });
    await swipe(grip, 20, 80);
    await advance(500);
    expect(onClose).not.toHaveBeenCalled();
    await swipe(grip, 20, 140);
    await advance(350);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

async function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const onClose = vi.fn<() => void>();
  await act(async () => {
    await Promise.resolve();
    root.render(
      <Sheet head={<h2>Карточка задачи</h2>} onClose={onClose}>
        <textarea aria-label="Заметка" />
      </Sheet>,
    );
  });
  await act(async () => {
    await Promise.resolve();
    vi.advanceTimersToNextFrame();
  });
  const dialog = host.querySelector('[role="dialog"]');
  assert(dialog instanceof HTMLElement);
  return { dialog, onClose };
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    vi.advanceTimersByTime(ms);
  });
}

async function transition(dialog: HTMLElement): Promise<void> {
  const event = new Event("transitionend", { bubbles: true });
  Object.defineProperty(event, "propertyName", { value: "transform" });
  await act(async () => {
    await Promise.resolve();
    dialog.dispatchEvent(event);
  });
}

async function swipe(
  grip: HTMLElement,
  from: number,
  to: number,
): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    grip.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, clientY: from }),
    );
    grip.dispatchEvent(
      new MouseEvent("pointerup", { bubbles: true, clientY: to }),
    );
  });
}
