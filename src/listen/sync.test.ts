import { describe, expect, it, vi } from "vitest";

import { ApiError } from "#src/api/client.ts";
import * as api from "#src/api/listen.ts";
import type { Takeaway } from "#src/domain/listen.ts";

import type * as idb from "./idb.ts";
import { authorized, failed, saveTakeaway, sync } from "./sync.ts";

describe(authorized, () => {
  it("sends takeaways saved while the section was logged out", async () => {
    const takeaway: Takeaway = {
      id: "tk-offline-login",
      episodeId: "ep-1",
      text: "мысль, пока вход истёк",
      timecodeSec: null,
      createdAt: "2026-09-15T10:00:00.000Z",
      updatedAt: "2026-09-15T10:00:00.000Z",
    };

    failed(new ApiError(401, "нужен вход"));
    expect(sync.get().unauthorized).toBe(true);
    await saveTakeaway(takeaway);
    // Отправка, запрошенная без входа, должна тихо не состояться — и не заклинить следующую.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.putTakeaway).not.toHaveBeenCalled();

    authorized();

    await vi.waitFor(() => {
      expect(api.putTakeaway).toHaveBeenCalledWith(takeaway);
    });
    await vi.waitFor(() => {
      expect(sync.get().takeawayOps).toStrictEqual({});
    });
  });
});

vi.mock(import("#src/api/listen.ts"), async (importOriginal) => ({
  ...(await importOriginal()),
  library: vi.fn<typeof api.library>(() =>
    Promise.resolve({
      episodes: [],
      takeaways: [],
      speed: 1,
      speedAt: null,
      serverBytes: 0,
      diskLow: false,
      voice: false,
      playback: null,
      now: "2026-09-15T10:00:00.000Z",
    }),
  ),
  putTakeaway: vi.fn<typeof api.putTakeaway>((takeaway) =>
    Promise.resolve({ takeaway }),
  ),
}));

// IndexedDB в тестах нет: память устройства — пустая и молча принимающая записи.
vi.mock(import("./idb.ts"), async (importOriginal) => ({
  ...(await importOriginal()),
  cachedLibrary: vi.fn<typeof idb.cachedLibrary>(() =>
    Promise.resolve(undefined),
  ),
  remove: vi.fn<typeof idb.remove>(() => Promise.resolve()),
  wipe: vi.fn<typeof idb.wipe>(() => Promise.resolve()),
  write: vi.fn<typeof idb.write>(() => Promise.resolve()),
}));
