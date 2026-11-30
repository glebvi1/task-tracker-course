import { CHUNK_BYTES } from "#src/domain/listen.ts";

// Адреса аудио и кэш кусков — общие для страницы и service worker'а, поэтому модуль не знает
// ни про React, ни про `window`.
//
// `<audio>` всегда смотрит на адрес всего файла, а в адрес зашиты версия и размер: service
// worker собирает ответ на Range-запрос из кусков, и спрашивать у сервера размер ради каждого
// запроса плеера без сети было бы некому.

export const AUDIO_CACHE = "listen-audio-v1";
export const COVER_CACHE = "listen-covers-v1";

export function audioUrl(id: string, rev: string, bytes: number): string {
  return `/api/listen/${encodeURIComponent(id)}/audio?r=${encodeURIComponent(rev)}&b=${String(bytes)}`;
}

export function chunkUrl(id: string, rev: string, n: number): string {
  return `/api/listen/${encodeURIComponent(id)}/audio/${String(n)}?r=${encodeURIComponent(rev)}`;
}

export function coverUrl(id: string, rev: string): string {
  return `/api/listen/${encodeURIComponent(id)}/cover?r=${encodeURIComponent(rev)}`;
}

export interface AudioAddress {
  id: string;
  rev: string;
  bytes: number;
}

export interface ChunkAddress {
  id: string;
  rev: string;
  n: number;
}

export function audioAddress(url: URL): AudioAddress | null {
  const match = /^\/api\/listen\/([^/]+)\/audio$/.exec(url.pathname);
  const rev = url.searchParams.get("r");
  const bytes = Number(url.searchParams.get("b"));
  if (
    match === null ||
    rev === null ||
    !Number.isSafeInteger(bytes) ||
    bytes <= 0
  ) {
    return null;
  }
  const [, id] = match;
  return { id: decodeURIComponent(id), rev, bytes };
}

export function chunkAddress(url: URL): ChunkAddress | null {
  const match = /^\/api\/listen\/([^/]+)\/audio\/(\d+)$/.exec(url.pathname);
  const rev = url.searchParams.get("r");
  if (match === null || rev === null) {
    return null;
  }
  const [, id, n] = match;
  return { id: decodeURIComponent(id), rev, n: Number(n) };
}

export function isCoverPath(pathname: string): boolean {
  return /^\/api\/listen\/[^/]+\/cover$/.test(pathname);
}

/** Какие куски каких выпусков лежат на устройстве. Версия — часть ключа: чужая версия не считается. */
export async function savedChunks(): Promise<Map<string, Set<number>>> {
  const cache = await caches.open(AUDIO_CACHE);
  const keys = await cache.keys();
  const found = new Map<string, Set<number>>();
  for (const request of keys) {
    const address = chunkAddress(new URL(request.url));
    if (address === null) {
      continue;
    }
    const key = revKey(address.id, address.rev);
    const set = found.get(key) ?? new Set<number>();
    set.add(address.n);
    found.set(key, set);
  }
  return found;
}

export function revKey(id: string, rev: string): string {
  return `${id}@${rev}`;
}

/** Убрать с устройства куски выпуска — всех версий, кроме `keepRev`. */
export async function dropChunks(
  id: string,
  keepRev: string | null,
): Promise<void> {
  const cache = await caches.open(AUDIO_CACHE);
  const keys = await cache.keys();
  const doomed = keys.filter((request) => {
    const address = chunkAddress(new URL(request.url));
    return address?.id === id && address.rev !== keepRev;
  });
  await Promise.all(doomed.map((request) => cache.delete(request)));
}

export function byteSpan(
  n: number,
  bytes: number,
): { from: number; to: number } {
  const from = n * CHUNK_BYTES;
  return { from, to: Math.min(bytes, from + CHUNK_BYTES) };
}
