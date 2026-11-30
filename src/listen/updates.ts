import { hub } from "./hub.ts";

export const openSheets = hub(0);
export const updateStatus = hub({ available: false, requested: false });

let request: (() => void) | null = null;

export function sheetOpened(): () => void {
  openSheets.set((n) => n + 1);
  let closed = false;
  return function close() {
    if (!closed) {
      closed = true;
      openSheets.set((n) => Math.max(0, n - 1));
    }
  };
}

export function requestUpdate(): void {
  request?.();
}

/** Без взаимодействия можно обновиться только при первом открытии страницы. */
const START_WINDOW_MS = 20_000;

export function startUpdates(busy: () => boolean): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) {
    return;
  }
  const openedAt = Date.now();
  let interacted = false;
  let requested = false;
  let applying = false;
  let changed = false;
  let reloading = false;
  let registration: ServiceWorkerRegistration | null = null;

  for (const type of ["pointerdown", "keydown", "input"]) {
    window.addEventListener(
      type,
      () => {
        interacted = true;
      },
      { capture: true, once: true },
    );
  }

  function apply(): void {
    const available =
      registration?.waiting !== null && registration?.waiting !== undefined;
    updateStatus.set({ available: available || changed, requested });
    if (!available && !changed) {
      return;
    }
    if (
      !mayApply({
        requested,
        interacted,
        elapsed: Date.now() - openedAt,
        busy: busy() || openSheets.get() > 0 || mediaPlaying(),
        editing: editing(),
        online: navigator.onLine,
        visible: document.visibilityState !== "hidden",
      })
    ) {
      return;
    }
    if (changed && !reloading) {
      reloading = true;
      window.location.reload();
    } else if (!applying && navigator.serviceWorker.controller !== null) {
      applying = true;
      registration?.waiting?.postMessage("skip-waiting");
    }
  }

  request = function schedule() {
    // Открытые редакторы и запись не закрываются ради обновления. Нажатие запоминается,
    // обновление продолжится только после сохранения/закрытия и окончания аудио.
    requested = true;
    apply();
  };
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (applying) {
      changed = true;
      apply();
    }
  });

  void navigator.serviceWorker
    .register("/sw.js", { updateViaCache: "none" })
    .then((fresh) => {
      registration = fresh;
      function check(): void {
        if (navigator.onLine) {
          void fresh.update().catch(() => undefined);
        }
        apply();
      }
      fresh.addEventListener("updatefound", () => {
        fresh.installing?.addEventListener("statechange", apply);
      });
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          check();
        }
      });
      window.addEventListener("online", check);
      setInterval(apply, 2000);
      check();
    })
    .catch((e: unknown) => {
      console.error("service worker не зарегистрирован:", e);
    });
}

function mayApply(s: {
  requested: boolean;
  interacted: boolean;
  elapsed: number;
  busy: boolean;
  editing: boolean;
  online: boolean;
  visible: boolean;
}): boolean {
  return (
    s.online &&
    s.visible &&
    !s.busy &&
    !s.editing &&
    (s.requested || (!s.interacted && s.elapsed < START_WINDOW_MS))
  );
}

function mediaPlaying(): boolean {
  return Array.from(document.querySelectorAll("audio, video")).some(
    (media) =>
      media instanceof HTMLMediaElement && !media.paused && !media.ended,
  );
}

function editing(): boolean {
  return Array.from(
    document.querySelectorAll("textarea, input, [contenteditable=true]"),
  ).some((field) => {
    if (field instanceof HTMLTextAreaElement) {
      return field.value !== "";
    }
    if (field instanceof HTMLInputElement) {
      return (
        ["text", "url", "email", "tel", "password"].includes(field.type) &&
        // React синхронизирует `defaultValue` контролируемого поля с вводом.
        // Непустой редактор защищаем до очистки или ухода со страницы.
        field.value !== ""
      );
    }
    return field.textContent !== "";
  });
}

export const onlyForTesting = { mayApply };
