import {
  afterAll,
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.stubEnv("GROQ_API_KEY", "test-groq");
vi.stubEnv("DEEPGRAM_API_KEY", "test-deepgram");
const fetchMock = vi.fn<typeof fetch>();
vi.stubGlobal("fetch", fetchMock);
const { transcribe, voiceConfigured } = await import("./deepgram.ts");

describe(transcribe, () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([1, 299.99, 300])(
    "запись %s секунд идёт только в Groq с whisper-large-v3",
    async (seconds) => {
      fetchMock.mockResolvedValueOnce(
        Response.json({ text: " Короткая речь. " }),
      );
      const said = await transcribe(Buffer.from("звук"), "audio/webm", seconds);
      expect(said).toStrictEqual({ ok: true, value: "Короткая речь." });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[0]).toBe(
        "https://api.groq.com/openai/v1/audio/transcriptions",
      );
      const body = fetchMock.mock.calls[0]?.[1]?.body;
      expect(body).toBeInstanceOf(FormData);
      assert(body instanceof FormData);
      expect(body.get("model")).toBe("whisper-large-v3");
      expect(body.get("language")).toBe("ru");
      expect(body.get("file")).toBeInstanceOf(Blob);
    },
  );

  it.each([300.01, 600])(
    "запись %s секунд идёт сразу в Deepgram nova-3",
    async (seconds) => {
      fetchMock.mockResolvedValueOnce(deepgramReply("Длинная речь."));
      await expect(
        transcribe(Buffer.from("звук"), "audio/webm", seconds),
      ).resolves.toStrictEqual({ ok: true, value: "Длинная речь." });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[0]).toStrictEqual(
        expect.stringContaining("api.deepgram.com/v1/listen?model=nova-3"),
      );
    },
  );

  it.each([
    { label: "HTTP 500", reply: () => Response.json({}, { status: 500 }) },
    { label: "пустой текст", reply: () => Response.json({ text: "  " }) },
    {
      label: "повреждённый ответ",
      reply: () => Response.json({ wrong: true }),
    },
  ])("переключается на Deepgram при $label от Groq", async ({ reply }) => {
    fetchMock
      .mockResolvedValueOnce(reply())
      .mockResolvedValueOnce(deepgramReply("Запасная расшифровка."));
    await expect(
      transcribe(Buffer.from("звук"), "audio/ogg", 20),
    ).resolves.toStrictEqual({ ok: true, value: "Запасная расшифровка." });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("переключается при сетевой ошибке Groq", async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(deepgramReply("Речь."));
    await expect(
      transcribe(Buffer.from("звук"), "audio/webm", 20),
    ).resolves.toStrictEqual({ ok: true, value: "Речь." });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("через 45 секунд возвращает один результат Deepgram и игнорирует поздний Groq", async () => {
    vi.useFakeTimers();
    let finishGroq: ((response: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishGroq = resolve;
        }),
    );
    fetchMock.mockResolvedValueOnce(deepgramReply("Единственный результат."));
    const receive = vi.fn<(reply: unknown) => void>();
    const pending = transcribe(Buffer.from("звук"), "audio/webm", 20).then(
      receive,
    );
    await vi.advanceTimersByTimeAsync(44_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(receive).toHaveBeenCalledExactlyOnceWith({
      ok: true,
      value: "Единственный результат.",
    });
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    finishGroq?.(Response.json({ text: "Опоздавший результат." }));
    await vi.advanceTimersByTimeAsync(1);
    expect(receive).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("таймаут 45 секунд включает чтение тела Groq", async () => {
    vi.useFakeTimers();
    const response = Response.json({ text: "зависло" });
    vi.spyOn(response, "json").mockImplementation(
      () => new Promise(() => undefined),
    );
    fetchMock
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(deepgramReply("Речь."));
    const pending = transcribe(Buffer.from("звук"), "audio/webm", 20);
    await vi.advanceTimersByTimeAsync(45_000);
    await expect(pending).resolves.toStrictEqual({ ok: true, value: "Речь." });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("оба провайдера отказали — ошибка, без пустого успеха", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 400 }));
    fetchMock.mockResolvedValueOnce(
      Response.json({ err_code: "BAD" }, { status: 400 }),
    );
    const said = await transcribe(Buffer.from("звук"), "audio/webm", 20);
    expect(said).toMatchObject({ ok: false, silent: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("пустой ответ запасного провайдера — тишина, без повторов и ложного успеха", async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ text: "" }))
      .mockResolvedValueOnce(deepgramReply(""));
    await expect(
      transcribe(Buffer.from("звук"), "audio/webm", 20),
    ).resolves.toStrictEqual({
      ok: false,
      error: "Deepgram вернул пустую расшифровку",
      silent: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("отклоняет пустую запись и неверную длительность до внешних запросов", async () => {
    await expect(
      transcribe(Buffer.alloc(0), "audio/webm", 10),
    ).resolves.toMatchObject({
      ok: false,
    });
    await expect(
      transcribe(Buffer.from("звук"), "audio/webm", -1),
    ).resolves.toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(voiceConfigured()).toBe(true);
  });
});

function deepgramReply(transcript: string): Response {
  return Response.json({
    results: { channels: [{ alternatives: [{ transcript }] }] },
  });
}
