import { describe, expect, it } from "vitest";

import { CHUNK_BYTES, type Takeaway } from "#src/domain/listen.ts";

import {
  appended,
  continued,
  episodeOrder,
  feedGroups,
  fetchOrder,
  freshest,
  inTail,
  keptOnDevice,
  offlineRunSec,
  resumeAt,
  savedSpans,
  shelf,
  chunkLength,
  type Shelved,
} from "./rules.ts";

describe(freshest, () => {
  it("prefers the later listening wherever it happened", () => {
    const episode = {
      positionSec: 1800,
      listened: false,
      positionAt: "2026-09-15T21:00:00.000Z",
    };
    const phone = {
      positionSec: 1200,
      listened: false,
      at: "2026-09-15T20:00:00.000Z",
    };
    expect(freshest(episode, phone)?.positionSec).toBe(1800);
    expect(
      freshest(episode, { ...phone, at: "2026-09-15T22:00:00.000Z" })
        ?.positionSec,
    ).toBe(1200);
  });

  it("falls back to whichever side exists", () => {
    const blank = { positionSec: 0, listened: false, positionAt: null };
    expect(freshest(blank, null)).toBeNull();
    expect(
      freshest(blank, { positionSec: 5, listened: false, at: "x" })
        ?.positionSec,
    ).toBe(5);
  });
});

describe(resumeAt, () => {
  it("rewinds five seconds after a pause longer than a minute", () => {
    expect(resumeAt(651, 0, 61_000)).toBe(646);
  });

  it("continues exactly after a short pause", () => {
    expect(resumeAt(651, 0, 30_000)).toBe(651);
  });

  it("rewinds when the pause moment is unknown, e.g. after a restart", () => {
    expect(resumeAt(651, null, 0)).toBe(646);
  });

  it("never goes below zero", () => {
    expect(resumeAt(3, null, 0)).toBe(0);
    expect(resumeAt(0, null, 0)).toBe(0);
  });
});

describe(inTail, () => {
  it("counts the last thirty seconds as listened", () => {
    expect(inTail(3570, 3600)).toBe(true);
    expect(inTail(3569, 3600)).toBe(false);
    expect(inTail(10, 0)).toBe(false);
  });
});

describe(fetchOrder, () => {
  it("goes from the position to the end, then from the start", () => {
    expect(fetchOrder(6, 3, new Set())).toStrictEqual([3, 4, 5, 0, 1, 2]);
  });

  it("skips what is already on the device", () => {
    expect(fetchOrder(6, 3, new Set([0, 4]))).toStrictEqual([3, 5, 1, 2]);
  });

  it("clamps a position outside the file", () => {
    expect(fetchOrder(3, 10, new Set())).toStrictEqual([2, 0, 1]);
    expect(fetchOrder(0, 0, new Set())).toStrictEqual([]);
  });
});

describe(chunkLength, () => {
  it("makes the last chunk the remainder", () => {
    const bytes = CHUNK_BYTES * 2 + 100;
    expect(chunkLength(0, bytes)).toBe(CHUNK_BYTES);
    expect(chunkLength(2, bytes)).toBe(100);
  });
});

describe(savedSpans, () => {
  it("merges neighbouring chunks into one span", () => {
    expect(savedSpans(4, new Set([0, 1, 3]))).toStrictEqual([
      { from: 0, to: 0.5 },
      { from: 0.75, to: 1 },
    ]);
    expect(savedSpans(0, new Set())).toStrictEqual([]);
  });
});

describe(offlineRunSec, () => {
  it("measures how far one can listen without network", () => {
    expect(offlineRunSec(0, 400, 4, new Set([0, 1]))).toBe(200);
    expect(offlineRunSec(150, 400, 4, new Set([0, 1]))).toBe(50);
    expect(offlineRunSec(250, 400, 4, new Set([0, 1]))).toBe(0);
  });
});

describe(keptOnDevice, () => {
  it("keeps downloads, the playing one, the continue one and three recent", () => {
    const kept = keptOnDevice({
      downloaded: ["d"],
      recent: [
        { id: "a", lastListenedAt: 1 },
        { id: "b", lastListenedAt: 4 },
        { id: "c", lastListenedAt: 3 },
        { id: "e", lastListenedAt: 2 },
      ],
      playing: "p",
      continued: "k",
    });
    expect([...kept].sort()).toStrictEqual(["b", "c", "d", "e", "k", "p"]);
  });
});

