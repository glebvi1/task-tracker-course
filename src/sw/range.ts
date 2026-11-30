/**
 * Разбор заголовка `Range` плеера против известного размера файла. Нет заголовка или он
 * непонятен — весь файл; начало за концом файла — `null` (ответ 416).
 */
export function rangeOf(
  header: string | null,
  bytes: number,
): { start: number; end: number } | null {
  if (header === null) {
    return { start: 0, end: bytes - 1 };
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) {
    return { start: 0, end: bytes - 1 };
  }
  const [, from, to] = match;
  if (from === "" && to !== "") {
    // `bytes=-0` — пустой хвост: отдать нечего, это 416, а не ответ отрицательной длины.
    return Number(to) === 0
      ? null
      : { start: Math.max(0, bytes - Number(to)), end: bytes - 1 };
  }
  const start = Number(from);
  const end = to === "" ? bytes - 1 : Math.min(bytes - 1, Number(to));
  return start >= bytes || start > end ? null : { start, end };
}
