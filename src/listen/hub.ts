import { useSyncExternalStore } from "react";

// Маленькое внешнее хранилище состояния. Ядро раздела «Слушать» живёт вне React: звук должен
// играть и позиция сохраняться, какой бы экран ни был открыт, а докачка — идти, пока человек
// ходит по задачам. Экраны только подписываются на нужный кусок.

export interface Hub<T> {
  get: () => T;
  set: (next: T | ((current: T) => T)) => void;
  subscribe: (listener: () => void) => () => void;
}

export function hub<T>(initial: T): Hub<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get() {
      return state;
    },
    set(next) {
      const value =
        typeof next === "function" ? (next as (t: T) => T)(state) : next;
      if (Object.is(value, state)) {
        return;
      }
      state = value;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return function unsubscribe() {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Подписка экрана на кусок состояния. Выборка обязана возвращать примитив или уже
 * существующий объект состояния: новый объект на каждый вызов React счёл бы вечным
 * изменением.
 */
export function useHub<T, S>(source: Hub<T>, select: (state: T) => S): S {
  return useSyncExternalStore(
    source.subscribe,
    () => select(source.get()),
    () => select(source.get()),
  );
}

/** Запись словаря по ключу — с честным `undefined`, которого индексный доступ в типах не показывает. */
export function entryOf<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export function without<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).filter(([name]) => name !== key),
  );
}

export function newId(): string {
  return crypto.randomUUID().replaceAll("-", "");
}