describe(shelf, () => {
  const items: Shelved[] = [
    item("fresh", { createdAt: "2026-01-03" }),
    // Временная копия лежит целиком, но в «Скачано» не попадает.
    item("started", {
      createdAt: "2026-01-01",
      positionSec: 10,
      positionAt: "2026-02-01",
      saved: true,
    }),
    item("later", {
      createdAt: "2026-01-02",
      positionSec: 20,
      positionAt: "2026-03-01",
      saved: true,
      downloaded: true,
    }),
    item("done", { createdAt: "2026-01-04", listened: true }),
  ];

  it("shows unfinished newest first by default", () => {
    expect(ids(shelf(items, "unfinished", ""))).toStrictEqual([
      "fresh",
      "later",
      "started",
    ]);
  });

  it("orders listening by the latest listening", () => {
    expect(ids(shelf(items, "listening", ""))).toStrictEqual([
      "later",
      "started",
    ]);
  });

  it("filters fresh, saved, listened and all", () => {
    expect(ids(shelf(items, "fresh", ""))).toStrictEqual(["fresh"]);
    expect(ids(shelf(items, "saved", ""))).toStrictEqual(["later"]);
    expect(ids(shelf(items, "listened", ""))).toStrictEqual(["done"]);
    expect(shelf(items, "all", "")).toHaveLength(4);
  });

  it("searches the whole library regardless of the filter", () => {
    const found = shelf(
      [...items, item("Ёжик", { author: "Автор", listened: true })],
      "fresh",
      "ежик",
    );
    expect(ids(found)).toStrictEqual(["Ёжик"]);
    expect(ids(shelf(items, "fresh", "DONE"))).toStrictEqual(["done"]);
  });
});

describe(continued, () => {
  it("picks the freshest started playable episode", () => {
    const picked = continued([
      { ...item("a", { positionSec: 5, positionAt: "1" }), playable: true },
      { ...item("b", { positionSec: 5, positionAt: "3" }), playable: false },
      { ...item("c", { positionSec: 5, positionAt: "2" }), playable: true },
      {
        ...item("d", { positionSec: 5, positionAt: "4", listened: true }),
        playable: true,
      },
    ]);
    expect(picked?.id).toBe("c");
    expect(continued([])).toBeNull();
  });
});

describe(episodeOrder, () => {
  it("puts timed takeaways first by timecode, then general newest first", () => {
    const order = episodeOrder([
      takeaway("g1", null, "2026-01-01"),
      takeaway("t2", 200, "2026-01-01"),
      takeaway("g2", null, "2026-01-02"),
      takeaway("t1", 100, "2026-01-03"),
    ]);
    expect(order.map((t) => t.id)).toStrictEqual(["t1", "t2", "g2", "g1"]);
  });
});

describe(feedGroups, () => {
  it("groups consecutive takeaways of one episode", () => {
    const groups = feedGroups([
      takeaway("1", null, "2026-01-01", "a"),
      takeaway("2", null, "2026-01-02", "b"),
      takeaway("3", null, "2026-01-03", "b"),
      takeaway("4", null, "2026-01-04", "a"),
    ]);
    expect(
      groups.map((g) => [g.episodeId, g.items.map((t) => t.id)]),
    ).toStrictEqual([
      ["a", ["4"]],
      ["b", ["3", "2"]],
      ["a", ["1"]],
    ]);
  });
});

describe(appended, () => {
  it("adds a transcription on a new line", () => {
    expect(appended("Мысль", "Вторая.")).toBe("Мысль\nВторая.");
    expect(appended("  ", "Первая.")).toBe("Первая.");
    expect(appended("Текст", " ")).toBe("Текст");
  });
});

function item(title: string, patch: Partial<Shelved>): Shelved {
  return {
    id: title,
    title,
    author: "",
    createdAt: "2026-01-01",
    positionSec: 0,
    listened: false,
    positionAt: null,
    saved: false,
    downloaded: false,
    ...patch,
  };
}

function ids(list: readonly Shelved[]): string[] {
  return list.map((x) => x.id);
}

function takeaway(
  id: string,
  timecodeSec: number | null,
  createdAt: string,
  episodeId = "e",
): Takeaway {
  return {
    id,
    episodeId,
    text: id,
    timecodeSec,
    createdAt,
    updatedAt: createdAt,
  };
}
