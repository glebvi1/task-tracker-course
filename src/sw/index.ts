// Побочный импорт первым: service worker работает в том же старом движке, что и страница
// (см. `src/compat.ts`).
import "#src/compat.ts";

import { CHUNK_BYTES } from "#src/domain/listen.ts";
import {
  AUDIO_CACHE,
  audioAddress,
  type AudioAddress,
  chunkAddress,
  chunkUrl,
  COVER_CACHE,
  isCoverPath,
} from "#src/listen/audio-cache.ts";

import { rangeOf } from "./range.ts";
import {
  type BackgroundFetchEvent,
  type FetchEvent,
  isBackgroundFetchEvent,
  isExtendable,
  isFetchEvent,
  isMessageEvent,
  isWorkerScope,
  type WorkerScope,
} from "./scope.ts";

// Service worker трекера. Три обязанности, и все — ради того, чтобы приложение открывалось и
// играло без сети:
//
// 1. Оболочка приложения лежит в кэше своей версии и отдаётся на любой переход. Новая версия
//    ставится в фоне, но включается только по команде страницы — страница знает, играет ли
//    что-то и не открыта ли шторка вывода.
// 2. Аудио всегда играет с устройства. Плеер просит адрес всего файла с Range, а ответ 206
//    собирается здесь из кусков кэша; недостающий кусок приходит из сети, сохраняется и
//    сразу отдаётся плееру — звук и докачка идут одним потоком, трафик не удваивается.
// 3. Обложки и шрифты кэшируются, чтобы библиотека без сети не была пустыми квадратами.
//
// Ответы API задач здесь не кэшируются вовсе: их офлайн в ТЗ нет, а устаревший снапшот задач
// опаснее честного экрана «Нет сети».

declare const __SHELL__: string[];
declare const __VERSION__: string;

const SHELL_CACHE = `shell-${__VERSION__}`;
const FONT_CACHE = "fonts-v1";

/** Попытки докачать кусок посреди воспроизведения: мигнувшая сеть не должна ставить паузу. */
const CHUNK_ATTEMPTS = 3;
const CHUNK_RETRY_MS = 700;

const scope: unknown = globalThis;
if (!isWorkerScope(scope)) {
  throw new Error("service worker запущен не в своей среде");
}
const worker: WorkerScope = scope;

/** Куски, которые прямо сейчас качаются: плеер и докачка страницы не должны тянуть один дважды. */
const inflight = new Map<string, Promise<ArrayBuffer>>();

worker.addEventListener("install", (event) => {
  if (!isExtendable(event)) {
    return;
  }
  event.waitUntil(install());
});

worker.addEventListener("activate", (event) => {
  if (!isExtendable(event)) {
    return;
  }
  event.waitUntil(activate());
});

worker.addEventListener("message", (event) => {
  if (!isMessageEvent(event)) {
    return;
  }
  if (event.data === "skip-waiting") {
    event.waitUntil(worker.skipWaiting());
  }
});

worker.addEventListener("fetch", (event) => {
  if (!isFetchEvent(event)) {
    return;
  }
  route(event);
});

for (const type of [
  "backgroundfetchsuccess",
  "backgroundfetchfail",
  "backgroundfetchabort",
]) {
  worker.addEventListener(type, (event) => {
    if (!isBackgroundFetchEvent(event)) {
      return;
    }
    event.waitUntil(backgroundFetched(event, type));
  });
}

worker.addEventListener("backgroundfetchclick", (event) => {
  if (!isExtendable(event)) {
    return;
  }
  event.waitUntil(worker.clients.openWindow("/listen"));
});

// ─── Жизненный цикл ────────────────────────────────────────────────────────────

async function install(): Promise<void> {
  const cache = await caches.open(SHELL_CACHE);
  // Старый HTML мог попасть в HTTP-кэш ещё до появления `no-cache` на сервере.
  // Новый worker должен кэшировать новую оболочку, даже если прежний ответ ещё свежий.
  const requests = __SHELL__.map(
    (file) =>
      new Request(new URL(file, worker.location.origin), { cache: "reload" }),
  );
  await cache.addAll(requests);
  // Самая первая установка включается сразу: заменять нечего, а без контроля над страницей
  // первый же выпуск играл бы мимо кэша.
  if (worker.registration.active === null) {
    await worker.skipWaiting();
  }
}

