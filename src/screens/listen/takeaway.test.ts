import { describe, expect, it } from "vitest";

import type { Takeaway } from "#src/domain/listen.ts";
import type { Draft } from "#src/listen/idb.ts";

import {
  canSave,
  draftIsBlank,
  draftKeyOf,
  initialDraft,
  levelBars,
  recordingMark,
  sheetTarget,
  takeawayFromDraft,
  timerLabel,
} from "./takeaway.ts";

const NOW = "2026-09-15T08:41:00.000Z";
const LATER = "2026-09-15T09:00:00.000Z";

describe(sheetTarget, () => {
  it("достаёт шторку нового вывода и шторку правки", () => {
    expect(
      sheetTarget({
        layers: [],
        takeaway: { episodeId: "e1", takeawayId: null },
      }),
    ).toStrictEqual({ episodeId: "e1", takeawayId: null });
    expect(
      sheetTarget({ takeaway: { episodeId: "e1", takeawayId: "t1" } }),
    ).toStrictEqual({ episodeId: "e1", takeawayId: "t1" });
  });

  it("не принимает чужую или испорченную форму", () => {
    expect(sheetTarget(null)).toBeNull();
    expect(sheetTarget("takeaway")).toBeNull();
    expect(sheetTarget({ layers: ["x"] })).toBeNull();
    expect(sheetTarget({ takeaway: null })).toBeNull();
    expect(sheetTarget({ takeaway: { episodeId: "e1" } })).toBeNull();
    expect(
      sheetTarget({ takeaway: { episodeId: 1, takeawayId: null } }),
    ).toBeNull();
    expect(
      sheetTarget({ takeaway: { episodeId: "e1", takeawayId: 5 } }),
    ).toBeNull();
  });
});

describe(draftKeyOf, () => {
  it("даёт новому выводу ключ выпуска, а правке — свой", () => {
    expect(draftKeyOf({ episodeId: "e1", takeawayId: null })).toBe("e1");
    expect(draftKeyOf({ episodeId: "e1", takeawayId: "t1" })).toBe("edit:t1");
  });
});

describe(initialDraft, () => {
  it("подставляет позицию готового выпуска с точностью до секунды", () => {
    expect(
      initialDraft({
        key: "e1",
        episodeId: "e1",
        original: null,
        positionSec: 1450.7,
        now: NOW,
      }),
    ).toStrictEqual(draft({ suggestedSec: 1450 }));
  });

  it("не придумывает таймкод необработанному выпуску", () => {
    expect(
      initialDraft({
        key: "e1",
        episodeId: "e1",
        original: null,
        positionSec: null,
        now: NOW,
      }).suggestedSec,
    ).toBeNull();
  });

  it("начинает правку с текста и таймкода вывода", () => {
    expect(
      initialDraft({
        key: "edit:t1",
        episodeId: "e1",
        original: takeaway({ timecodeSec: null }),
        positionSec: 99,
        now: NOW,
      }),
    ).toStrictEqual(
      draft({
        key: "edit:t1",
        text: "Мысль",
        suggestedSec: null,
        general: true,
      }),
    );
  });
});

describe(draftIsBlank, () => {
  it("считает новый черновик пустым, пока в нём нет текста", () => {
    expect(draftIsBlank(draft({ text: " \n " }), null)).toBe(true);
    expect(draftIsBlank(draft({ text: "а" }), null)).toBe(false);
  });

  it("считает правку пустой, пока ничего не изменено", () => {
    const original = takeaway({ timecodeSec: 1450 });
    const unchanged = draft({ text: "Мысль", suggestedSec: 1450 });
    expect(draftIsBlank(unchanged, original)).toBe(true);
    expect(draftIsBlank({ ...unchanged, general: true }, original)).toBe(false);
    expect(draftIsBlank({ ...unchanged, text: "Мысль!" }, original)).toBe(
      false,
    );
  });
});

