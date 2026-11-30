import { describe, expect, it } from "vitest";

import { CHUNK_BYTES } from "#src/domain/listen.ts";

import {
  byteRange,
  chunkSpan,
  newer,
  queuePlaces,
  settledAt,
  takeawayDeleteWins,
  takeawayEditWins,
  titleFromFileName,
} from "./rules.ts";

describe(settledAt, () => {
  const now = new Date("2026-09-15T12:00:00.000Z");

  it("приводит метку к каноническому ISO UTC", () => {
    expect(settledAt("2026-09-15T14:30:00+03:00", now)).toBe(
      "2026-09-15T11:30:00.000Z",
    );
  });

  it("небольшое опережение часов терпит, далёкое будущее прижимает к «сейчас»", () => {
    expect(settledAt("2026-09-15T12:04:00.000Z", now)).toBe(
      "2026-09-15T12:04:00.000Z",
    );
    expect(settledAt("2027-01-01T00:00:00.000Z", now)).toBe(
      "2026-09-15T12:00:00.000Z",
    );
  });
});

describe(newer, () => {
  it("строго свежее побеждает, равное — нет", () => {
    expect(newer("2026-09-15T12:00:01.000Z", "2026-09-15T12:00:00.000Z")).toBe(
      true,
    );
    expect(newer("2026-09-15T12:00:00.000Z", "2026-09-15T12:00:00.000Z")).toBe(
      false,
    );
    expect(newer("2026-09-15T11:00:00.000Z", "2026-09-15T12:00:00.000Z")).toBe(
      false,
    );
    expect(newer("2026-09-15T11:00:00.000Z", null)).toBe(true);
  });
});

describe(takeawayEditWins, () => {
  const t1 = "2026-09-15T10:00:00.000Z";
  const t2 = "2026-09-15T11:00:00.000Z";
  const t3 = "2026-09-15T12:00:00.000Z";

  it("новый вывод принимается всегда", () => {
    expect(takeawayEditWins(t1, null)).toBe(true);
  });

  it("правка старше текущей проигрывает, свежее — выигрывает", () => {
    expect(takeawayEditWins(t1, { updatedAt: t2, deletedAt: null })).toBe(
      false,
    );
    expect(takeawayEditWins(t3, { updatedAt: t2, deletedAt: null })).toBe(true);
  });

  it("надгробие побеждает более раннюю правку и проигрывает поздней", () => {
    expect(takeawayEditWins(t2, { updatedAt: t1, deletedAt: t3 })).toBe(false);
    expect(
      takeawayEditWins("2026-09-15T13:00:00.000Z", {
        updatedAt: t1,
        deletedAt: t3,
      }),
    ).toBe(true);
  });
});

describe(takeawayDeleteWins, () => {
  const t1 = "2026-09-15T10:00:00.000Z";
  const t2 = "2026-09-15T11:00:00.000Z";

  it("удаление не старше последней правки применяется", () => {
    expect(takeawayDeleteWins(t2, { updatedAt: t1, deletedAt: null })).toBe(
      true,
    );
    expect(takeawayDeleteWins(t1, { updatedAt: t1, deletedAt: null })).toBe(
      true,
    );
  });

  it("удаление старше правки или повтор надгробия — нет", () => {
    expect(takeawayDeleteWins(t1, { updatedAt: t2, deletedAt: null })).toBe(
      false,
    );
    expect(takeawayDeleteWins(t2, { updatedAt: t1, deletedAt: t2 })).toBe(
      false,
    );
  });
});

describe(queuePlaces, () => {
  it("нумерует только живые выпуски в очереди, по моменту постановки", () => {
    const places = queuePlaces([
      {
        id: "b",
        status: "queued",
        queuedAt: "2026-09-15T10:00:02Z",
        removed: false,
      },
      {
        id: "p",
        status: "processing",
        queuedAt: "2026-09-15T10:00:00Z",
        removed: false,
      },
      {
        id: "a",
        status: "queued",
        queuedAt: "2026-09-15T10:00:01Z",
        removed: false,
      },
      {
        id: "c",
        status: "queued",
        queuedAt: "2026-09-15T10:00:02Z",
        removed: false,
      },
      {
        id: "r",
        status: "queued",
        queuedAt: "2026-09-15T09:00:00Z",
        removed: true,
      },
      { id: "u", status: "uploading", queuedAt: null, removed: false },
    ]);
    expect([...places]).toStrictEqual([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);
  });
});

describe(byteRange, () => {
  const size = 1000;

  it("без заголовка и с кривым заголовком — файл целиком", () => {
    expect(byteRange(undefined, size)).toStrictEqual({ kind: "full" });
    expect(byteRange("bytes=0-1,5-9", size)).toStrictEqual({ kind: "full" });
    expect(byteRange("items=0-1", size)).toStrictEqual({ kind: "full" });
    expect(byteRange("bytes=-", size)).toStrictEqual({ kind: "full" });
    expect(byteRange("bytes=9-5", size)).toStrictEqual({ kind: "full" });
  });

  it("открытый, закрытый и суффиксный диапазоны", () => {
    expect(byteRange("bytes=0-", size)).toStrictEqual({
      kind: "partial",
      start: 0,
      end: 999,
    });
    expect(byteRange("bytes=100-199", size)).toStrictEqual({
      kind: "partial",
      start: 100,
      end: 199,
    });
    expect(byteRange("bytes=900-5000", size)).toStrictEqual({
      kind: "partial",
      start: 900,
      end: 999,
    });
    expect(byteRange("bytes=-100", size)).toStrictEqual({
      kind: "partial",
      start: 900,
      end: 999,
    });
    expect(byteRange("bytes=-5000", size)).toStrictEqual({
      kind: "partial",
      start: 0,
      end: 999,
    });
  });

  it("начало за концом файла и пустой суффикс — 416", () => {
    expect(byteRange("bytes=1000-", size)).toStrictEqual({
      kind: "unsatisfiable",
    });
    expect(byteRange("bytes=-0", size)).toStrictEqual({
      kind: "unsatisfiable",
    });
    expect(byteRange("bytes=0-", 0)).toStrictEqual({ kind: "unsatisfiable" });
  });
});

describe(chunkSpan, () => {
  const bytes = CHUNK_BYTES * 2 + 100;

  it("полные куски и короткий последний", () => {
    expect(chunkSpan(0, bytes)).toStrictEqual({
      start: 0,
      end: CHUNK_BYTES - 1,
    });
    expect(chunkSpan(2, bytes)).toStrictEqual({
      start: CHUNK_BYTES * 2,
      end: bytes - 1,
    });
  });

  it("куска за концом файла и дробного номера нет", () => {
    expect(chunkSpan(3, bytes)).toBeNull();
    expect(chunkSpan(-1, bytes)).toBeNull();
    expect(chunkSpan(0.5, bytes)).toBeNull();
    expect(chunkSpan(1, CHUNK_BYTES)).toBeNull();
  });
});

describe(titleFromFileName, () => {
  it("отрезает расширение, но не превращает имя в пустоту", () => {
    expect(titleFromFileName("Лекция 3. Энтропия.mp3")).toBe(
      "Лекция 3. Энтропия",
    );
    expect(titleFromFileName("выпуск.final.m4a")).toBe("выпуск.final");
    expect(titleFromFileName(".mp3")).toBe(".mp3");
    expect(titleFromFileName("без расширения")).toBe("без расширения");
  });
});