async function activate(): Promise<void> {
  // Другие открытые окна могут ещё работать со старым JS. Их ресурсы нужны до закрытия:
  // `clients.claim()` меняет worker сразу во всех окнах, а обновление подтверждается в одном.
  // Аудио и пользовательские данные принадлежат независимым кэшам и IndexedDB.
  await worker.clients.claim();
}

// ─── Маршрутизация запросов ────────────────────────────────────────────────────

function route(event: FetchEvent): void {
  const { request } = event;
  if (request.method !== "GET") {
    return;
  }
  const url = new URL(request.url);

  if (
    url.hostname === "fonts.googleapis.com" ||
    url.hostname === "fonts.gstatic.com"
  ) {
    event.respondWith(fonts(request));
    return;
  }
  if (url.origin !== worker.location.origin) {
    return;
  }

  const audio = audioAddress(url);
  if (audio !== null) {
    event.respondWith(ranged(request, audio));
    return;
  }
  const chunk = chunkAddress(url);
  if (chunk !== null) {
    event.respondWith(
      chunkBytes(chunk.id, chunk.rev, chunk.n).then(
        (bytes) =>
          new Response(bytes, {
            headers: { "content-type": "application/octet-stream" },
          }),
        () => new Response(null, { status: 504 }),
      ),
    );
    return;
  }
  if (isCoverPath(url.pathname)) {
    event.respondWith(cover(request));
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(page(request));
    return;
  }
  event.respondWith(asset(request));
}

async function page(request: Request): Promise<Response> {
  const cached = await caches.match("/index.html", { cacheName: SHELL_CACHE });
  // При новом запуске берём актуальный HTML независимо от срока фоновой проверки worker.
  // Во время работы SPA не делает навигационные запросы, поэтому ввод не прерывается.
  const fresh = await fetch(request, {
    cache: "reload",
    signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  if (fresh?.ok) {
    return fresh;
  }
  return cached ?? fresh ?? new Response(null, { status: 504 });
}

async function asset(request: Request): Promise<Response> {
  // Хеш в имени ресурса однозначно задаёт содержимое. Старая вкладка после смены worker
  // всё ещё имеет право запросить ресурс предыдущей сборки.
  const cached = await caches.match(request);
  return cached ?? fetch(request);
}

async function fonts(request: Request): Promise<Response> {
  const cache = await caches.open(FONT_CACHE);
  const cached = await cache.match(request);
  const fresh = fetch(request)
    .then(async (response) => {
      if (response.ok || response.type === "opaque") {
        await cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => null);
  if (cached !== undefined) {
    return cached;
  }
  return (await fresh) ?? new Response(null, { status: 504 });
}

async function cover(request: Request): Promise<Response> {
  const cache = await caches.open(COVER_CACHE);
  const cached = await cache.match(request);
  if (cached !== undefined) {
    return cached;
  }
  try {
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(request, response.clone()).catch(() => undefined);
    }
    return response;
  } catch {
    return new Response(null, { status: 504 });
  }
}

// ─── Аудио ─────────────────────────────────────────────────────────────────────

/**
 * Ответ 206 на Range-запрос плеера. Тело — ленивый поток: следующий кусок достаётся, только
 * когда плеер дочитал предыдущий, поэтому перемотка (плеер отменяет поток) не качает лишнего.
 * Нет первого куска — ошибка сразу; кусок не пришёл посреди — поток обрывается, и страница
 * ставит паузу с сообщением «Дальше не скачано».
 */
async function ranged(
  request: Request,
  address: AudioAddress,
): Promise<Response> {
  const { bytes } = address;
  const span = rangeOf(request.headers.get("range"), bytes);
  if (span === null) {
    return new Response(null, {
      status: 416,
      headers: { "content-range": `bytes */${String(bytes)}` },
    });
  }
  const { start, end } = span;
  const first = Math.floor(start / CHUNK_BYTES);
  const last = Math.floor(end / CHUNK_BYTES);

  let head: ArrayBuffer;
  try {
    head = await chunkBytes(address.id, address.rev, first);
  } catch {
    return new Response(null, { status: 504 });
  }

  let n = first;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (n > last) {
        controller.close();
        return;
      }
      try {
        const buffer =
          n === first ? head : await chunkBytes(address.id, address.rev, n);
        const offset = n * CHUNK_BYTES;
        const from = Math.max(0, start - offset);
        const to = Math.min(buffer.byteLength, end - offset + 1);
        controller.enqueue(new Uint8Array(buffer, from, to - from));
        n++;
      } catch (e) {
        controller.error(e);
      }
    },
  });

  return new Response(body, {
    status: 206,
    headers: {
      "accept-ranges": "bytes",
      "content-type": "audio/webm",
      "content-length": String(end - start + 1),
      "content-range": `bytes ${String(start)}-${String(end)}/${String(bytes)}`,
    },
  });
}

