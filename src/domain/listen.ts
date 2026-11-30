import type { Day, Instant } from "#src/domain/model.ts";

// Домен раздела «Слушать»: выпуски (подкасты и звук из видео), позиция прослушивания и выводы.
// Файл общий для сервера и клиента: здесь только типы HTTP-контракта и чистые правила, которые
// обязаны совпадать по обе стороны — распознавание ссылки, размер куска аудио, форматирование.
//
// Задачи трекера про этот раздел ничего не знают, и наоборот: общего у них только вход.

/**
 * Размер куска аудио. Кусок — единица и хранения на устройстве (Cache API), и докачки: частичный
 * ответ 206 кэш сохранить не даёт, а целый кусок по отдельному адресу — обычный 200. 512 КБ при
 * 32 кбит/с — около двух минут звука: на станции метро успевает прийти хотя бы один.
 */
export const CHUNK_BYTES = 512 * 1024;

export const MAX_EPISODE_SECONDS = 24 * 60 * 60;
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024 * 1024;

/** Кусок загружаемого файла. Меньше лимита тела в обоих nginx (25 МБ) с запасом на заголовки. */
export const UPLOAD_PART_BYTES = 8 * 1024 * 1024;

/** Скорости воспроизведения — ровно этот ряд, других значений интерфейс не предлагает. */
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

// ─── Выпуск ────────────────────────────────────────────────────────────────────

/**
 * Серверные статусы. «Ждёт сети» и «загрузка прервалась» — состояния устройства, а не сервера:
 * сервер о выпуске, который ещё не дошёл, не знает.
 */
export type EpisodeStatus =
  | "uploading"
  | "queued"
  | "processing"
  | "ready"
  | "error";

export type EpisodeOrigin = "link" | "file";

export interface EpisodeAudio {
  /** Версия файла: при повторном добавлении выпуска меняется, и старые куски на устройстве не подходят. */
  rev: string;
  bytes: number;
  chunks: number;
}

export interface EpisodeUpload {
  id: string;
  size: number;
  received: number;
  fileName: string;
}

export interface Episode {
  /** Создаётся на устройстве: так добавление без сети и повторная отправка не плодят дублей. */
  id: string;
  origin: EpisodeOrigin;
  /** Исходная ссылка; у выпуска из файла — `null`. */
  sourceUrl: string | null;
  title: string;
  author: string;
  /** Версия обложки; `null` — обложки нет, показывается заглушка. */
  coverRev: string | null;
  durationSec: number | null;
  publishedOn: Day | null;
  status: EpisodeStatus;
  /** 0–100 для `uploading` и `processing`. */
  progress: number;
  /** Место в очереди, начиная с 1, для `queued`. */
  queuePlace: number | null;
  /** Человеческий текст ошибки для `error`. */
  error: string | null;
  /** Ссылка оказалась дублем уже существующего выпуска. */
  duplicateOf: string | null;
  audio: EpisodeAudio | null;
  upload: EpisodeUpload | null;
  /**
   * Аудио удалено, но у выпуска остались выводы: название, автор и обложка живут ради них.
   * В библиотеке такой выпуск не показывается.
   */
  removed: boolean;
  listened: boolean;
  positionSec: number;
  /** Момент последнего прослушивания или ручной перемотки — ключ last-write-wins между устройствами. */
  positionAt: Instant | null;
  createdAt: Instant;
}

// ─── Вывод ─────────────────────────────────────────────────────────────────────

export interface Takeaway {
  /** Создаётся на устройстве — повторная отправка после обрыва не создаёт дубль. */
  id: string;
  episodeId: string;
  text: string;
  /** Позиция выпуска, к которой относится вывод; `null` — вывод общий. */
  timecodeSec: number | null;
  createdAt: Instant;
  /** Момент последней правки на устройстве — ключ last-write-wins. */
  updatedAt: Instant;
}

// ─── Состояние раздела ─────────────────────────────────────────────────────────

/** Кто сейчас играет: одно устройство за раз. */
export interface Playback {
  deviceId: string;
  episodeId: string;
  at: Instant;
}

export interface Library {
  /** Живые выпуски и удалённые, у которых остались выводы (`removed: true`). */
  episodes: Episode[];
  takeaways: Takeaway[];
  speed: number;
  speedAt: Instant | null;
  /** Сколько занимает аудио на сервере. */
  serverBytes: number;
  /** Свободного места на диске сервера меньше порога — новые выпуски не принимаются. */
  diskLow: boolean;
  /** Настроена ли расшифровка голоса (ключ Deepgram). */
  voice: boolean;
  playback: Playback | null;
  now: Instant;
}

/** Лёгкий опрос во время воспроизведения: кто играет и чьи позиции изменились. */
export interface Pulse {
  playback: Playback | null;
  positions: {
    episodeId: string;
    positionSec: number;
    listened: boolean;
    positionAt: Instant;
  }[];
  now: Instant;
}

// ─── Ссылка ────────────────────────────────────────────────────────────────────

export type LinkVerdict =
  /** Одно видео или выпуск. `key` есть там, где идентификатор виден из самой ссылки. */
  | { kind: "single"; url: string; key: string | null }
  | { kind: "collection" }
  | { kind: "spotify" }
  | { kind: "invalid" };

export const LINK_MESSAGES = {
  collection: "Нужна ссылка на одно видео или выпуск",
  spotify: "Подкасты Spotify не поддерживаются — они защищены",
  invalid: "Это не похоже на ссылку",
} as const;

