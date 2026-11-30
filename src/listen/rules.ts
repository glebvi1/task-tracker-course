import {
  CHUNK_BYTES,
  type Episode,
  type Takeaway,
} from "#src/domain/listen.ts";
import type { Instant } from "#src/domain/model.ts";

// Чистые правила раздела «Слушать» на устройстве: что считать начатым, откуда продолжать, в
// каком порядке докачивать и как раскладывать выводы. Всё, что зависит от времени, получает
// «сейчас» аргументом — так правила проверяются тестами без подмены часов.

/** Пауза дольше минуты — при продолжении отматываем на 5 секунд, чтобы не терять нить. */
export const REWIND_AFTER_MS = 60_000;
export const REWIND_SEC = 5;

/** Остановка в последних 30 секундах считается дослушиванием. */
export const TAIL_SEC = 30;

/** Шаг кнопок перемотки и команд «следующий/предыдущий» с наушников. */
export const SKIP_SEC = 15;

/** Кроме скачанного, на устройстве живут временные копии стольких последних выпусков. */
export const TEMP_COPIES = 3;

/** Порог жёлтого предупреждения об объёме аудио на сервере. */
export const SERVER_WARN_BYTES = 5 * 1024 * 1024 * 1024;

// ─── Позиция ───────────────────────────────────────────────────────────────────

export interface PositionMark {
  positionSec: number;
  listened: boolean;
  at: Instant;
}

/**
 * Позиция выпуска, которую видит устройство: самое свежее прослушивание побеждает, откуда бы
 * оно ни пришло. Сервер хранит то же правило, но локальная отметка может ещё не доехать.
 */
export function freshest(
  episode: Pick<Episode, "positionSec" | "listened" | "positionAt">,
  local: PositionMark | null,
): PositionMark | null {
  const remote =
    episode.positionAt === null
      ? null
      : {
          positionSec: episode.positionSec,
          listened: episode.listened,
          at: episode.positionAt,
        };
  if (local === null) {
    return remote;
  }
  if (remote === null) {
    return local;
  }
  return local.at > remote.at ? local : remote;
}

/**
 * С какой секунды продолжать. Пауза дольше минуты — в том числе после перезапуска приложения,
 * когда момент паузы на этом устройстве неизвестен, — отматывает на 5 секунд; короткая пауза
 * продолжает ровно с места.
 */
export function resumeAt(
  positionSec: number,
  pausedAt: number | null,
  now: number,
): number {
  if (positionSec <= 0) {
    return 0;
  }
  const long = pausedAt === null || now - pausedAt > REWIND_AFTER_MS;
  return long ? Math.max(0, positionSec - REWIND_SEC) : positionSec;
}

export function inTail(positionSec: number, durationSec: number): boolean {
  return durationSec > 0 && durationSec - positionSec <= TAIL_SEC;
}

// ─── Куски аудио ───────────────────────────────────────────────────────────────

export function chunkAt(byte: number): number {
  return Math.floor(byte / CHUNK_BYTES);
}

/** Длина куска: все по `CHUNK_BYTES`, последний — остаток файла. */
export function chunkLength(n: number, bytes: number): number {
  return Math.min(CHUNK_BYTES, bytes - n * CHUNK_BYTES);
}

/**
 * Порядок докачки: от текущего места до конца выпуска, потом от начала до текущего места.
 * Слушают вперёд, и именно этот кусок нужен в метро первым.
 */
export function fetchOrder(
  chunks: number,
  from: number,
  have: ReadonlySet<number>,
): number[] {
  const start = Math.min(Math.max(0, from), Math.max(0, chunks - 1));
  const order: number[] = [];
  for (let n = start; n < chunks; n++) {
    if (!have.has(n)) {
      order.push(n);
    }
  }
  for (let n = 0; n < start; n++) {
    if (!have.has(n)) {
      order.push(n);
    }
  }
  return order;
}

/**
 * Какие отрезки выпуска лежат на устройстве, в долях от 0 до 1 — для полосы «буфера» на
 * ползунке. Соседние куски склеиваются в один отрезок.
 */
export function savedSpans(
  chunks: number,
  have: ReadonlySet<number>,
): { from: number; to: number }[] {
  const spans: { from: number; to: number }[] = [];
  if (chunks <= 0) {
    return spans;
  }
  let open: number | null = null;
  for (let n = 0; n <= chunks; n++) {
    const present = n < chunks && have.has(n);
    if (present && open === null) {
      open = n;
    }
    if (!present && open !== null) {
      spans.push({ from: open / chunks, to: n / chunks });
      open = null;
    }
  }
  return spans;
}

/**
 * Сколько секунд подряд можно слушать без сети с данной позиции. Байты переводятся в секунды
 * пропорцией: битрейт у файла постоянный, погрешность — доли куска.
 */
export function offlineRunSec(
  positionSec: number,
  durationSec: number,
  chunks: number,
  have: ReadonlySet<number>,
): number {
  if (durationSec <= 0 || chunks <= 0) {
    return 0;
  }
  const first = Math.min(
    chunks - 1,
    Math.floor((positionSec / durationSec) * chunks),
  );
  let n = first;
  while (n < chunks && have.has(n)) {
    n++;
  }
  const until = (n / chunks) * durationSec;
  return Math.max(0, until - positionSec);
}

/**
 * Какие выпуски держать на устройстве: скачанные по кнопке, играющий, выпуск из «Продолжить»
 * и временные копии трёх последних прослушиваемых. Остальные временные копии стираются.
 */
