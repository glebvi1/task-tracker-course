import { ApiError } from "#src/api/client.ts";
import * as api from "#src/api/listen.ts";
import { OfflineError } from "#src/api/listen.ts";
import {
  type Episode,
  LINK_MESSAGES,
  type Library,
  linkVerdict,
  type Pulse,
  type Takeaway,
} from "#src/domain/listen.ts";

import { entryOf, hub, newId } from "./hub.ts";
import {
  cachedLibrary,
  type DeviceEpisode,
  entries,
  LIBRARY_KEY,
  type PendingLink,
  read,
  remove,
  type TakeawayOp,
  wipe,
  write,
} from "./idb.ts";
import type { PositionMark } from "./rules.ts";

// Синхронизация раздела «Слушать». Модель — «устройство впереди, сервер догоняет»: любое
// действие, которое не требует сервера по смыслу (позиция, вывод, скорость, ссылка), сразу
// ложится в IndexedDB и в состояние экрана, а на сервер уходит отдельным проходом, когда
// связь есть. Экран показывает последний известный снимок библиотеки, поверх которого
// наложено всё неотправленное.
//
// Порядок отправки не случаен: сначала ссылки (выпуск должен появиться на сервере раньше
// позиции и выводов к нему), потом скорость, позиции и выводы. Конфликты между устройствами
// решает сервер по меткам времени — клиенту достаточно отправить своё и принять ответ.

export interface SyncState {
  /** IndexedDB прочитана — до этого экран не знает даже последнего снимка. */
  ready: boolean;
  library: Library | null;
  /** Последний запрос к серверу прошёл. До первого запроса — по `navigator.onLine`. */
  online: boolean;
  /** Сервер ответил 401: раздел работает на локальных данных и просит войти. */
  unauthorized: boolean;
  links: Readonly<Record<string, PendingLink>>;
  positions: Readonly<Record<string, PositionMark>>;
  takeawayOps: Readonly<Record<string, TakeawayOp>>;
  device: Readonly<Record<string, DeviceEpisode>>;
  speed: { speed: number; at: string } | null;
  /** Ссылка без сети оказалась дублем: локальный id → id уже существующего выпуска. */
  remaps: Readonly<Record<string, string>>;
}

export const sync = hub<SyncState>({
  ready: false,
  library: null,
  online: typeof navigator === "undefined" ? true : navigator.onLine,
  unauthorized: false,
  links: {},
  positions: {},
  takeawayOps: {},
  device: {},
  speed: null,
  remaps: {},
});

const SPEED_KEY = "speed";
const REMAPS_KEY = "remaps";

/** Пока что-то обрабатывается на сервере, статус нужен живым; в покое хватает редкого опроса. */
const BUSY_REFRESH_MS = 4000;
const IDLE_REFRESH_MS = 60_000;
const POSITION_FLUSH_MS = 15_000;
const MAX_BACKOFF_MS = 30_000;

let started = false;
let refreshing: Promise<void> | null = null;
let flushing: Promise<void> | null = null;
let lastRefresh = 0;
let backoff = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
/** Растёт с каждым принятым сервером изменением: снимок, запрошенный раньше, уже устарел. */
let generation = 0;

export async function openLibrary(): Promise<void> {
  if (started) {
    return;
  }
  started = true;
  await load();
  void refresh();
  window.addEventListener("online", () => {
    backoff = 0;
    void refresh();
  });
  // Пропажу сети браузер сообщает сразу — чип «Без сети» и приглушённые строки не должны ждать,
  // пока упадёт очередной запрос.
  window.addEventListener("offline", () => {
    sync.set((s) => (s.online ? { ...s, online: false } : s));
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      void refresh();
    }
  });
  setInterval(tick, 1000);
}

function tick(): void {
  // После 401 сервер спрашивать незачем: синхронизацию возобновит вход паролем.
  if (document.visibilityState !== "visible" || sync.get().unauthorized) {
    return;
  }
  const { library, online } = sync.get();
  const busy =
    library?.episodes.some(
      (e) => e.status === "queued" || e.status === "processing",
    ) === true;
  const due = online
    ? busy
      ? BUSY_REFRESH_MS
      : IDLE_REFRESH_MS
    : Math.max(5000, backoff);
  if (Date.now() - lastRefresh >= due) {
    void refresh();
  }
}

