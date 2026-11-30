import { ApiError } from "#src/api/client.ts";
import { OfflineError } from "#src/api/listen.ts";
import type { Episode } from "#src/domain/listen.ts";

import { AUDIO_CACHE, chunkUrl } from "./audio-cache.ts";
import {
  chunks,
  episodesOnDevice,
  forget,
  noteChunk,
  noteNoSpace,
  rescan,
  savedFor,
} from "./chunks.ts";
import { entryOf, hub, without } from "./hub.ts";
import { serviceWorkers, storage } from "./platform.ts";
import { player } from "./player.ts";
import {
  chunkLength,
  continued,
  fetchOrder,
  freshest,
  keptOnDevice,
} from "./rules.ts";
import { forgetDevice, setDevice, sync } from "./sync.ts";

// Докачка кусков аудио на устройство. Три очереди по старшинству: играющий выпуск, скачивание
// по кнопке, выпуск из «Продолжить» (он докачивается сам, пока приложение открыто и есть сеть,
// — чтобы в метро он играл, даже если слушали его на компьютере).
//
// Куски запрашиваются по одному и по порядку «от места до конца, потом с начала». Запрос идёт
// через service worker, который и сохраняет кусок, и не даёт плееру с докачкой тянуть один
// кусок дважды. Пропала связь — пауза с нарастающим ожиданием и повтор с первого недостающего
// куска: события `online` на телефоне ненадёжны, поэтому на них не полагаемся.
//
// Скачивание по кнопке дополнительно отдаётся Background Fetch — так оно переживает
// сворачивание и блокировку экрана; где API нет, качает эта же очередь из открытой страницы.

export interface DownloadState {
  /** Очередь стоит, потому что нет связи. */
  waitingNetwork: boolean;
  /** Прогресс скачиваний, отданных Background Fetch: доли от 0 до 1. */
  background: Readonly<Record<string, number>>;
}

export const downloads = hub<DownloadState>({
  waitingNetwork: false,
  background: {},
});

const MAX_BACKOFF_MS = 30_000;
const EVICT_EVERY_MS = 30_000;
const BACKGROUND_PREFIX = "listen:";
const SKIP_CONTINUE_KEY = "tracker.listen.skipContinue";

let started = false;
let pumping = false;
let retryAt = 0;
let backoff = 0;
let wakeTimer: ReturnType<typeof setTimeout> | null = null;
let lastEvict = 0;
/** Выпуски, у которых кусок отдал 401/404: до следующего снимка библиотеки их не трогаем. */
const blocked = new Set<string>();
/** Выпуск «Продолжить», докачка которого уже начата в этом запуске. */
let continuing: string | null = null;
const backgroundActive = new Set<string>();

export function downloading(): boolean {
  return pumping || backgroundActive.size > 0;
}

export function startDownloader(): void {
  if (started) {
    return;
  }
  started = true;
  void storage()
    ?.persist()
    .catch(() => false);
  let lastLibrary = sync.get().library;
  sync.subscribe(() => {
    const { library } = sync.get();
    if (library !== lastLibrary) {
      lastLibrary = library;
      blocked.clear();
      evictSoon();
    }
    schedule();
  });
  chunks.subscribe(schedule);
  player.subscribe(schedule);
  window.addEventListener("online", () => {
    backoff = 0;
    retryAt = 0;
    schedule();
  });
  void watchBackground();
  schedule();
}

export async function startDownload(episode: Episode): Promise<void> {
  await setDevice(episode.id, { download: true });
  void storage()
    ?.persist()
    .catch(() => false);
  await handToBackground(episode);
  schedule();
}

export async function cancelDownload(id: string): Promise<void> {
  await setDevice(id, { download: false });
  await abortBackground(id);
  evictSoon(true);
}

/** «Убрать с устройства»: скачанное и временная копия уходят сразу. */
export async function removeFromDevice(id: string): Promise<void> {
  await setDevice(id, { download: false });
  await abortBackground(id);
  await forget(id, null);
}

