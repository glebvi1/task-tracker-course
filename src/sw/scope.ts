// Типы среды service worker'а. Библиотеку `webworker` в TypeScript нельзя подключить рядом с
// `dom` в одном проекте — они объявляют одни и те же глобалы по-разному. Поэтому здесь описано
// ровно то, чем пользуется наш worker, а сужение глобала и событий идёт проверками формы.

export interface ExtendableEvent extends Event {
  waitUntil: (work: Promise<unknown>) => void;
}

export interface FetchEvent extends ExtendableEvent {
  request: Request;
  respondWith: (response: Response | Promise<Response>) => void;
}

export interface MessageLikeEvent extends ExtendableEvent {
  data: unknown;
}

export interface BackgroundFetchRecord {
  request: Request;
  responseReady: Promise<Response>;
}

export interface BackgroundFetchEvent extends ExtendableEvent {
  registration: {
    id: string;
    matchAll: () => Promise<BackgroundFetchRecord[]>;
  };
  updateUI?: (options: { title: string }) => Promise<void>;
}

export interface WindowClientLike {
  postMessage: (message: unknown) => void;
}

export interface WorkerScope {
  skipWaiting: () => Promise<void>;
  clients: {
    claim: () => Promise<void>;
    matchAll: (options?: {
      includeUncontrolled?: boolean;
      type?: string;
    }) => Promise<WindowClientLike[]>;
    openWindow: (url: string) => Promise<unknown>;
  };
  registration: { active: unknown };
  location: Location;
  addEventListener: (type: string, listener: (event: Event) => void) => void;
}

export function isWorkerScope(x: unknown): x is WorkerScope {
  return (
    typeof x === "object" &&
    x !== null &&
    "skipWaiting" in x &&
    typeof x.skipWaiting === "function" &&
    "clients" in x &&
    "registration" in x
  );
}

export function isFetchEvent(e: Event): e is FetchEvent {
  return "request" in e && "respondWith" in e;
}

export function isExtendable(e: Event): e is ExtendableEvent {
  return "waitUntil" in e && typeof e.waitUntil === "function";
}

export function isMessageEvent(e: Event): e is MessageLikeEvent {
  return isExtendable(e) && "data" in e;
}

export function isBackgroundFetchEvent(e: Event): e is BackgroundFetchEvent {
  return (
    isExtendable(e) &&
    "registration" in e &&
    typeof e.registration === "object" &&
    e.registration !== null &&
    "matchAll" in e.registration
  );
}