export function keptOnDevice(input: {
  downloaded: readonly string[];
  recent: readonly { id: string; lastListenedAt: number }[];
  playing: string | null;
  continued: string | null;
}): Set<string> {
  const kept = new Set(input.downloaded);
  const recent = input.recent
    .slice()
    .sort((a, b) => b.lastListenedAt - a.lastListenedAt)
    .slice(0, TEMP_COPIES);
  for (const r of recent) {
    kept.add(r.id);
  }
  if (input.playing !== null) {
    kept.add(input.playing);
  }
  if (input.continued !== null) {
    kept.add(input.continued);
  }
  return kept;
}

// ─── Библиотека ────────────────────────────────────────────────────────────────

export type LibraryFilter =
  | "unfinished"
  | "listening"
  | "fresh"
  | "saved"
  | "listened"
  | "all";

export const FILTERS: readonly { id: LibraryFilter; label: string }[] = [
  { id: "unfinished", label: "Не дослушано" },
  { id: "listening", label: "Слушаю" },
  { id: "fresh", label: "Не начато" },
  { id: "saved", label: "Скачано" },
  { id: "listened", label: "Прослушано" },
  { id: "all", label: "Все" },
];

/** Что о выпуске нужно фильтрам и сортировке — без привязки к тому, как он нарисован. */
export interface Shelved {
  id: string;
  title: string;
  author: string;
  createdAt: Instant;
  positionSec: number;
  listened: boolean;
  positionAt: Instant | null;
  /** Весь файл лежит на устройстве — выпуск можно слушать без сети. */
  saved: boolean;
  /** Скачан по кнопке и лежит целиком. Временная копия — не «Скачано», её уберут без спроса. */
  downloaded: boolean;
}

/**
 * Список библиотеки. Поиск идёт по всей библиотеке, какой бы фильтр ни стоял: фильтр —
 * способ смотреть, а поиск — способ найти, и найденное не должно прятаться за чипом.
 */
export function shelf<T extends Shelved>(
  items: readonly T[],
  filter: LibraryFilter,
  query: string,
): T[] {
  const needle = folded(query.trim());
  if (needle !== "") {
    return items
      .filter((x) => folded(`${x.title} ${x.author}`).includes(needle))
      .sort(newestFirst);
  }
  const chosen = items.filter((x) => matches(x, filter));
  if (filter === "listening") {
    return chosen.sort((a, b) =>
      (b.positionAt ?? "").localeCompare(a.positionAt ?? ""),
    );
  }
  return chosen.sort(newestFirst);
}

function matches(x: Shelved, filter: LibraryFilter): boolean {
  switch (filter) {
    case "unfinished": {
      return !x.listened;
    }
    case "listening": {
      return !x.listened && x.positionSec > 0;
    }
    case "fresh": {
      return !x.listened && x.positionSec <= 0;
    }
    case "saved": {
      return x.downloaded;
    }
    case "listened": {
      return x.listened;
    }
    case "all": {
      return true;
    }
  }
}

function newestFirst(a: Shelved, b: Shelved): number {
  return b.createdAt.localeCompare(a.createdAt);
}

/**
 * Выпуск для карточки «Продолжить»: начатый и не дослушанный, с самым свежим прослушиванием.
 * Правило одно на все устройства — свежесть берётся из общей отметки, а не из того, что
 * играло здесь.
 */
export function continued<T extends Shelved & { playable: boolean }>(
  items: readonly T[],
): T | null {
  let best: T | null = null;
  for (const x of items) {
    if (!x.playable || x.listened || x.positionSec <= 0) {
      continue;
    }
    if (best === null || (x.positionAt ?? "") > (best.positionAt ?? "")) {
      best = x;
    }
  }
  return best;
}

export function folded(text: string): string {
  return text.toLowerCase().replaceAll("ё", "е");
}

// ─── Выводы ────────────────────────────────────────────────────────────────────

/** Выводы под плеером: сначала с таймкодом по порядку выпуска, потом общие — свежие сверху. */
export function episodeOrder(takeaways: readonly Takeaway[]): Takeaway[] {
  const timed = takeaways
    .filter((t) => t.timecodeSec !== null)
    .sort((a, b) => (a.timecodeSec ?? 0) - (b.timecodeSec ?? 0));
  const general = takeaways
    .filter((t) => t.timecodeSec === null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return [...timed, ...general];
}

/**
 * Лента всех выводов: свежие сверху, идущие подряд выводы одного выпуска — под одной шапкой.
 * Подряд, а не «все выводы выпуска вместе»: лента хронологическая, и перетасовка ради
 * группировки соврала бы о том, когда что было записано.
 */
export function feedGroups(
  takeaways: readonly Takeaway[],
): { episodeId: string; items: Takeaway[] }[] {
  const sorted = takeaways
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const groups: { episodeId: string; items: Takeaway[] }[] = [];
  for (const t of sorted) {
    const last = groups.at(-1);
    if (last?.episodeId === t.episodeId) {
      last.items.push(t);
    } else {
      groups.push({ episodeId: t.episodeId, items: [t] });
    }
  }
  return groups;
}

export function takeawayMatches(
  takeaway: Takeaway,
  episodeTitle: string,
  query: string,
): boolean {
  const needle = folded(query.trim());
  return (
    needle === "" || folded(`${takeaway.text} ${episodeTitle}`).includes(needle)
  );
}

/** Расшифровка дописывается в конец текста с новой строки. */
export function appended(text: string, addition: string): string {
  const head = text.trimEnd();
  const tail = addition.trim();
  if (tail === "") {
    return text;
  }
  return head === "" ? tail : `${head}\n${tail}`;
}
