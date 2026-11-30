import { assert, afterEach, describe, expect, it, vi } from "vitest";

describe("обновление service worker", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("новая версия сначала кэширует оболочку и ждёт согласия страницы", async () => {
    const h = await harness({});
    await h.event("install");
    const requests = h.cache.addAll.mock.calls.at(0)?.[0];
    expect(
      requests?.map((request) => ({ url: request.url, cache: request.cache })),
    ).toStrictEqual([
      { url: "https://tracker.example/index.html", cache: "reload" },
      { url: "https://tracker.example/assets/new.js", cache: "reload" },
    ]);
    expect(h.skipWaiting).not.toHaveBeenCalled();
  });

  it("при первой установке начинает обслуживать страницу сразу", async () => {
    const h = await harness(null);
    await h.event("install");
    expect(h.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it("при активации сохраняет аудио и ресурсы других открытых окон", async () => {
    const h = await harness({});
    await h.event("activate");
    expect(h.clients.claim).toHaveBeenCalledTimes(1);
    expect(h.caches.delete).not.toHaveBeenCalled();
  });

  it("после смены worker отдаёт старой вкладке её сохранённый ресурс", async () => {
    const h = await harness({});
    const cached = new Response("old application asset");
    h.caches.match.mockResolvedValue(cached);
    const responses: Promise<Response>[] = [];
    await h.event("fetch", {
      request: new Request("https://tracker.example/assets/old.js"),
      respondWith: (response: Promise<Response>) => {
        responses.push(response);
      },
    });
    await expect(responses[0]).resolves.toBe(cached);
    expect(h.caches.match).toHaveBeenCalledWith(expect.any(Request));
  });

  it("при новом запуске берёт свежую оболочку, даже если worker ещё не обновился", async () => {
    const h = await harness({});
    h.caches.match.mockResolvedValue(new Response("old shell"));
    h.fetch.mockResolvedValue(new Response("new shell"));
    const request = new Request("https://tracker.example/journal");
    Object.defineProperty(request, "mode", { value: "navigate" });
    const responses: Promise<Response>[] = [];
    await h.event("fetch", {
      request,
      respondWith: (response: Promise<Response>) => {
        responses.push(response);
      },
    });
    const response = await responses[0];
    await expect(response.text()).resolves.toBe("new shell");
    expect(h.fetch).toHaveBeenCalledWith(
      request,
      expect.objectContaining({ cache: "reload" }),
    );
  });

  it("без сети новый запуск сохраняет прежнюю доступную работу", async () => {
    const h = await harness({});
    h.caches.match.mockResolvedValue(new Response("offline shell"));
    h.fetch.mockRejectedValue(new TypeError("offline"));
    const request = new Request("https://tracker.example/listen");
    Object.defineProperty(request, "mode", { value: "navigate" });
    const responses: Promise<Response>[] = [];
    await h.event("fetch", {
      request,
      respondWith: (response: Promise<Response>) => {
        responses.push(response);
      },
    });
    const response = await responses[0];
    await expect(response.text()).resolves.toBe("offline shell");
    expect(h.caches.delete).not.toHaveBeenCalled();
  });
});

async function harness(active: unknown) {
  const listeners = new Map<string, (event: Event) => void>();
  const cache = {
    addAll: vi
      .fn<(files: Request[]) => Promise<void>>()
      .mockResolvedValue(undefined),
  };
  const caches = {
    open: vi
      .fn<(name: string) => Promise<typeof cache>>()
      .mockResolvedValue(cache),
    match: vi
      .fn<(request: Request) => Promise<Response | undefined>>()
      .mockResolvedValue(undefined),
    delete: vi.fn<(name: string) => Promise<boolean>>(),
  };
  const clients = {
    claim: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    matchAll: vi.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
    openWindow: vi.fn<(url: string) => Promise<unknown>>(),
  };
  const skipWaiting = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  vi.stubGlobal("skipWaiting", skipWaiting);
  vi.stubGlobal("clients", clients);
  vi.stubGlobal("registration", { active });
  vi.stubGlobal("location", { origin: "https://tracker.example" });
  vi.stubGlobal(
    "addEventListener",
    (type: string, listener: (event: Event) => void) => {
      listeners.set(type, listener);
    },
  );
  vi.stubGlobal("caches", caches);
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("__VERSION__", "new");
  vi.stubGlobal("__SHELL__", ["/index.html", "/assets/new.js"]);
  await import("./index.ts");
  return { cache, caches, clients, skipWaiting, fetch, event };

  async function event(type: string, fields: object = {}): Promise<void> {
    const listener = listeners.get(type);
    assert(listener !== undefined);
    const work: Promise<unknown>[] = [];
    listener(
      Object.assign(new Event(type), fields, {
        waitUntil: (pending: Promise<unknown>) => {
          work.push(pending);
        },
      }),
    );
    await Promise.all(work);
  }
}
