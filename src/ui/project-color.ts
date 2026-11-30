// Палитра меток проектов. Живёт в TypeScript, а не в токенах SCSS, потому что цвет
// выбирается во время выполнения по идентификатору проекта: детерминированный хеш
// вместо счётчика — тогда цвет не прыгает между перезагрузками и одинаков во всех экранах.

const PALETTE: readonly string[] = [
  "#3b82f6",
  "#0ea5e9",
  "#06b6d4",
  "#14b8a6",
  "#22c55e",
  "#84cc16",
  "#eab308",
  "#f59e0b",
  "#f97316",
  "#ef4444",
  "#f43f5e",
  "#ec4899",
  "#d946ef",
  "#a855f7",
  "#8b5cf6",
  "#6366f1",
];

// Недостижим при непустой палитре, но остаётся цветным: пользовательский проект не должен
// стать серым даже при ошибке в дальнейшем изменении выбора цвета.
const FALLBACK = "#3b82f6";
const SYSTEM = "#6b7180";

export function projectColor(id: string, system = false): string {
  if (system) {
    return SYSTEM;
  }
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    // Классический полиномиальный хеш по 31; `>>> 0` держит значение в беззнаковом 32-битном.
    hash = (Math.imul(hash, 31) + id.charCodeAt(i)) >>> 0;
  }
  return PALETTE[hash % PALETTE.length] ?? FALLBACK;
}

/** Тот же цвет с прозрачностью — подложка метки. `alpha` в шестнадцатеричном виде. */
export function withAlpha(color: string, alpha: string): string {
  return `${color}${alpha}`;
}
