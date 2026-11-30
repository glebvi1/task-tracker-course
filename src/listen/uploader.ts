import { ApiError } from "#src/api/client.ts";
import * as api from "#src/api/listen.ts";
import { OfflineError } from "#src/api/listen.ts";
import { MAX_UPLOAD_BYTES, UPLOAD_PART_BYTES } from "#src/domain/listen.ts";

import { entryOf, hub, newId, without } from "./hub.ts";
import { entries, remove, write } from "./idb.ts";
import { adoptEpisode, refresh, sync } from "./sync.ts";

// Загрузка файлов частями с докачкой по смещению. Файл читается срезами — в память целиком не
// попадает ни на устройстве, ни на сервере. Загрузка живёт вне экранов, поэтому не прерывается,
// пока человек ходит по разделам; обрыв связи оставляет её «прерванной», и она продолжается с
// места обрыва сама, как только сервер снова ответит.
//
// Закрыли приложение — объект `File` потерян (браузер не даёт сохранить его без копирования
// гигабайтов в IndexedDB). Тогда «Продолжить» просит выбрать тот же файл, сверяет имя и размер и
// докачивает только остаток.

export interface UploadInfo {
  episodeId: string;
  fileName: string;
  size: number;
  received: number;
  startedAt: string;
  phase: "starting" | "running" | "interrupted" | "need-file" | "failed";
  error: string | null;
}

export const uploads = hub<Readonly<Record<string, UploadInfo>>>({});

const MAX_BACKOFF_MS = 30_000;

const files = new Map<string, File>();
const queue: string[] = [];
let running = false;
let backoff = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let started = false;

export async function startUploader(): Promise<void> {
  if (started) {
    return;
  }
  started = true;
  window.addEventListener("online", () => {
    backoff = 0;
    resumeInterrupted();
  });
  const stored = await entries("uploads").catch(() => []);
  for (const [episodeId, record] of stored) {
    patch(episodeId, {
      episodeId,
      fileName: record.fileName,
      size: record.size,
      received: 0,
      startedAt: new Date(record.lastModified).toISOString(),
      phase: "need-file",
      error: null,
    });
  }
  sync.subscribe(reconcile);
  reconcile();
}

/** Серверный снимок знает, сколько уже принято, и закончилась ли загрузка на другом запуске. */
function reconcile(): void {
  const { library } = sync.get();
  if (library === null) {
    return;
  }
  for (const info of Object.values(uploads.get())) {
    if (info.phase !== "need-file") {
      continue;
    }
    const episode = library.episodes.find((e) => e.id === info.episodeId);
    if (episode === undefined || episode.status !== "uploading") {
      void finish(info.episodeId);
      continue;
    }
    if (episode.upload !== null && episode.upload.received !== info.received) {
      patch(info.episodeId, { received: episode.upload.received });
    }
  }
}

export type UploadRejection = { fileName: string; text: string };

/** Каждый файл — отдельный выпуск. `episodeId` — «Добавить заново» к удалённому выпуску из файла. */
export async function startUploads(
  list: readonly File[],
  episodeId: string | null = null,
): Promise<UploadRejection[]> {
  const rejected: UploadRejection[] = [];
  for (const file of list) {
    if (file.size > MAX_UPLOAD_BYTES) {
      rejected.push({ fileName: file.name, text: "Файл больше 5 ГБ" });
      continue;
    }
    if (file.size === 0) {
      rejected.push({ fileName: file.name, text: "Файл пустой" });
      continue;
    }
    const id = episodeId ?? newId();
    files.set(id, file);
    await write("uploads", id, {
      episodeId: id,
      fileName: file.name,
      size: file.size,
      lastModified: Date.now(),
    }).catch(() => undefined);
    patch(id, {
      episodeId: id,
      fileName: file.name,
      size: file.size,
      received: 0,
      startedAt: new Date().toISOString(),
      phase: "starting",
      error: null,
    });
    queue.push(id);
  }
  void pump();
  return rejected;
}

/** «Продолжить» после закрытия приложения: тот же файл, докачивается остаток. */
export function resumeWithFile(episodeId: string, file: File): string | null {
  const info = entryOf(uploads.get(), episodeId);
  if (info === undefined) {
    return "Загрузка не найдена";
  }
  if (file.name !== info.fileName || file.size !== info.size) {
    return `Это другой файл — выберите «${info.fileName}»`;
  }
  files.set(episodeId, file);
  patch(episodeId, { phase: "starting", error: null });
  enqueue(episodeId);
  return null;
}

