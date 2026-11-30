// Возможности браузера, которых может не быть. Типы DOM объявляют их всегда, а на деле их нет
// вне безопасного контекста (http на телефоне в локальной сети), в старых браузерах и на
// iPhone. Проверка живёт здесь, чтобы ядро не распухало одинаковыми условиями.

export function serviceWorkers(): ServiceWorkerContainer | null {
  return "serviceWorker" in navigator ? navigator.serviceWorker : null;
}

export function storage(): StorageManager | null {
  return "storage" in navigator ? navigator.storage : null;
}

export function wakeLock(): WakeLock | null {
  return "wakeLock" in navigator ? navigator.wakeLock : null;
}
