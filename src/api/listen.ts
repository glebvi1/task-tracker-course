import { ApiError } from "#src/api/client.ts";
import type {
  Episode,
  Library,
  Playback,
  Pulse,
  Takeaway,
} from "#src/domain/listen.ts";
import type { PositionMark } from "#src/listen/rules.ts";

// HTTP-клиент раздела «Слушать». Отдельно от `client.ts`, потому что у раздела другой
// контракт с сетью: задачи без сети просто недоступны, а здесь «нет сети» — штатное
// состояние, после которого операция ждёт и повторяется. Поэтому обрыв связи отличается от
// ответа сервера отдельным типом ошибки, а 401 не выбрасывает на экран входа.

/** Сервер не ответил вовсе: нет сети, прод недоступен, прокси вернул не наш ответ. */
export class OfflineError extends Error {
  constructor() {
    super("нет связи с сервером");
    this.name = "OfflineError";
  }
}

/** Сервер трекера отвечает за секунды; дольше — это сеть, которая есть, но не работает. */
const REQUEST_TIMEOUT_MS = 30_000;
/** Часть загрузки — 8 МБ: на медленной мобильной сети это минуты, а не секунды. */
const PART_TIMEOUT_MS = 180_000;
const TRANSCRIBE_TIMEOUT_MS = 480_000;

export function library(): Promise<Library> {
  return call<Library>("GET", "/api/listen/library");
}

export function pulse(since: string): Promise<Pulse> {
  return call<Pulse>(
    "GET",
    `/api/listen/pulse?since=${encodeURIComponent(since)}`,
  );
}

export function addLink(
  id: string,
  url: string,
): Promise<{ episode: Episode; duplicate: boolean; restored: boolean }> {
  return call("POST", "/api/listen/episodes", { id, url });
}

export function startUpload(
  id: string,
  fileName: string,
  size: number,
): Promise<{ episode: Episode }> {
  return call("POST", "/api/listen/uploads", { id, fileName, size });
}

export function uploadState(
  uploadId: string,
): Promise<{ received: number; size: number }> {
  return call("GET", `/api/listen/uploads/${encodeURIComponent(uploadId)}`);
}

export async function putPart(
  uploadId: string,
  offset: number,
  part: Blob,
  signal: AbortSignal,
): Promise<{ received: number; size: number; episode: Episode }> {
  return call(
    "PUT",
    `/api/listen/uploads/${encodeURIComponent(uploadId)}?offset=${String(offset)}`,
    part,
    { signal, timeoutMs: PART_TIMEOUT_MS },
  );
}

export function rename(id: string, title: string): Promise<Episode> {
  return call("PATCH", `/api/listen/episodes/${encodeURIComponent(id)}`, {
    title,
  });
}

export function retry(id: string): Promise<Episode> {
  return call("POST", `/api/listen/episodes/${encodeURIComponent(id)}/retry`);
}

export function removeEpisode(id: string): Promise<{ removed: boolean }> {
  return call("DELETE", `/api/listen/episodes/${encodeURIComponent(id)}`);
}

export function savePosition(
  id: string,
  mark: PositionMark,
  keepalive = false,
): Promise<Episode> {
  return call(
    "PUT",
    `/api/listen/episodes/${encodeURIComponent(id)}/position`,
    { positionSec: mark.positionSec, listened: mark.listened, at: mark.at },
    { keepalive },
  );
}

export function putTakeaway(
  takeaway: Takeaway,
): Promise<{ takeaway: Takeaway | null }> {
  return call(
    "PUT",
    `/api/listen/takeaways/${encodeURIComponent(takeaway.id)}`,
    {
      episodeId: takeaway.episodeId,
      text: takeaway.text,
      timecodeSec: takeaway.timecodeSec,
      createdAt: takeaway.createdAt,
      updatedAt: takeaway.updatedAt,
    },
  );
}

export function deleteTakeaway(id: string, at: string): Promise<null> {
  return call(
    "DELETE",
    `/api/listen/takeaways/${encodeURIComponent(id)}?at=${encodeURIComponent(at)}`,
  );
}

export function saveSpeed(
  speed: number,
  at: string,
): Promise<{ speed: number; speedAt: string | null }> {
  return call("PUT", "/api/listen/settings", { speed, at });
}

export function claimPlayback(
  deviceId: string,
  episodeId: string,
  at: string,
): Promise<Playback> {
  return call("POST", "/api/listen/playback", { deviceId, episodeId, at });
}

export type Transcript = { kind: "text"; text: string } | { kind: "empty" };

/**
 * Расшифровка голосового вывода тем же эндпоинтом, что голос в задачах. Пустой результат
 * (тишина, шум) — не отказ, а ответ: запись остаётся, человек решает, что с ней делать.
 */
export async function transcribeVoice(audio: Blob): Promise<Transcript> {
  const form = new FormData();
  form.append("audio", audio, "takeaway.webm");
  const res = await fetch("/api/voice/transcribe", {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
  }).catch(() => null);
  if (res === null) {
    throw new OfflineError();
  }
  const payload = await envelope(res);
  if (res.status === 422) {
    return { kind: "empty" };
  }
  if (payload === null || res.status >= 500) {
    // 502 от Deepgram или прокси — та же «связь не сложилась»: запись ждёт и повторится.
    throw new OfflineError();
  }
  if (!res.ok || payload.ok !== true || typeof payload.text !== "string") {
    throw new ApiError(res.status, detailOf(payload));
  }
  return payload.text.trim() === ""
    ? { kind: "empty" }
    : { kind: "text", text: payload.text };
}

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  extra: { signal?: AbortSignal; keepalive?: boolean; timeoutMs?: number } = {},
): Promise<T> {
  const init: RequestInit = { method, cache: "no-store" };
  if (body instanceof Blob) {
    init.headers = { "content-type": "application/octet-stream" };
    init.body = body;
  } else if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  // Без таймаута «сеть есть, но не работает» (метро) повесила бы запрос на минуты, а с ним и
  // всю очередь синхронизации.
  const timeout = AbortSignal.timeout(extra.timeoutMs ?? REQUEST_TIMEOUT_MS);
  init.signal =
    extra.signal === undefined
      ? timeout
      : AbortSignal.any([extra.signal, timeout]);
  if (extra.keepalive === true) {
    init.keepalive = true;
  }

  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (e) {
    if (extra.signal?.aborted === true) {
      throw e;
    }
    throw new OfflineError();
  }
  const payload = await envelope(res);
  // Ответ не нашим конвертом — это прокси или страница ошибки провайдера, а не сервер трекера.
  if (payload === null) {
    throw new OfflineError();
  }
  if (!res.ok || payload.ok !== true) {
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      throw new OfflineError();
    }
    throw new ApiError(res.status, detailOf(payload));
  }
  return payload.result as T;
}

async function envelope(
  res: Response,
): Promise<(Record<string, unknown> & { ok?: unknown }) | null> {
  const parsed: unknown = await res.json().catch(() => null);
  return typeof parsed === "object" && parsed !== null && "ok" in parsed
    ? { ...parsed }
    : null;
}

function detailOf(payload: Record<string, unknown> | null): string {
  const detail = payload?.detail;
  return typeof detail === "string" ? detail : "ошибка запроса";
}
