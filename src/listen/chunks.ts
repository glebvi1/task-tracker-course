import type { Episode } from "#src/domain/listen.ts";

import { dropChunks, revKey, savedChunks } from "./audio-cache.ts";
import { hub } from "./hub.ts";
import { serviceWorkers } from "./platform.ts";
import { chunkLength } from "./rules.ts";

// Какие куски аудио лежат на устройстве. Сам кэш — у service worker'а и Cache API; здесь его
// оглавление в памяти страницы, чтобы полоса «уже на устройстве» и значки в библиотеке не
// перечитывали кэш на каждый кадр. Оглавление пополняется сообщениями worker'а о каждом
// сохранённом куске.

export interface ChunkIndex {
  ready: boolean;
  saved: ReadonlyMap<string, ReadonlySet<number>>;
  /** Последняя запись в кэш упёрлась в квоту устройства. */
  noSpace: boolean;
}

const EMPTY: ReadonlySet<number> = new Set();

export const chunks = hub<ChunkIndex>({
  ready: false,
  saved: new Map(),
  noSpace: false,
});

let started = false;

export async function startChunks(): Promise<void> {
  if (started) {
    return;
  }
  started = true;
  if (!("caches" in globalThis)) {
    chunks.set((s) => ({ ...s, ready: true }));
    return;
  }
  serviceWorkers()?.addEventListener("message", (event: MessageEvent) => {
    onWorker(event.data);
  });
  await rescan();
}

export async function rescan(): Promise<void> {
  const saved = await savedChunks().catch(() => new Map<string, Set<number>>());
  chunks.set((s) => ({ ...s, ready: true, saved }));
}

export function savedFor(
  index: ChunkIndex,
  id: string,
  rev: string,
): ReadonlySet<number> {
  return index.saved.get(revKey(id, rev)) ?? EMPTY;
}

/** Кусок сохранён — страницей (когда worker ещё не управляет ею) или worker'ом. */
export function noteChunk(id: string, rev: string, n: number): void {
  chunks.set((s) => {
    const key = revKey(id, rev);
    const current = s.saved.get(key);
    if (current?.has(n) === true) {
      return s;
    }
    const next = new Map(s.saved);
    next.set(key, new Set([...(current ?? []), n]));
    return { ...s, saved: next, noSpace: false };
  });
}

export function noteNoSpace(): void {
  chunks.set((s) => ({ ...s, noSpace: true }));
}

/** Человек освободил место и просит повторить — квота проверится заново первой же записью. */
export function clearNoSpace(): void {
  chunks.set((s) => (s.noSpace ? { ...s, noSpace: false } : s));
}

export async function forget(
  id: string,
  keepRev: string | null,
): Promise<void> {
  await dropChunks(id, keepRev).catch(() => undefined);
  chunks.set((s) => {
    const next = new Map(
      [...s.saved].filter(([key]) => {
        const [owner, rev] = splitKey(key);
        return owner !== id || rev === keepRev;
      }),
    );
    return { ...s, saved: next };
  });
}

/** Сколько занимает аудио на устройстве — скачанное и временные копии, в том числе частичные. */
export function deviceBytes(
  index: ChunkIndex,
  episodes: readonly Episode[],
): number {
  let total = 0;
  for (const [key, set] of index.saved) {
    const [id, rev] = splitKey(key);
    const episode = episodes.find((e) => e.id === id);
    const bytes =
      episode?.audio?.rev === rev
        ? episode.audio.bytes
        : Number.POSITIVE_INFINITY;
    for (const n of set) {
      total += Number.isFinite(bytes) ? chunkLength(n, bytes) : 512 * 1024;
    }
  }
  return total;
}

/** Выпуски, у которых на устройстве есть хоть что-то, — для уборки временных копий. */
export function episodesOnDevice(index: ChunkIndex): Set<string> {
  return new Set([...index.saved.keys()].map((key) => splitKey(key)[0]));
}

function splitKey(key: string): [string, string] {
  const at = key.lastIndexOf("@");
  return [key.slice(0, at), key.slice(at + 1)];
}

function onWorker(data: unknown): void {
  if (typeof data !== "object" || data === null || !("source" in data)) {
    return;
  }
  if (data.source !== "tracker-sw" || !("type" in data)) {
    return;
  }
  if (
    data.type === "chunk" &&
    "id" in data &&
    "rev" in data &&
    "n" in data &&
    typeof data.id === "string" &&
    typeof data.rev === "string" &&
    typeof data.n === "number"
  ) {
    noteChunk(data.id, data.rev, data.n);
    return;
  }
  if (data.type === "quota") {
    noteNoSpace();
    return;
  }
  if (data.type === "background-fetch") {
    void rescan();
  }
}
