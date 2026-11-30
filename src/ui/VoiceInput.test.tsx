// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import * as api from "#src/api/client.ts";

import { VoiceInput } from "./VoiceInput.tsx";

vi.mock(import("#src/api/client.ts"), async (original) => ({
  ...(await original()),
  transcribe: vi.fn<typeof api.transcribe>(),
}));

describe(VoiceInput, () => {
  afterEach(() => {
    vi.clearAllMocks();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it.each([
    {
      label: "тишина",
      setup: () => vi.mocked(api.transcribe).mockResolvedValueOnce(""),
      error: "Речь не распознана",
    },
    {
      label: "ошибка",
      setup: () =>
        vi
          .mocked(api.transcribe)
          .mockRejectedValueOnce(new Error("Deepgram недоступен")),
      error: "Deepgram недоступен",
    },
  ])(
    "оставляет набранный текст при неудачной диктовке $label",
    async ({ setup, error }) => {
      setup();
      const { host, root, stopped } = await mount();
      await click(host, "Надиктовать");
      await click(host, "Остановить запись");
      expect(host.querySelector("textarea")?.value).toBe("Набранный текст");
      expect(host.querySelector("[role=alert]")?.textContent).toContain(error);
      expect(stopped).toHaveBeenCalledTimes(1);
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
    },
  );
  it("добавляет распознанную речь к существующему тексту", async () => {
    vi.mocked(api.transcribe).mockResolvedValueOnce("Распознанный текст");
    const { host, root } = await mount();
    await click(host, "Надиктовать");
    await click(host, "Остановить запись");
    expect(host.querySelector("textarea")?.value).toBe(
      "Набранный текст\nРаспознанный текст",
    );
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
  it("повторно отправляет ту же запись после сбоя, добавляя один итоговый текст", async () => {
    vi.mocked(api.transcribe)
      .mockRejectedValueOnce(new Error("Сервисы недоступны"))
      .mockResolvedValueOnce("Повторная расшифровка");
    const { host, root } = await mount();
    await click(host, "Надиктовать");
    await click(host, "Остановить запись");
    const originalAudio = vi.mocked(api.transcribe).mock.calls[0]?.[0];
    await click(host, "Повторить распознавание");
    expect(api.transcribe).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.transcribe).mock.calls[1]?.[0]).toBe(originalAudio);
    expect(host.querySelector("textarea")?.value).toBe(
      "Набранный текст\nПовторная расшифровка",
    );
    expect(host.textContent).not.toContain("Повторить распознавание");
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
});

async function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const stopped = vi.fn<() => void>();
  const stream = { getTracks: () => [{ stop: stopped }] };
  vi.stubGlobal("navigator", {
    mediaDevices: { getUserMedia: () => Promise.resolve(stream) },
  });
  vi.stubGlobal(
    "MediaRecorder",
    class {
      stream = stream;
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["audio"]) });
        this.onstop?.();
      }
    },
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<Composer />);
    await Promise.resolve();
  });
  return { host, root, stopped };
}
function Composer() {
  const [text, setText] = useState("Набранный текст");
  return (
    <>
      <textarea readOnly value={text} />
      <VoiceInput
        onText={(transcript) => {
          setText((previous) => `${previous}\n${transcript}`);
        }}
      />
    </>
  );
}
async function click(host: HTMLElement, title: string): Promise<void> {
  const button = Array.from(host.querySelectorAll("button")).find(
    (item) => item.textContent === title,
  );
  assert(button !== undefined);
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
}
