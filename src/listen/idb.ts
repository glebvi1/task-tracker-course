import type { Library, Takeaway } from "#src/domain/listen.ts";

import type { PositionMark } from "./rules.ts";

// Память устройства раздела «Слушать» — IndexedDB. Здесь живёт всё, что обязано пережить
// закрытие приложения и перезагрузку телефона: последний известный снимок библиотеки,
// неотправленные ссылки, позиции и выводы, черновики, нерасшифрованные записи голоса и
// сведения о загрузках файлов. Сами куски аудио — не здесь, а в Cache API (`audio-cache.ts`):
// кэш отдаёт их service worker'у без копирования.
//
// Хранилища разнесены по смыслу, и у каждого ключ — идентификатор сущности. Поэтому
// повторная запись по тому же ключу сама схлопывает очередь: неотправленная позиция выпуска
// всегда одна, последняя.

const NAME = "tracker-listen";
const VERSION = 1;

export interface DeviceEpisode {
  /** Когда выпуск последний раз играл на этом устройстве, мс. */
  lastListenedAt: number | null;
  /** Когда его поставили на паузу, мс — от этого зависит отмотка на 5 секунд. */
  pausedAt: number | null;
  /** Скачать по кнопке: скачанное остаётся навсегда, пока его не уберут. */
  download: boolean;
}

export interface PendingLink {
  episodeId: string;
  url: string;
  at: string;
  /** Сервер отказал окончательно (например, кончилось место) — повторять самому незачем. */
  error: string | null;
}

export type TakeawayOp =
  | { kind: "put"; takeaway: Takeaway }
  | { kind: "delete"; id: string; episodeId: string; at: string };

export interface Draft {
  /** Ключ черновика: id выпуска для нового вывода, `edit:<id>` — для правки. */
  key: string;
  episodeId: string;
  text: string;
  /** Таймкод, который предложен при открытии шторки. */
  suggestedSec: number | null;
  /** Таймкод убран крестиком — вывод общий. */
  general: boolean;
  updatedAt: string;
}

export interface Recording {
  id: string;
  episodeId: string;
  /** Черновик, в который допишется расшифровка, пока вывод не сохранён. */
  draftKey: string;
  /** Сохранённый вывод, в который допишется расшифровка. */
  takeawayId: string | null;
  audio: Blob;
  createdAt: string;
  /** `empty` — Deepgram речи не нашёл: запись ждёт решения человека, сама не повторяется. */
  status: "pending" | "empty";
}

export interface UploadRecord {
  episodeId: string;
  fileName: string;
  size: number;
  lastModified: number;
}

interface Stores {
  kv: unknown;
  device: DeviceEpisode;
  links: PendingLink;
  positions: PositionMark & { episodeId: string };
  takeaways: TakeawayOp;
  drafts: Draft;
  recordings: Recording;
  uploads: UploadRecord;
}

type StoreName = keyof Stores;

const STORE_NAMES: readonly StoreName[] = [
  "kv",
  "device",
  "links",
  "positions",
  "takeaways",
  "drafts",
  "recordings",
  "uploads",
];

let opened: Promise<IDBDatabase> | null = null;
let pendingWrites = 0;

export function writing(): boolean {
  return pendingWrites > 0;
}

export function read<S extends StoreName>(
  store: S,
  key: string,
): Promise<Stores[S] | undefined> {
  return run(store, "readonly", (s) => s.get(key));
}

export async function write<S extends StoreName>(
  store: S,
  key: string,
  value: Stores[S],
): Promise<void> {
  await run(store, "readwrite", (s) => s.put(value, key));
}

export async function remove(store: StoreName, key: string): Promise<void> {
  await run(store, "readwrite", (s) => s.delete(key));
}

export async function entries<S extends StoreName>(
  store: S,
): Promise<[string, Stores[S]][]> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readonly");
    const request = tx.objectStore(store).openCursor();
    const found: [string, Stores[S]][] = [];
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor === null) {
        resolve(found);
        return;
      }
      if (typeof cursor.key === "string") {
        // IndexedDB отдаёт `any`: форму значений держит единственная точка записи — `write`.
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
        found.push([cursor.key, cursor.value]);
      }
      cursor.continue();
    };
    request.onerror = () => {
      reject(request.error ?? new Error("IndexedDB: курсор не открылся"));
    };
  });
}

/** Выход стирает с устройства всё: чужому на этом устройстве ничего не должно остаться. */
export async function wipe(): Promise<void> {
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAMES, "readwrite");
    for (const name of STORE_NAMES) {
      tx.objectStore(name).clear();
    }
    tx.oncomplete = () => {
      resolve();
    };
    tx.onerror = () => {
      reject(tx.error ?? new Error("IndexedDB: очистка не удалась"));
    };
  });
}

export const LIBRARY_KEY = "library";

export function cachedLibrary(): Promise<Library | undefined> {
  return read("kv", LIBRARY_KEY).then(function library(x) {
    return isLibrary(x) ? x : undefined;
  });
}

/** Снимок из IndexedDB мог быть записан прошлой версией приложения — проверяем форму, а не верим. */
export function isLibrary(x: unknown): x is Library {
  return (
    typeof x === "object" &&
    x !== null &&
    "episodes" in x &&
    Array.isArray(x.episodes) &&
    "takeaways" in x &&
    Array.isArray(x.takeaways)
  );
}

function database(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of STORE_NAMES) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name);
        }
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Другая вкладка с новой версией схемы просит закрыть соединение — иначе её
      // обновление повисло бы до закрытия этой.
      db.onversionchange = () => {
        db.close();
        opened = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      opened = null;
      reject(request.error ?? new Error("IndexedDB не открылась"));
    };
  });
  return opened;
}

async function run<T>(
  store: StoreName,
  mode: IDBTransactionMode,
  action: (s: IDBObjectStore) => IDBRequest,
): Promise<T> {
  if (mode === "readwrite") {
    pendingWrites += 1;
  }
  try {
    const db = await database();
    // Успех запроса ещё не означает commit транзакции. Перезагрузка в этом промежутке
    // может потерять только что записанный черновик.
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(store, mode);
      const request = action(transaction.objectStore(store));
      transaction.oncomplete = () => {
        // IndexedDB отдаёт `any`: форму держит единственная точка записи — `write`.
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
        resolve(request.result);
      };
      transaction.onerror = transaction.onabort = () => {
        reject(
          transaction.error ?? new Error("IndexedDB: транзакция не выполнена"),
        );
      };
    });
  } finally {
    if (mode === "readwrite") {
      pendingWrites -= 1;
    }
  }
}
