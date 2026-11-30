import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestUpdate, startUpdates, updateStatus } from "./updates.ts";

describe(startUpdates, () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("PROD", true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("проверяет worker без HTTP-кэша и автоматически принимает обновление при старте", async () => {
    const h = harness();
    startUpdates(() => false);
    await Promise.resolve();
    expect(h.workers.register).toHaveBeenCalledWith("/sw.js", {
      updateViaCache: "none",
    });
    expect(h.registration.update).toHaveBeenCalledTimes(1);
    expect(h.waiting.postMessage).toHaveBeenCalledWith("skip-waiting");
    h.workers.dispatchEvent(new Event("controllerchange"));
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it("показывает обновление после начала работы и ждёт завершения аудио после нажатия", async () => {
    const h = harness();
    let playing = true;
    startUpdates(() => playing);
    h.window.dispatchEvent(new Event("pointerdown"));
    await Promise.resolve();
    expect(updateStatus.get().available).toBe(true);
    expect(h.waiting.postMessage).not.toHaveBeenCalled();
    requestUpdate();
    expect(updateStatus.get().requested).toBe(true);
    expect(h.waiting.postMessage).not.toHaveBeenCalled();
    playing = false;
    vi.advanceTimersByTime(2000);
    expect(h.waiting.postMessage).toHaveBeenCalledTimes(1);
    playing = true;
    h.workers.dispatchEvent(new Event("controllerchange"));
    expect(h.reload).not.toHaveBeenCalled();
    playing = false;
    vi.advanceTimersByTime(2000);
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it("не применяет обновление автоматически после возвращения из долгого фона", async () => {
    const h = harness();
    let busy = true;
    startUpdates(() => busy);
    h.window.dispatchEvent(new Event("keydown"));
    await Promise.resolve();
    busy = false;
    vi.advanceTimersByTime(400_000);
    h.document.dispatchEvent(new Event("visibilitychange"));
    expect(h.waiting.postMessage).not.toHaveBeenCalled();
    expect(h.registration.update).toHaveBeenCalledTimes(2);
  });

  it("не проверяет сеть снова таймером при отсутствии интернета", async () => {
    const h = harness(false);
    startUpdates(() => false);
    await Promise.resolve();
    vi.advanceTimersByTime(60_000);
    expect(h.registration.update).not.toHaveBeenCalled();
    expect(h.waiting.postMessage).not.toHaveBeenCalled();
  });

  it("сохраняет защиту текста после потери фокуса до его сохранения и закрытия редактора", async () => {
    const h = harness();
    h.text.value = "несохранённая мысль";
    startUpdates(() => false);
    await Promise.resolve();
    requestUpdate();
    vi.advanceTimersByTime(4000);
    expect(h.waiting.postMessage).not.toHaveBeenCalled();
    h.text.value = "";
    vi.advanceTimersByTime(2000);
    expect(h.waiting.postMessage).toHaveBeenCalledTimes(1);
  });

  it("защищает контролируемый input, даже когда React обновил defaultValue", async () => {
    const h = harness();
    h.input.value = "новый проект";
    h.input.defaultValue = h.input.value;
    startUpdates(() => false);
    await Promise.resolve();
    requestUpdate();
    vi.advanceTimersByTime(4000);
    expect(h.waiting.postMessage).not.toHaveBeenCalled();
    h.input.value = "";
    vi.advanceTimersByTime(2000);
    expect(h.waiting.postMessage).toHaveBeenCalledTimes(1);
  });
});

function harness(online = true) {
  class TextField {
    value = "";
  }
  const text = new TextField();
  class InputField {
    type = "text";
    value = "";
    defaultValue = "";
  }
  const input = new InputField();
  const waiting = { postMessage: vi.fn<(message: unknown) => void>() };
  const registration = Object.assign(new EventTarget(), {
    waiting,
    installing: null,
    update: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  });
  const workers = Object.assign(new EventTarget(), {
    controller: {},
    register: vi
      .fn<(script: string, options?: object) => Promise<typeof registration>>()
      .mockResolvedValue(registration),
  });
  const reload = vi.fn<() => void>();
  const window = Object.assign(new EventTarget(), { location: { reload } });
  const document = Object.assign(new EventTarget(), {
    visibilityState: "visible",
    querySelectorAll: (selector: string) =>
      selector === "audio, video" ? [] : [text, input],
  });
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", { serviceWorker: workers, onLine: online });
  vi.stubGlobal("HTMLTextAreaElement", TextField);
  vi.stubGlobal("HTMLInputElement", InputField);
  return {
    waiting,
    registration,
    workers,
    reload,
    window,
    document,
    text,
    input,
  };
}