/** «Убрать с устройства всё скачанное». Выводы, черновики и записи голоса не трогаются. */
export async function removeAllFromDevice(): Promise<void> {
  const { device } = sync.get();
  const playing = player.get().episodeId;
  // Иначе выпуск «Продолжить» тут же начал бы качаться заново, и очистка выглядела бы
  // несработавшей. Сам он снова начнёт докачиваться, когда его послушают на этом устройстве.
  const next = continueEpisode();
  if (next !== null) {
    window.localStorage.setItem(
      SKIP_CONTINUE_KEY,
      `${next.id} ${String(Date.now())}`,
    );
  }
  continuing = null;
  for (const [id, entry] of Object.entries(device)) {
    if (entry.download) {
      await setDevice(id, { download: false });
      await abortBackground(id);
    }
  }
  for (const id of episodesOnDevice(chunks.get())) {
    if (id !== playing) {
      await forget(id, null);
    }
  }
}

// ─── Очередь ───────────────────────────────────────────────────────────────────

function schedule(): void {
  if (pumping) {
    return;
  }
  void pump();
}

async function pump(): Promise<void> {
  pumping = true;
  try {
    for (;;) {
      const wait = retryAt - Date.now();
      if (wait > 0) {
        wake(wait);
        return;
      }
      const task = nextTask();
      if (task === null) {
        downloads.set((s) =>
          s.waitingNetwork ? { ...s, waitingNetwork: false } : s,
        );
        return;
      }
      try {
        await fetchChunk(task.episode, task.n);
        backoff = 0;
        downloads.set((s) =>
          s.waitingNetwork ? { ...s, waitingNetwork: false } : s,
        );
      } catch (e) {
        if (e instanceof ApiError) {
          blocked.add(task.episode.id);
          continue;
        }
        if (e instanceof DOMException && e.name === "QuotaExceededError") {
          noteNoSpace();
          return;
        }
        backoff = Math.min(MAX_BACKOFF_MS, backoff === 0 ? 2000 : backoff * 2);
        retryAt = Date.now() + backoff;
        downloads.set((s) => ({ ...s, waitingNetwork: true }));
      }
    }
  } finally {
    pumping = false;
    evictSoon();
  }
}

function wake(ms: number): void {
  if (wakeTimer !== null) {
    return;
  }
  wakeTimer = setTimeout(() => {
    wakeTimer = null;
    schedule();
  }, ms);
}

function nextTask(): { episode: Episode; n: number } | null {
  const state = sync.get();
  const { library } = state;
  if (library === null || state.unauthorized || chunks.get().noSpace) {
    return null;
  }
  const index = chunks.get();
  const playing = player.get();
  const byId = new Map(library.episodes.map((e) => [e.id, e]));

  const jobs: { episode: Episode; fromSec: number }[] = [];
  if (playing.episodeId !== null && !playing.waiting) {
    const episode = byId.get(playing.episodeId);
    if (episode !== undefined) {
      jobs.push({ episode, fromSec: playing.positionSec });
    }
  }
  for (const [id, device] of Object.entries(state.device)) {
    const episode = byId.get(id);
    if (device.download && episode !== undefined && !backgroundActive.has(id)) {
      jobs.push({ episode, fromSec: positionFor(episode) });
    }
  }
  const next = autoContinueEpisode();
  if (next !== null) {
    // Докачка «Продолжить» начинается только в открытом приложении, но однажды начатая
    // продолжается и после сворачивания.
    if (continuing === next.id || document.visibilityState === "visible") {
      continuing = next.id;
      jobs.push({ episode: next, fromSec: positionFor(next) });
    }
  }

  for (const { episode, fromSec } of jobs) {
    const { audio, durationSec } = episode;
    if (audio === null || episode.removed || blocked.has(episode.id)) {
      continue;
    }
    const have = savedFor(index, episode.id, audio.rev);
    const from =
      durationSec !== null && durationSec > 0
        ? Math.floor((fromSec / durationSec) * audio.chunks)
        : 0;
    const [n = -1] = fetchOrder(audio.chunks, from, have);
    if (n >= 0) {
      return { episode, n };
    }
  }
  return null;
}

