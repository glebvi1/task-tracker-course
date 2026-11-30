import { describe, expect, it } from "vitest";

import {
  isBackgroundFetchEvent,
  isExtendable,
  isFetchEvent,
  isMessageEvent,
  isWorkerScope,
} from "./scope.ts";

describe(isWorkerScope, () => {
  it("accepts a service worker global and rejects a window-like one", () => {
    const worker = {
      skipWaiting: () => Promise.resolve(),
      clients: {},
      registration: {},
    };
    expect(isWorkerScope(worker)).toBe(true);
    expect(isWorkerScope({ clients: {}, registration: {} })).toBe(false);
    expect(isWorkerScope(null)).toBe(false);
  });
});

describe("event guards", () => {
  function event(fields: Record<string, unknown>): Event {
    return Object.assign(new Event("x"), fields);
  }

  it("recognises fetch events", () => {
    expect(
      isFetchEvent(event({ request: {}, respondWith: () => undefined })),
    ).toBe(true);
    expect(isFetchEvent(event({ request: {} }))).toBe(false);
  });

  it("recognises extendable and message events", () => {
    const waitUntil = () => undefined;
    expect(isExtendable(event({ waitUntil }))).toBe(true);
    expect(isExtendable(event({ waitUntil: 1 }))).toBe(false);
    expect(isMessageEvent(event({ waitUntil, data: "x" }))).toBe(true);
    expect(isMessageEvent(event({ data: "x" }))).toBe(false);
  });

  it("recognises background fetch events", () => {
    const waitUntil = () => undefined;
    expect(
      isBackgroundFetchEvent(
        event({ waitUntil, registration: { matchAll: () => [] } }),
      ),
    ).toBe(true);
    expect(
      isBackgroundFetchEvent(event({ waitUntil, registration: null })),
    ).toBe(false);
  });
});