async function load(): Promise<void> {
  const [library, links, positions, ops, device, speed, remaps] =
    await Promise.all([
      cachedLibrary(),
      entries("links"),
      entries("positions"),
      entries("takeaways"),
      entries("device"),
      read("kv", SPEED_KEY),
      read("kv", REMAPS_KEY),
    ]).catch((e: unknown) => {
      console.error("память устройства не прочиталась:", e);
      return [undefined, [], [], [], [], undefined, undefined] as const;
    });
  sync.set((s) => ({
    ...s,
    ready: true,
    library: library ?? null,
    links: Object.fromEntries(links),
    positions: Object.fromEntries(
      positions.map(([id, p]) => [
        id,
        { positionSec: p.positionSec, listened: p.listened, at: p.at },
      ]),
    ),
    takeawayOps: Object.fromEntries(ops),
    device: Object.fromEntries(device),
    speed: isSpeed(speed) ? speed : null,
    remaps: isRemaps(remaps) ? remaps : {},
  }));
}

// ─── Сервер ────────────────────────────────────────────────────────────────────

/** Перечитать библиотеку и отправить накопленное. Параллельные вызовы сливаются в один. */
export function refresh(): Promise<void> {
  refreshing ??= (async () => {
    lastRefresh = Date.now();
    try {
      await flush();
      const asked = generation;
      const library = await api.library();
      markOnline();
      if (asked !== generation) {
        // Пока снимок ехал, отправка успела поменять сервер: снимок откатил бы только что
        // принятую позицию или вывод. Спрашиваем ещё раз.
        setTimeout(() => {
          void refresh();
        }, 1000);
        return;
      }
      adopt(library);
    } catch (e) {
      failed(e);
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export function adopt(library: Library): void {
  sync.set((s) => ({ ...s, library }));
  void write("kv", LIBRARY_KEY, library).catch(() => undefined);
  followDuplicates(library);
}

/**
 * Дубль узнался не сразу при добавлении, а только когда сервер разобрал ссылку: неотправленные
 * выводы, черновик и записи к нему уезжают к оригиналу. Уже отправленные выводы сервер переносит сам.
 */
function followDuplicates(library: Library): void {
  for (const e of library.episodes) {
    if (e.duplicateOf !== null && !(e.id in sync.get().remaps)) {
      void remap(e.id, e.duplicateOf).catch((error: unknown) => {
        console.error("дубль не перенесён:", error);
      });
    }
  }
}

/** Точечная правка выпуска из ответа сервера — без перечитывания всей библиотеки. */
export function adoptEpisode(episode: Episode): void {
  generation++;
  const { library } = sync.get();
  if (library === null) {
    return;
  }
  const known = library.episodes.some((e) => e.id === episode.id);
  adopt({
    ...library,
    episodes: known
      ? library.episodes.map((e) => (e.id === episode.id ? episode : e))
      : [episode, ...library.episodes],
  });
}

/** Позиции с других устройств из лёгкого опроса во время воспроизведения. */
export function adoptPulse(pulse: Pulse): void {
  const { library } = sync.get();
  markOnline();
  if (library === null) {
    return;
  }
  if (pulse.positions.length === 0) {
    adopt({ ...library, playback: pulse.playback });
    return;
  }
  const byId = new Map(pulse.positions.map((p) => [p.episodeId, p]));
  adopt({
    ...library,
    playback: pulse.playback,
    episodes: library.episodes.map((e) => {
      const p = byId.get(e.id);
      return p === undefined ||
        (e.positionAt !== null && e.positionAt >= p.positionAt)
        ? e
        : {
            ...e,
            positionSec: p.positionSec,
            listened: p.listened,
            positionAt: p.positionAt,
          };
    }),
  });
}

export function failed(e: unknown): void {
  if (e instanceof ApiError && e.status === 401) {
    sync.set((s) => ({ ...s, unauthorized: true, online: true }));
    return;
  }
  if (e instanceof OfflineError) {
    backoff = Math.min(MAX_BACKOFF_MS, backoff === 0 ? 5000 : backoff * 2);
    sync.set((s) => (s.online ? { ...s, online: false } : s));
    return;
  }
  console.error("синхронизация «Слушать»:", e);
}

export function markOnline(): void {
  backoff = 0;
  const wasUnauthorized = sync.get().unauthorized;
  sync.set((s) =>
    s.online && !s.unauthorized
      ? s
      : { ...s, online: true, unauthorized: false },
  );
  if (wasUnauthorized) {
    // Вход вернулся — накопленное за это время уходит сразу, а не к следующему опросу.
    requestFlush();
  }
}

/** После входа паролем раздел снова синхронизируется сам. */
export function authorized(): void {
  // Запрос, ушедший ещё до входа, может вернуть 401 уже после него и снова остановить
  // синхронизацию — тогда неотправленное ждало бы следующего опроса. Поэтому, когда он
  // закончится, спрашиваем ещё раз.
  const before = refreshing ?? flushing;
  sync.set((s) => ({ ...s, unauthorized: false }));
  void refresh();
  if (before === null) {
    return;
  }
  void before
    .catch(() => undefined)
    .then(() => {
      sync.set((s) => (s.unauthorized ? { ...s, unauthorized: false } : s));
      return refresh();
    });
}

export function requestFlush(delay = 0): void {
  if (flushTimer !== null) {
    if (delay > 0) {
      return;
    }
    clearTimeout(flushTimer);
  }
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flush().catch(failed);
  }, delay);
}

function flush(): Promise<void> {
  // Проверка — до промиса, а не внутри: ранний `return` без единого `await` выполнил бы `finally`
  // синхронно, ещё до присваивания, и в `flushing` навсегда осталось бы завершённое обещание —
  // после входа паролем отправка молча не шла бы до перезагрузки.
  if (sync.get().unauthorized) {
    return Promise.resolve();
  }
  flushing ??= (async () => {
    try {
      await flushLinks();
      await flushSpeed();
      await flushPositions();
      await flushTakeaways();
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

async function flushLinks(): Promise<void> {
  const pending = Object.values(sync.get().links)
    .filter((l) => l.error === null)
    .sort((a, b) => a.at.localeCompare(b.at));
  for (const link of pending) {
    try {
      const { episode, duplicate } = await api.addLink(
        link.episodeId,
        link.url,
      );
      markOnline();
      if (episode.id !== link.episodeId) {
        await remap(link.episodeId, episode.id);
      }
      adoptEpisode(episode);
      await dropLink(link.episodeId);
      if (duplicate) {
        notify(`Уже в библиотеке: ${episode.title}`);
      }
    } catch (e) {
      if (e instanceof ApiError && e.status !== 401) {
        const failedLink = { ...link, error: e.message };
        await write("links", link.episodeId, failedLink);
        sync.set((s) => ({
          ...s,
          links: { ...s.links, [link.episodeId]: failedLink },
        }));
        continue;
      }
      throw e;
    }
  }
}

async function flushSpeed(): Promise<void> {
  const { speed } = sync.get();
  if (speed === null) {
    return;
  }
  const saved = await api.saveSpeed(speed.speed, speed.at);
  markOnline();
  const { library } = sync.get();
  if (library !== null) {
    generation++;
    adopt({ ...library, speed: saved.speed, speedAt: saved.speedAt });
  }
  if (sync.get().speed?.at === speed.at) {
    await remove("kv", SPEED_KEY);
    sync.set((s) => ({ ...s, speed: null }));
  }
}

async function flushPositions(): Promise<void> {
  const { positions, links, remaps } = sync.get();
  for (const [episodeId, mark] of Object.entries(positions)) {
    if (episodeId in links) {
      continue;
    }
    try {
      const episode = await api.savePosition(
        entryOf(remaps, episodeId) ?? episodeId,
        mark,
      );
      markOnline();
      adoptEpisode(episode);
    } catch (e) {
      // Выпуск удалили на другом устройстве — позицию везти некуда.
      if (!(e instanceof ApiError && e.status === 404)) {
        throw e;
      }
    }
    if (entryOf(sync.get().positions, episodeId)?.at === mark.at) {
      await remove("positions", episodeId);
      sync.set((s) => ({ ...s, positions: without(s.positions, episodeId) }));
    }
  }
}

async function flushTakeaways(): Promise<void> {
  const { takeawayOps, links, remaps } = sync.get();
  for (const [id, op] of Object.entries(takeawayOps)) {
    const local = op.kind === "put" ? op.takeaway.episodeId : op.episodeId;
    // Выпуск, добавленный без сети, мог оказаться дублем: вывод уходит к оригиналу, даже если
    // его записали уже после того, как дубль узнался.
    const episodeId = entryOf(remaps, local) ?? local;
    if (episodeId in links) {
      continue;
    }
    try {
      if (op.kind === "put") {
        const { takeaway } = await api.putTakeaway({
          ...op.takeaway,
          episodeId,
        });
        adoptTakeaway(id, takeaway);
      } else {
        await api.deleteTakeaway(id, op.at);
        adoptTakeaway(id, null);
      }
      markOnline();
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) {
        throw e;
      }
      // Выпуска на сервере нет совсем. Вывод не выбрасываем: он остаётся на устройстве и в
      // счётчике неотправленного — пропасть молча надиктованная мысль не должна.
      console.error("вывод не принят сервером — выпуска больше нет:", id);
      continue;
    }
    if (sync.get().takeawayOps[id] === op) {
      await remove("takeaways", id);
      sync.set((s) => ({ ...s, takeawayOps: without(s.takeawayOps, id) }));
    }
  }
}

function adoptTakeaway(id: string, takeaway: Takeaway | null): void {
  generation++;
  const { library } = sync.get();
  if (library === null) {
    return;
  }
  const rest = library.takeaways.filter((t) => t.id !== id);
  adopt({
    ...library,
    takeaways: takeaway === null ? rest : [...rest, takeaway],
  });
}

// ─── Действия устройства ───────────────────────────────────────────────────────

export type AddResult =
  | { kind: "added"; episodeId: string }
  | { kind: "duplicate"; episodeId: string; title: string }
  | { kind: "rejected"; text: string };

/**
 * Ссылка ложится в библиотеку сразу, со статусом «Ждёт сети», если связи нет. Дубль,
 * узнаваемый по самой ссылке, ловится ещё на устройстве — без сети тоже.
 */
export async function addLink(raw: string): Promise<AddResult> {
  const verdict = linkVerdict(raw);
  if (verdict.kind !== "single") {
    return { kind: "rejected", text: LINK_MESSAGES[verdict.kind] };
  }
  const { library, links } = sync.get();
  if (verdict.key !== null) {
    const known = [...(library?.episodes ?? []).filter((e) => !e.removed)].find(
      (e) => keyOf(e.sourceUrl) === verdict.key,
    );
    if (known !== undefined) {
      return { kind: "duplicate", episodeId: known.id, title: known.title };
    }
    const queued = Object.values(links).find(
      (l) => keyOf(l.url) === verdict.key,
    );
    if (queued !== undefined) {
      return {
        kind: "duplicate",
        episodeId: queued.episodeId,
        title: queued.url,
      };
    }
  }
  const link: PendingLink = {
    episodeId: newId(),
    url: verdict.url,
    at: new Date().toISOString(),
    error: null,
  };
  await write("links", link.episodeId, link);
  sync.set((s) => ({ ...s, links: { ...s.links, [link.episodeId]: link } }));
  requestFlush();
  return { kind: "added", episodeId: link.episodeId };
}

function keyOf(url: string | null): string | null {
  if (url === null) {
    return null;
  }
  const verdict = linkVerdict(url);
  return verdict.kind === "single" ? verdict.key : null;
}

export async function retryLink(episodeId: string): Promise<void> {
  const link = entryOf(sync.get().links, episodeId);
  if (link === undefined) {
    return;
  }
  const next = { ...link, error: null };
  await write("links", episodeId, next);
  sync.set((s) => ({ ...s, links: { ...s.links, [episodeId]: next } }));
  requestFlush();
}

export async function dropLink(episodeId: string): Promise<void> {
  await remove("links", episodeId);
  sync.set((s) => ({ ...s, links: without(s.links, episodeId) }));
}

/**
 * Позиция на устройстве и в очереди на сервер. `urgent` — пауза, перемотка, уход приложения в
 * фон: такие отметки уезжают сразу, а тиканье во время воспроизведения — раз в 15 секунд.
 */
export async function markPosition(
  episodeId: string,
  mark: PositionMark,
  urgent: boolean,
): Promise<void> {
  sync.set((s) => ({ ...s, positions: { ...s.positions, [episodeId]: mark } }));
  await write("positions", episodeId, { ...mark, episodeId }).catch(
    () => undefined,
  );
  requestFlush(urgent ? 0 : POSITION_FLUSH_MS);
}

export async function saveTakeaway(takeaway: Takeaway): Promise<void> {
  const op: TakeawayOp = { kind: "put", takeaway };
  sync.set((s) => ({
    ...s,
    takeawayOps: { ...s.takeawayOps, [takeaway.id]: op },
  }));
  await write("takeaways", takeaway.id, op);
  requestFlush();
}

export async function deleteTakeaway(
  id: string,
  episodeId: string,
): Promise<void> {
  const op: TakeawayOp = {
    kind: "delete",
    id,
    episodeId,
    at: new Date().toISOString(),
  };
  sync.set((s) => ({ ...s, takeawayOps: { ...s.takeawayOps, [id]: op } }));
  await write("takeaways", id, op);
  requestFlush();
}

export async function setSpeed(speed: number): Promise<void> {
  const next = { speed, at: new Date().toISOString() };
  sync.set((s) => ({ ...s, speed: next }));
  await write("kv", SPEED_KEY, next);
  requestFlush();
}

export async function setDevice(
  episodeId: string,
  patch: Partial<DeviceEpisode>,
): Promise<void> {
  const current = sync.get().device[episodeId] ?? {
    lastListenedAt: null,
    pausedAt: null,
    download: false,
  };
  const next = { ...current, ...patch };
  sync.set((s) => ({ ...s, device: { ...s.device, [episodeId]: next } }));
  await write("device", episodeId, next).catch(() => undefined);
}

export async function forgetDevice(episodeId: string): Promise<void> {
  sync.set((s) => ({ ...s, device: without(s.device, episodeId) }));
  await remove("device", episodeId).catch(() => undefined);
}

/** Скорость, которой играть: неотправленная локальная побеждает, если она свежее серверной. */
export function effectiveSpeed(state: SyncState): number {
  const { speed, library } = state;
  if (
    speed !== null &&
    (library?.speedAt == null || speed.at > library.speedAt)
  ) {
    return speed.speed;
  }
  return library?.speed ?? 1;
}

/** Ссылка без сети оказалась дублем — всё, что успели к ней привязать, переезжает. */
async function remap(from: string, to: string): Promise<void> {
  // Соответствие ставится до первого `await`: снимок, пришедший посреди переноса, не должен
  // запустить второй перенос того же дубля.
  sync.set((s) => ({ ...s, remaps: { ...s.remaps, [from]: to } }));
  const { takeawayOps, positions } = sync.get();
  const moved = Object.entries(takeawayOps).filter(
    ([, op]) =>
      (op.kind === "put" ? op.takeaway.episodeId : op.episodeId) === from,
  );
  for (const [id, op] of moved) {
    const next: TakeawayOp =
      op.kind === "put"
        ? { kind: "put", takeaway: { ...op.takeaway, episodeId: to } }
        : { ...op, episodeId: to };
    await write("takeaways", id, next);
    sync.set((s) => ({ ...s, takeawayOps: { ...s.takeawayOps, [id]: next } }));
  }
  if (from in positions) {
    await remove("positions", from);
    sync.set((s) => ({ ...s, positions: without(s.positions, from) }));
  }
  await write("kv", REMAPS_KEY, sync.get().remaps);
}

// ─── Выход ─────────────────────────────────────────────────────────────────────

export interface Unsent {
  takeaways: number;
  recordings: number;
  links: number;
}

/** Попробовать отправить всё перед выходом и сказать, что осталось на устройстве. */
export async function unsentBeforeLogout(recordings: number): Promise<Unsent> {
  await flush().catch(() => undefined);
  const { takeawayOps, links } = sync.get();
  return {
    takeaways: Object.keys(takeawayOps).length,
    recordings,
    links: Object.values(links).length,
  };
}

export async function wipeDevice(): Promise<void> {
  await wipe().catch(() => undefined);
  const names = await caches.keys().catch(() => [] as string[]);
  const doomed = names.filter((n) => n.startsWith("listen-"));
  await Promise.all(doomed.map((n) => caches.delete(n)));
  // Адрес раздела, фильтр и id устройства — тоже память этого входа.
  for (const key of Object.keys(window.localStorage)) {
    if (key.startsWith("tracker.listen.")) {
      window.localStorage.removeItem(key);
    }
  }
  sync.set((s) => ({
    ...s,
    library: null,
    links: {},
    positions: {},
    takeawayOps: {},
    device: {},
    speed: null,
    remaps: {},
  }));
}

// ─── Уведомления ───────────────────────────────────────────────────────────────

export interface Toast {
  id: string;
  text: string;
  action: { label: string; run: () => void } | null;
}

export const toasts = hub<Toast | null>(null);

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export function notify(
  text: string,
  action: Toast["action"] = null,
  ms = 5000,
): void {
  if (toastTimer !== null) {
    clearTimeout(toastTimer);
  }
  const toast = { id: newId(), text, action };
  toasts.set(toast);
  toastTimer = setTimeout(() => {
    if (toasts.get()?.id === toast.id) {
      toasts.set(null);
    }
  }, ms);
}

function without<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).filter(([name]) => name !== key),
  );
}

function isSpeed(x: unknown): x is { speed: number; at: string } {
  return (
    typeof x === "object" &&
    x !== null &&
    "speed" in x &&
    typeof x.speed === "number" &&
    "at" in x &&
    typeof x.at === "string"
  );
}

function isRemaps(x: unknown): x is Record<string, string> {
  return (
    typeof x === "object" &&
    x !== null &&
    Object.values(x).every((v) => typeof v === "string")
  );
}
