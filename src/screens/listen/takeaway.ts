import { clock, type Takeaway } from "#src/domain/listen.ts";
import type { Draft, Recording } from "#src/listen/idb.ts";
import { RECORD_LIMIT_MS, RECORD_WARN_MS } from "#src/listen/voice.ts";

// Чистые правила шторки вывода и записи вывода: из чего собирается вывод, когда черновик
// пуст, как зовётся таймер и что за пометка у записи. Компоненты только рисуют результат —
// правила проверяются тестами без браузера.

/** Какую шторку открыть: новый вывод к выпуску или правку существующего. */
export interface SheetTarget {
  episodeId: string;
  takeawayId: string | null;
}

/**
 * Шторка живёт в `state` записи истории, а `state` переживает перезагрузку и мог быть
 * записан прошлой версией приложения — поэтому форма проверяется, а не принимается на веру.
 */
export function sheetTarget(state: unknown): SheetTarget | null {
  if (typeof state !== "object" || state === null || !("takeaway" in state)) {
    return null;
  }
  const { takeaway } = state;
  if (
    typeof takeaway !== "object" ||
    takeaway === null ||
    !("episodeId" in takeaway) ||
    !("takeawayId" in takeaway)
  ) {
    return null;
  }
  const { episodeId, takeawayId } = takeaway;
  if (typeof episodeId !== "string") {
    return null;
  }
  if (takeawayId !== null && typeof takeawayId !== "string") {
    return null;
  }
  return { episodeId, takeawayId };
}

/** Ключ черновика: у нового вывода — id выпуска, у правки — `edit:<id>`. */
export function draftKeyOf(target: SheetTarget): string {
  return target.takeawayId === null
    ? target.episodeId
    : `edit:${target.takeawayId}`;
}

/**
 * Черновик, с которого шторка начинает, пока в памяти устройства его нет. Правка стартует с
 * текста и таймкода вывода; новый вывод — с позиции выпуска, но только у готового выпуска:
 * у необработанного позиции ещё нет, и «0:00» соврал бы.
 */
export function initialDraft(input: {
  key: string;
  episodeId: string;
  original: Takeaway | null;
  positionSec: number | null;
  now: string;
}): Draft {
  const { key, episodeId, original, positionSec, now } = input;
  if (original !== null) {
    return {
      key,
      episodeId: original.episodeId,
      text: original.text,
      suggestedSec: original.timecodeSec,
      general: original.timecodeSec === null,
      updatedAt: now,
    };
  }
  return {
    key,
    episodeId,
    text: "",
    suggestedSec: positionSec === null ? null : Math.floor(positionSec),
    general: false,
    updatedAt: now,
  };
}

/**
 * Черновик ничего не несёт: у нового вывода — ни строчки текста, у правки — ничего не
 * изменено. Такой черновик не держится на устройстве: следующее «＋ Вывод» должно взять
 * свежую позицию, а не ту, на которой шторку когда-то открыли и сразу закрыли.
 */
export function draftIsBlank(draft: Draft, original: Takeaway | null): boolean {
  if (original === null) {
    return draft.text.trim() === "";
  }
  return (
    draft.text === original.text && timecodeOf(draft) === original.timecodeSec
  );
}

export function timecodeOf(draft: Draft): number | null {
  return draft.general ? null : draft.suggestedSec;
}

/**
 * Вывод из черновика. Правка сохраняет id и дату создания — лента хронологическая, и
 * исправленная опечатка не должна поднимать вывод наверх.
 */
export function takeawayFromDraft(
  draft: Draft,
  original: Takeaway | null,
  fresh: { id: string; now: string },
): Takeaway {
  const text = draft.text.trim();
  const timecodeSec = timecodeOf(draft);
  if (original !== null) {
    return { ...original, text, timecodeSec, updatedAt: fresh.now };
  }
  return {
    id: fresh.id,
    episodeId: draft.episodeId,
    text,
    timecodeSec,
    createdAt: fresh.now,
    updatedAt: fresh.now,
  };
}

/**
 * Сохранить можно, когда в выводе что-то есть: текст или запись, которая ещё расшифруется.
 * Нераспознанная запись текстом не станет — одна она вывод не делает.
 */
export function canSave(
  draft: Draft,
  recordings: readonly Pick<Recording, "status">[],
  recording: boolean,
): boolean {
  return (
    draft.text.trim() !== "" ||
    recording ||
    recordings.some((r) => r.status === "pending")
  );
}

/** Таймер записи. Предел появляется в подписи только тогда, когда он важен. */
export function timerLabel(elapsedMs: number): { text: string; warn: boolean } {
  const text = clock(elapsedMs / 1000);
  if (elapsedMs < RECORD_WARN_MS) {
    return { text, warn: false };
  }
  return { text: `${text} / ${clock(RECORD_LIMIT_MS / 1000)}`, warn: true };
}

/** Коробка индикатора уровня и самая низкая полоска, px. */
const BAR_BOX = 20;
const BAR_MIN = 3;
/** Середина выше краёв — пять одинаковых полосок читались бы шкалой, а не голосом. */
const BAR_SHAPE: readonly { id: string; k: number }[] = [
  { id: "outer-left", k: 0.55 },
  { id: "inner-left", k: 0.8 },
  { id: "middle", k: 1 },
  { id: "inner-right", k: 0.8 },
  { id: "outer-right", k: 0.55 },
];

/** Высоты пяти полосок уровня звука; `id` — постоянный ключ полоски для React. */
export function levelBars(level: number): { id: string; height: number }[] {
  const clamped = Math.min(1, Math.max(0, level));
  return BAR_SHAPE.map(({ id, k }) => ({
    id,
    height: Math.max(BAR_MIN, Math.round(BAR_BOX * clamped * k)),
  }));
}

export type RecordingMark = "transcribing" | "offline" | "empty" | null;

/**
 * Пометка вывода по его записям. Идущая расшифровка важнее ожидания: пока текст уже едет,
 * «когда появится сеть» было бы неправдой.
 */
export function recordingMark(
  recordings: readonly Pick<Recording, "id" | "status">[],
  transcribing: string | null,
): RecordingMark {
  if (recordings.some((r) => r.id === transcribing)) {
    return "transcribing";
  }
  if (recordings.some((r) => r.status === "pending")) {
    return "offline";
  }
  if (recordings.some((r) => r.status === "empty")) {
    return "empty";
  }
  return null;
}