export function resume(episodeId: string): void {
  if (!files.has(episodeId)) {
    patch(episodeId, { phase: "need-file" });
    return;
  }
  patch(episodeId, { phase: "starting", error: null });
  enqueue(episodeId);
}

export function hasFile(episodeId: string): boolean {
  return files.has(episodeId);
}

export function uploading(): boolean {
  return Object.values(uploads.get()).some(
    (u) =>
      u.phase === "running" ||
      u.phase === "starting" ||
      // Прерванная держит в памяти страницы `File`: перезагрузка заставила бы выбирать его заново.
      u.phase === "interrupted",
  );
}

export async function dismissUpload(episodeId: string): Promise<void> {
  await finish(episodeId);
}

function resumeInterrupted(): void {
  for (const info of Object.values(uploads.get())) {
    if (info.phase === "interrupted") {
      resume(info.episodeId);
    }
  }
}

function enqueue(id: string): void {
  if (!queue.includes(id)) {
    queue.push(id);
  }
  void pump();
}

async function pump(): Promise<void> {
  if (running) {
    return;
  }
  running = true;
  try {
    while (queue.length > 0) {
      const [id = ""] = queue;
      if (id === "") {
        break;
      }
      const outcome = await upload(id);
      queue.shift();
      if (outcome === "offline") {
        retryLater();
        break;
      }
    }
  } finally {
    running = false;
  }
}

async function upload(id: string): Promise<"done" | "offline" | "failed"> {
  const file = files.get(id);
  if (file === undefined) {
    patch(id, { phase: "need-file" });
    return "failed";
  }
  try {
    const known = sync.get().library?.episodes.find((e) => e.id === id);
    let uploadId =
      known?.status === "uploading" ? (known.upload?.id ?? null) : null;
    if (uploadId === null) {
      const { episode } = await api.startUpload(id, file.name, file.size);
      adoptEpisode(episode);
      uploadId = episode.upload?.id ?? null;
    }
    if (uploadId === null) {
      patch(id, { phase: "failed", error: "Сервер не начал загрузку" });
      return "failed";
    }
    let { received } = await api.uploadState(uploadId);
    let conflicts = 0;
    patch(id, { phase: "running", received });
    backoff = 0;
    while (received < file.size) {
      const part = file.slice(received, received + UPLOAD_PART_BYTES);
      const controller = new AbortController();
      try {
        const reply = await api.putPart(
          uploadId,
          received,
          part,
          controller.signal,
        );
        received = reply.received;
        conflicts = 0;
        patch(id, { received });
        if (reply.received >= reply.size) {
          adoptEpisode(reply.episode);
        }
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          // Прошлая часть ещё держится на сервере или смещение разошлось: перечитываем принятое
          // после паузы, иначе клиент засыпал бы сервер повторами, пока тот дочитывает тело.
          conflicts++;
          await sleep(Math.min(10_000, conflicts * 1000));
          received = (await api.uploadState(uploadId)).received;
          continue;
        }
        throw e;
      }
    }
    await finish(id);
    void refresh();
    return "done";
  } catch (e) {
    if (e instanceof OfflineError) {
      patch(id, { phase: "interrupted" });
      return "offline";
    }
    const text = e instanceof ApiError ? e.message : "Загрузка не удалась";
    patch(id, { phase: "failed", error: text });
    return "failed";
  }
}

function retryLater(): void {
  if (retryTimer !== null) {
    return;
  }
  backoff = Math.min(MAX_BACKOFF_MS, backoff === 0 ? 3000 : backoff * 2);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    resumeInterrupted();
  }, backoff);
}

async function finish(id: string): Promise<void> {
  files.delete(id);
  await remove("uploads", id).catch(() => undefined);
  uploads.set((s) => without(s, id));
}

function patch(id: string, change: Partial<UploadInfo>): void {
  uploads.set((s) => {
    const current = entryOf(s, id);
    const base: UploadInfo = current ?? {
      episodeId: id,
      fileName: "",
      size: 0,
      received: 0,
      startedAt: new Date().toISOString(),
      phase: "starting",
      error: null,
    };
    return { ...s, [id]: { ...base, ...change } };
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