/**
 * Разбор ссылки до сети: отсекает плейлисты, каналы и Spotify и достаёт идентификатор видео,
 * если он виден из адреса. Ключ в формате `extractor:id` совпадает с тем, что потом вернёт
 * `yt-dlp` (`extractor_key` в нижнем регистре), — поэтому `youtu.be/…` и `watch?v=…` дают один
 * и тот же ключ и дубль узнаётся сразу, ещё до обработки.
 */
export function linkVerdict(raw: string): LinkVerdict {
  const url = parsedUrl(raw.trim());
  if (url === null) {
    return { kind: "invalid" };
  }
  const host = url.hostname.toLowerCase().replace(/^(www\.|m\.)/, "");
  const parts = url.pathname.split("/").filter((p) => p !== "");

  if (host === "open.spotify.com" || host.endsWith("spotify.link")) {
    return { kind: "spotify" };
  }

  if (host === "youtu.be") {
    const id = parts.at(0);
    return id === undefined
      ? { kind: "invalid" }
      : single(`https://www.youtube.com/watch?v=${id}`, `youtube:${id}`);
  }
  if (host === "youtube.com" || host === "music.youtube.com") {
    return youtube(url, parts);
  }

  if (host === "rutube.ru") {
    const section = parts.at(0);
    const id = parts.at(1);
    if (section === "video" && id !== undefined) {
      return single(`https://rutube.ru/video/${id}/`, `rutube:${id}`);
    }
    if (section === "channel" || section === "plst" || section === "u") {
      return { kind: "collection" };
    }
    return single(url.href, null);
  }

  if (host === "music.yandex.ru" || host === "music.yandex.com") {
    const trackAt = parts.indexOf("track");
    if (trackAt >= 0 && parts.at(trackAt + 1) !== undefined) {
      return single(url.href, null);
    }
    if (parts[0] === "album" || parts[0] === "users" || parts[0] === "artist") {
      return { kind: "collection" };
    }
    return single(url.href, null);
  }

  if (host === "podcasts.apple.com") {
    return url.searchParams.has("i")
      ? single(url.href, null)
      : { kind: "collection" };
  }

  if (host === "youtube-nocookie.com") {
    const section = parts.at(0);
    const id = parts.at(1);
    return section === "embed" && id !== undefined
      ? single(`https://www.youtube.com/watch?v=${id}`, `youtube:${id}`)
      : { kind: "invalid" };
  }

  return single(url.href, null);
}

function youtube(url: URL, parts: readonly string[]): LinkVerdict {
  const section = parts.at(0);
  const id = parts.at(1);
  // `watch?v=…&list=…` — видео из плейлиста: берём само видео, плейлист и таймкод отбрасываем.
  const v = url.searchParams.get("v");
  if (section === "watch" && v !== null && v !== "") {
    return single(`https://www.youtube.com/watch?v=${v}`, `youtube:${v}`);
  }
  if (
    (section === "shorts" || section === "live" || section === "embed") &&
    id !== undefined
  ) {
    return single(`https://www.youtube.com/watch?v=${id}`, `youtube:${id}`);
  }
  if (
    section === "playlist" ||
    section === "watch" ||
    section === "channel" ||
    section === "c" ||
    section === "user" ||
    section?.startsWith("@") === true ||
    section === undefined
  ) {
    return { kind: "collection" };
  }
  return single(url.href, null);
}

function single(url: string, key: string | null): LinkVerdict {
  return { kind: "single", url, key };
}

function parsedUrl(raw: string): URL | null {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)
    ? raw
    : `https://${raw}`;
  if (!URL.canParse(withScheme)) {
    return null;
  }
  const url = new URL(withScheme);
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    !url.hostname.includes(".") ||
    internalHost(url.hostname)
  ) {
    return null;
  }
  return url;
}

/**
 * Адрес внутри сети сервера: `yt-dlp` скачал бы с него что угодно — соседний контейнер, базу,
 * метаданные облака. Выпуск по такой ссылке не нужен никому.
 */
function internalHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.startsWith("[")
  ) {
    return true;
  }
  const octets = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (octets === null) {
    return false;
  }
  const a = Number(octets[1]);
  const b = Number(octets[2]);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

// ─── Форматирование ────────────────────────────────────────────────────────────

/** Таймкод выпуска: «10:51», «1:12:30». Всегда во времени выпуска, без поправки на скорость. */
export function clock(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const ss = String(s).padStart(2, "0");
  if (h > 0) {
    return `${String(h)}:${String(m).padStart(2, "0")}:${ss}`;
  }
  return `${String(m)}:${ss}`;
}

/** Длительность словами: «1 ч 12 мин», «34 мин», «меньше минуты». */
export function spanLabel(totalSec: number): string {
  const minutes = Math.round(Math.max(0, totalSec) / 60);
  if (minutes < 1) {
    return "меньше минуты";
  }
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) {
    return `${String(m)} мин`;
  }
  return m === 0 ? `${String(h)} ч` : `${String(h)} ч ${String(m)} мин`;
}

/** Объём: «820 МБ», «3,4 ГБ». Десятичная запятая — как принято в русском тексте. */
export function bytesLabel(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) {
    return mb < 10 && mb > 0
      ? `${mb.toFixed(1).replace(".", ",")} МБ`
      : `${String(Math.round(mb))} МБ`;
  }
  return `${(mb / 1024).toFixed(1).replace(".", ",")} ГБ`;
}

/** Порядковое место в очереди: «1-й», «2-й». */
export function placeLabel(place: number): string {
  return `${String(place)}-й`;
}

export function chunkCount(bytes: number): number {
  return Math.ceil(bytes / CHUNK_BYTES);
}