async function fetchChunk(episode: Episode, n: number): Promise<void> {
  if (episode.audio === null) {
    return;
  }
  const { rev } = episode.audio;
  const url = chunkUrl(episode.id, rev, n);
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store" });
  } catch {
    throw new OfflineError();
  }
  if (res.status === 504) {
    throw new OfflineError();
  }
  if (!res.ok) {
    throw new ApiError(res.status, "кусок аудио не отдан");
  }
  const bytes = await res.arrayBuffer();
  // Пока service worker не управляет страницей (самый первый запуск), кусок сохраняет она сама.
  if (serviceWorkers()?.controller == null) {
    const cache = await caches.open(AUDIO_CACHE);
    await cache.put(url, new Response(bytes));
  }
  noteChunk(episode.id, rev, n);
}

function positionFor(episode: Episode): number {
  const mark = freshest(episode, sync.get().positions[episode.id] ?? null);
  return mark === null || mark.listened ? 0 : mark.positionSec;
}

function continueEpisode(): Episode | null {
  const { library, positions } = sync.get();
  if (library === null) {
    return null;
  }
  const items = library.episodes.map((episode) => {
    const mark = freshest(episode, positions[episode.id] ?? null);
    return {
      id: episode.id,
      title: episode.title,
      author: episode.author,
      createdAt: episode.createdAt,
      positionSec: mark?.positionSec ?? 0,
      listened: mark?.listened ?? false,
      positionAt: mark?.at ?? null,
      saved: false,
      downloaded: false,
      playable:
        episode.status === "ready" &&
        episode.audio !== null &&
        !episode.removed,
      episode,
    };
  });
  return continued(items)?.episode ?? null;
}

/** «Продолжить», который не качается сам: после «Убрать всё» и до нового прослушивания здесь. */
function autoContinueEpisode(): Episode | null {
  const next = continueEpisode();
  if (next === null) {
    return null;
  }
  const parts = (window.localStorage.getItem(SKIP_CONTINUE_KEY) ?? "").split(
    " ",
  );
  const skippedAt = Number(parts.at(1) ?? "0");
  const listenedAt = entryOf(sync.get().device, next.id)?.lastListenedAt ?? 0;
  return parts.at(0) === next.id && listenedAt <= skippedAt ? null : next;
}

// ─── Уборка ────────────────────────────────────────────────────────────────────

function evictSoon(force = false): void {
  if (!force && Date.now() - lastEvict < EVICT_EVERY_MS) {
    return;
  }
  lastEvict = Date.now();
  void evict();
}

/**
 * Временные копии живут у трёх последних прослушиваемых выпусков и у «Продолжить»; скачанное —
 * пока его не уберут. Выпуск, удалённый на другом устройстве, уходит с устройства, как только
 * перестанет играть.
 */
async function evict(): Promise<void> {
  const { library, device } = sync.get();
  const index = chunks.get();
  if (library === null || !index.ready) {
    return;
  }
  const playing = player.get().episodeId;
  const kept = keptOnDevice({
    downloaded: Object.entries(device)
      .filter(([, d]) => d.download)
      .map(([id]) => id),
    recent: Object.entries(device).flatMap(([id, d]) =>
      d.lastListenedAt === null
        ? []
        : [{ id, lastListenedAt: d.lastListenedAt }],
    ),
    playing,
    continued: autoContinueEpisode()?.id ?? null,
  });
  const byId = new Map(library.episodes.map((e) => [e.id, e]));
  for (const id of episodesOnDevice(index)) {
    if (id === playing) {
      continue;
    }
    const episode = byId.get(id);
    if (episode === undefined || episode.removed || episode.audio === null) {
      await forget(id, null);
      if (episode === undefined) {
        await forgetDevice(id);
      }
      continue;
    }
    if (!kept.has(id)) {
      await forget(id, null);
      continue;
    }
    await forget(id, episode.audio.rev);
  }
}

// ─── Background Fetch ──────────────────────────────────────────────────────────