describe(takeawayFromDraft, () => {
  it("собирает новый вывод с таймкодом и обрезанным текстом", () => {
    expect(
      takeawayFromDraft(draft({ text: "  Мысль\nвторая  " }), null, {
        id: "t9",
        now: LATER,
      }),
    ).toStrictEqual({
      id: "t9",
      episodeId: "e1",
      text: "Мысль\nвторая",
      timecodeSec: 1450,
      createdAt: LATER,
      updatedAt: LATER,
    });
  });

  it("у общего вывода таймкода нет", () => {
    expect(
      takeawayFromDraft(draft({ text: "а", general: true }), null, {
        id: "t9",
        now: LATER,
      }).timecodeSec,
    ).toBeNull();
  });

  it("правка сохраняет id и дату создания", () => {
    expect(
      takeawayFromDraft(
        draft({ key: "edit:t1", text: "Иначе", suggestedSec: 60 }),
        takeaway({ timecodeSec: 1450 }),
        { id: "unused", now: LATER },
      ),
    ).toStrictEqual({
      ...takeaway({ timecodeSec: 60 }),
      text: "Иначе",
      updatedAt: LATER,
    });
  });
});

describe(canSave, () => {
  it("не даёт сохранить пустой вывод без записи", () => {
    expect(canSave(draft({ text: " " }), [], false)).toBe(false);
    expect(canSave(draft({ text: " " }), [{ status: "empty" }], false)).toBe(
      false,
    );
  });

  it("даёт сохранить текст, идущую запись и запись, ждущую расшифровки", () => {
    expect(canSave(draft({ text: "а" }), [], false)).toBe(true);
    expect(canSave(draft(), [], true)).toBe(true);
    expect(canSave(draft(), [{ status: "pending" }], false)).toBe(true);
  });
});

describe(timerLabel, () => {
  it("показывает предел только в последние 30 секунд", () => {
    expect(timerLabel(42_400)).toStrictEqual({ text: "0:42", warn: false });
    expect(timerLabel(569_900)).toStrictEqual({ text: "9:29", warn: false });
    expect(timerLabel(572_000)).toStrictEqual({
      text: "9:32 / 10:00",
      warn: true,
    });
  });
});

describe(levelBars, () => {
  it("держит полоски не ниже 3px и не выше коробки", () => {
    expect(levelBars(0).map((b) => b.height)).toStrictEqual([3, 3, 3, 3, 3]);
    expect(levelBars(1).map((b) => b.height)).toStrictEqual([
      11, 16, 20, 16, 11,
    ]);
    expect(levelBars(7).map((b) => b.height)).toStrictEqual([
      11, 16, 20, 16, 11,
    ]);
  });

  it("даёт полоскам постоянные разные ключи", () => {
    const ids = levelBars(0.5).map((b) => b.id);
    expect(new Set(ids).size).toBe(5);
    expect(levelBars(0.1).map((b) => b.id)).toStrictEqual(ids);
  });
});

describe(recordingMark, () => {
  it("ставит идущую расшифровку выше ожидания сети, а ожидание — выше нераспознанной", () => {
    const pending = { id: "r1", status: "pending" } as const;
    const empty = { id: "r2", status: "empty" } as const;
    expect(recordingMark([pending, empty], "r1")).toBe("transcribing");
    expect(recordingMark([pending, empty], null)).toBe("offline");
    expect(recordingMark([empty], "r9")).toBe("empty");
    expect(recordingMark([], null)).toBeNull();
  });
});

function draft(patch: Partial<Draft> = {}): Draft {
  return {
    key: "e1",
    episodeId: "e1",
    text: "",
    suggestedSec: 1450,
    general: false,
    updatedAt: NOW,
    ...patch,
  };
}

function takeaway(patch: Partial<Takeaway> = {}): Takeaway {
  return {
    id: "t1",
    episodeId: "e1",
    text: "Мысль",
    timecodeSec: 1450,
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
  };
}
