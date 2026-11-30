import { afterEach, describe, expect, it, vi } from "vitest";

describe("завершение локальной записи перед обновлением", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("ждёт commit транзакции, даже если сам запрос уже завершён", async () => {
    const h = await harness();
    const pending = h.idb.write("kv", "draft", "мысль");
    expect(h.idb.writing()).toBe(true);
    h.opened.onsuccess?.();
    await Promise.resolve();
    expect(h.idb.writing()).toBe(true);
    h.transaction.oncomplete?.();
    await pending;
    expect(h.idb.writing()).toBe(false);
  });

  it("при abort возвращает ошибку и снимает защиту незавершённой транзакции", async () => {
    const h = await harness();
    const pending = h.idb.write("kv", "draft", "мысль");
    const rejected = pending.catch((failure: unknown) => failure);
    h.opened.onsuccess?.();
    await Promise.resolve();
    h.transaction.onabort?.();
    await expect(rejected).resolves.toMatchObject({
      message: "запись не завершена",
    });
    expect(h.idb.writing()).toBe(false);
  });
});

async function harness() {
  const transaction: {
    oncomplete: (() => void) | null;
    onabort: (() => void) | null;
    error: Error;
    objectStore: () => { put: () => object };
  } = {
    oncomplete: null,
    onabort: null,
    error: new Error("запись не завершена"),
    objectStore: () => ({ put: () => ({ result: "saved" }) }),
  };
  const opened: {
    result: object;
    onsuccess: (() => void) | null;
  } = { result: { transaction: () => transaction }, onsuccess: null };
  vi.stubGlobal("indexedDB", { open: () => opened });
  const idb = await import("./idb.ts");
  return { idb, opened, transaction };
}