/** Кусок с устройства, а если его нет — из сети с сохранением на устройство. */
async function chunkBytes(
  id: string,
  rev: string,
  n: number,
): Promise<ArrayBuffer> {
  const key = chunkUrl(id, rev, n);
  const cache = await caches.open(AUDIO_CACHE);
  const cached = await cache.match(key);
  if (cached !== undefined) {
    return cached.arrayBuffer();
  }
  const running = inflight.get(key);
  if (running !== undefined) {
    return running;
  }
  const loading = download(cache, key, { id, rev, n }).finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, loading);
  return loading;
}

async function download(
  cache: Cache,
  key: string,
  address: { id: string; rev: string; n: number },
): Promise<ArrayBuffer> {
  let failure: unknown = null;
  for (let attempt = 1; attempt <= CHUNK_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(key, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!response.ok) {
        // 401/404 повтором не лечатся: вход истёк или версия файла сменилась.
        throw new Error(`кусок ${key}: HTTP ${String(response.status)}`);
      }
      const buffer = await response.arrayBuffer();
      await store(cache, key, buffer);
      return buffer;
    } catch (e) {
      failure = e;
      if (e instanceof Error && e.message.includes("HTTP")) {
        break;
      }
      if (attempt < CHUNK_ATTEMPTS) {
        await pause(CHUNK_RETRY_MS);
      }
    }
  }
  throw failure instanceof Error ? failure : new Error("кусок не скачан");

  async function store(
    target: Cache,
    url: string,
    buffer: ArrayBuffer,
  ): Promise<void> {
    try {
      await target.put(
        url,
        new Response(buffer.slice(0), {
          headers: { "content-type": "application/octet-stream" },
        }),
      );
      await tell({ type: "chunk", ...address });
    } catch (e) {
      // Место кончилось: играть этот кусок можно и без сохранения, а страница покажет
      // «На устройстве не хватает места».
      if (e instanceof DOMException && e.name === "QuotaExceededError") {
        await tell({ type: "quota" });
        return;
      }
      throw e;
    }
  }
}

async function backgroundFetched(
  event: BackgroundFetchEvent,
  type: string,
): Promise<void> {
  const cache = await caches.open(AUDIO_CACHE);
  const records = await event.registration.matchAll();
  const saved = records.map(async (record) => {
    const response = await record.responseReady.catch(() => null);
    if (response?.ok === true) {
      await cache.put(record.request.url, response).catch(() => undefined);
    }
  });
  await Promise.all(saved);
  if (type === "backgroundfetchsuccess" && event.updateUI !== undefined) {
    await event.updateUI({ title: "Выпуск скачан" }).catch(() => undefined);
  }
  await tell({ type: "background-fetch", id: event.registration.id });
}

async function tell(message: Record<string, unknown>): Promise<void> {
  const clients = await worker.clients.matchAll({
    includeUncontrolled: true,
    type: "window",
  });
  for (const client of clients) {
    client.postMessage({ source: "tracker-sw", ...message });
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
