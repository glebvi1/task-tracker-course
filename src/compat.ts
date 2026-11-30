// Совместимость со старыми браузерами. Телефоны живут годами без обновлений: у владельца
// «Слушать» открывается в Яндекс Браузере на движке Chromium 87 (конец 2020), где нет
// `Array.prototype.at`, `Object.hasOwn`, `crypto.randomUUID`, `AbortSignal.timeout` и
// `AbortSignal.any`. Без них раздел не отправлял ни одного запроса и не мог добавить выпуск, а
// задачи работали — ими эти функции не пользуются. Синтаксис новее понижает сборка
// (`build.target`), а недостающие функции ставит этот модуль — только там, где их нет.

install(Array.prototype, "at", at);
install(Object, "hasOwn", hasOwn);
if (typeof crypto !== "undefined") {
  install(crypto, "randomUUID", randomUUID);
}
if (typeof AbortSignal !== "undefined") {
  install(AbortSignal, "timeout", timeout);
  install(AbortSignal, "any", anySignal);
}

export const onlyForTesting = { at, hasOwn, randomUUID, timeout, anySignal };

function install(target: object, name: string, value: unknown): void {
  if (typeof Reflect.get(target, name) === "function") {
    return;
  }
  Object.defineProperty(target, name, {
    value,
    writable: true,
    configurable: true,
    enumerable: false,
  });
}

function at(this: readonly unknown[], index: number): unknown {
  const whole = Math.trunc(index) || 0;
  const k = whole < 0 ? this.length + whole : whole;
  return k < 0 || k >= this.length ? undefined : this[k];
}

function hasOwn(object: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/** UUID версии 4 из `getRandomValues` — он есть везде, где есть `crypto`. */
function randomUUID(): string {
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
  const variant = "89ab".charAt(Number.parseInt(hex.charAt(16), 16) % 4);
  const groups = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ];
  return groups.join("-");
}

function timeout(ms: number): AbortSignal {
  const controller = new AbortController();
  setTimeout(() => {
    controller.abort(new DOMException("signal timed out", "TimeoutError"));
  }, ms);
  return controller.signal;
}

function anySignal(signals: Iterable<AbortSignal>): AbortSignal {
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return controller.signal;
    }
    signal.addEventListener(
      "abort",
      () => {
        controller.abort(signal.reason);
      },
      { once: true },
    );
  }
  return controller.signal;
}
