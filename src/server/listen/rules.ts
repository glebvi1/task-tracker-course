import { CHUNK_BYTES, type EpisodeStatus } from "#src/domain/listen.ts";
import type { Instant } from "#src/domain/model.ts";

// Чистые правила раздела «Слушать»: кто побеждает между устройствами, место в очереди, какой
// диапазон байтов отдавать. Хранилище и HTTP только применяют их — так решение проверяется
// юнит-тестом, а не собирается заново в каждом SQL-запросе.

/**
 * Насколько метке времени с устройства разрешено опережать часы сервера. Часы телефона
 * расходятся на секунды, а не на минуты; метка из далёкого будущего навсегда выиграла бы
 * last-write-wins у любой следующей записи, поэтому она прижимается к «сейчас».
 */
const FUTURE_SLACK_MS = 5 * 60_000;

/** Метка с устройства в каноническом ISO UTC, прижатая к серверному «сейчас». */
export function settledAt(at: Instant, now: Date): Instant {
  const t = Date.parse(at);
  if (t > now.getTime() + FUTURE_SLACK_MS) {
    return now.toISOString();
  }
  return new Date(t).toISOString();
}

/** Строго свежее — last-write-wins. Равные метки не перезаписывают: это повтор той же отправки. */
export function newer(candidate: Instant, current: Instant | null): boolean {
  return current === null || Date.parse(candidate) > Date.parse(current);
}

/**
 * Побеждает ли правка вывода. Надгробие — такая же запись со своим моментом: удаление на одном
 * устройстве и более поздняя правка на другом дают правку, более ранняя — удаление.
 */
export function takeawayEditWins(
  updatedAt: Instant,
  current: { updatedAt: Instant; deletedAt: Instant | null } | null,
): boolean {
  if (current === null) {
    return true;
  }
  return (
    newer(updatedAt, current.updatedAt) &&
    (current.deletedAt === null || newer(updatedAt, current.deletedAt))
  );
}

/** Удаление вывода применяется, если оно не старше последней правки и не повторяет надгробие. */
export function takeawayDeleteWins(
  at: Instant,
  current: { updatedAt: Instant; deletedAt: Instant | null },
): boolean {
  return (
    Date.parse(at) >= Date.parse(current.updatedAt) &&
    (current.deletedAt === null || newer(at, current.deletedAt))
  );
}

export interface QueueEntry {
  id: string;
  status: EpisodeStatus;
  queuedAt: Instant | null;
  removed: boolean;
}

/**
 * Места в очереди, начиная с 1. Порядок тот же, в каком воркер берёт выпуски: по моменту
 * постановки, при равенстве — по id, иначе номера на экране и фактический порядок разошлись бы.
 */
export function queuePlaces(
  entries: readonly QueueEntry[],
): ReadonlyMap<string, number> {
  const queued = entries
    .filter((e) => e.status === "queued" && !e.removed)
    .toSorted(function byQueue(a, b) {
      const at = (a.queuedAt ?? "").localeCompare(b.queuedAt ?? "");
      return at === 0 ? compareText(a.id, b.id) : at;
    });
  return new Map(queued.map((e, index) => [e.id, index + 1]));
}

export type ByteRange =
  | { kind: "full" }
  | { kind: "partial"; start: number; end: number }
  | { kind: "unsatisfiable" };

/**
 * Разбор заголовка `Range` для одного файла. Кривой или составной диапазон по RFC 9110 можно
 * просто проигнорировать и отдать файл целиком — так и делаем: плееру это не мешает, а разбор
 * нескольких диапазонов ради multipart-ответа никому здесь не нужен.
 */
export function byteRange(header: string | undefined, size: number): ByteRange {
  if (header === undefined) {
    return { kind: "full" };
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) {
    return { kind: "full" };
  }
  const [, from = "", to = ""] = match;
  if (from === "" && to === "") {
    return { kind: "full" };
  }
  if (from === "") {
    const suffix = Number(to);
    if (suffix === 0 || size === 0) {
      return { kind: "unsatisfiable" };
    }
    return {
      kind: "partial",
      start: Math.max(0, size - suffix),
      end: size - 1,
    };
  }
  const start = Number(from);
  if (to !== "" && Number(to) < start) {
    return { kind: "full" };
  }
  if (start >= size) {
    return { kind: "unsatisfiable" };
  }
  const end = to === "" ? size - 1 : Math.min(Number(to), size - 1);
  return { kind: "partial", start, end };
}

/** Байты куска `n` (включительно) или `null`, если такого куска у файла нет. */
export function chunkSpan(
  n: number,
  bytes: number,
): { start: number; end: number } | null {
  if (!Number.isSafeInteger(n) || n < 0) {
    return null;
  }
  const start = n * CHUNK_BYTES;
  if (start >= bytes) {
    return null;
  }
  return { start, end: Math.min(bytes, start + CHUNK_BYTES) - 1 };
}

/** Название выпуска из имени файла: без расширения, а если имя из одного расширения — как есть. */
export function titleFromFileName(fileName: string): string {
  const base = fileName
    .trim()
    .replace(/\.[^.\s]{1,10}$/, "")
    .trim();
  return (base === "" ? fileName.trim() : base).slice(0, 400);
}

/** Сравнение без учёта локали: порядок очереди не должен зависеть от настроек сервера. */
function compareText(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}
