import { describe, expect, it, vi } from "vitest";

import { onlyForTesting } from "./compat.ts";

const { at, hasOwn, randomUUID, timeout, anySignal } = onlyForTesting;

describe(at, () => {
  it("reads from the start and from the end", () => {
    const list = ["a", "b", "c"];
    expect(Reflect.apply(at, list, [0])).toBe("a");
    expect(Reflect.apply(at, list, [-1])).toBe("c");
    expect(Reflect.apply(at, list, [1.7])).toBe("b");
    expect(Reflect.apply(at, list, [3])).toBeUndefined();
    expect(Reflect.apply(at, list, [-4])).toBeUndefined();
  });
});

describe(hasOwn, () => {
  it("sees only own keys", () => {
    expect(hasOwn({ a: 1 }, "a")).toBe(true);
    expect(hasOwn({ a: 1 }, "toString")).toBe(false);
  });
});

describe(randomUUID, () => {
  it("makes distinct version 4 UUIDs", () => {
    const ids = new Set(Array.from({ length: 200 }, () => randomUUID()));
    expect(ids.size).toBe(200);
    for (const id of ids) {
      expect(id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
  });
});

describe(timeout, () => {
  it("aborts after the given time", () => {
    vi.useFakeTimers();
    const signal = timeout(1000);
    vi.advanceTimersByTime(999);
    expect(signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(signal.aborted).toBe(true);
    vi.useRealTimers();
  });
});

describe(anySignal, () => {
  it("aborts when any source aborts", () => {
    const first = new AbortController();
    const second = new AbortController();
    const signal = anySignal([first.signal, second.signal]);
    expect(signal.aborted).toBe(false);
    second.abort();
    expect(signal.aborted).toBe(true);
  });

  it("is aborted at once when a source already is", () => {
    const done = new AbortController();
    done.abort();
    expect(anySignal([new AbortController().signal, done.signal]).aborted).toBe(
      true,
    );
  });
});