interface BackgroundRegistration extends EventTarget {
  id: string;
  downloaded: number;
  downloadTotal: number;
  result: string;
  abort: () => Promise<boolean>;
}

interface BackgroundManager {
  fetch: (
    id: string,
    requests: string[],
    options: {
      title: string;
      icons: { src: string; sizes: string; type: string }[];
      downloadTotal: number;
    },
  ) => Promise<BackgroundRegistration>;
  get: (id: string) => Promise<BackgroundRegistration | undefined>;
  getIds: () => Promise<string[]>;
}

async function manager(): Promise<BackgroundManager | null> {
  const registration = await serviceWorkers()
    ?.getRegistration()
    .catch(() => undefined);
  if (registration === undefined || !("backgroundFetch" in registration)) {
    return null;
  }
  const candidate: unknown = registration.backgroundFetch;
  return isManager(candidate) ? candidate : null;
}

function isManager(x: unknown): x is BackgroundManager {
  return (
    typeof x === "object" &&
    x !== null &&
    "fetch" in x &&
    typeof x.fetch === "function" &&
    "getIds" in x &&
    typeof x.getIds === "function"
  );
}

async function handToBackground(episode: Episode): Promise<void> {
  const { audio } = episode;
  if (audio === null || !navigator.onLine) {
    return;
  }
  const bg = await manager();
  if (bg === null) {
    return;
  }
  const have = savedFor(chunks.get(), episode.id, audio.rev);
  const missing = fetchOrder(audio.chunks, 0, have);
  if (missing.length === 0) {
    return;
  }
  const total = missing.reduce(
    (sum, n) => sum + chunkLength(n, audio.bytes),
    0,
  );
  const estimate = await storage()
    ?.estimate()
    .catch(() => null);
  if (estimate?.quota !== undefined && estimate.usage !== undefined) {
    if (estimate.quota - estimate.usage < total) {
      noteNoSpace();
      return;
    }
  }
  try {
    const registration = await bg.fetch(
      `${BACKGROUND_PREFIX}${episode.id}:${audio.rev}`,
      missing.map((n) => chunkUrl(episode.id, audio.rev, n)),
      {
        title: episode.title,
        icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }],
        downloadTotal: total,
      },
    );
    follow(episode.id, registration);
  } catch (e) {
    console.error("Background Fetch не принят, качаем из страницы:", e);
  }
}

async function watchBackground(): Promise<void> {
  const bg = await manager();
  if (bg === null) {
    return;
  }
  const ids = await bg.getIds().catch(() => [] as string[]);
  for (const id of ids) {
    if (!id.startsWith(BACKGROUND_PREFIX)) {
      continue;
    }
    const registration = await bg.get(id).catch(() => undefined);
    const episodeId = id.slice(BACKGROUND_PREFIX.length).split(":")[0];
    if (registration !== undefined && episodeId !== "") {
      follow(episodeId, registration);
    }
  }
}

function follow(episodeId: string, registration: BackgroundRegistration): void {
  backgroundActive.add(episodeId);
  const update = (): void => {
    if (registration.result !== "") {
      backgroundActive.delete(episodeId);
      downloads.set((s) => {
        const background = without(s.background, episodeId);
        return { ...s, background };
      });
      void rescan().then(schedule);
      return;
    }
    const share =
      registration.downloadTotal > 0
        ? registration.downloaded / registration.downloadTotal
        : 0;
    downloads.set((s) => ({
      ...s,
      background: { ...s.background, [episodeId]: share },
    }));
  };
  registration.addEventListener("progress", update);
  update();
}

async function abortBackground(episodeId: string): Promise<void> {
  const bg = await manager();
  if (bg === null) {
    return;
  }
  const ids = await bg.getIds().catch(() => [] as string[]);
  for (const id of ids) {
    if (id.startsWith(`${BACKGROUND_PREFIX}${episodeId}:`)) {
      const registration = await bg.get(id).catch(() => undefined);
      await registration?.abort().catch(() => false);
    }
  }
  backgroundActive.delete(episodeId);
}
