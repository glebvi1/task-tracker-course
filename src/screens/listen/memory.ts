// Вкладка «Слушать» помнит, где человек был: ушёл из плеера в «Проекты» и вернулся — снова в
// плеере на той же прокрутке. Адрес живёт в `localStorage` (стартовый экран приложения тоже
// открывается на нём), прокрутка — только в памяти вкладки.

const PATH_KEY = "tracker.listen.path";
const SECTION_KEY = "tracker.section";

const scrolls = new Map<string, number>();

export function rememberListenPath(path: string): void {
  write(PATH_KEY, path);
}

export function listenReturnPath(): string {
  const stored = read(PATH_KEY);
  return stored?.startsWith("/listen") === true && stored !== "/listen/add"
    ? stored
    : "/listen";
}

/**
 * Раздел, где был человек, — для стартового экрана. У задач запоминается только раздел, а не
 * конкретный проект: проект мог исчезнуть, а список осмыслен всегда.
 */
export function rememberSection(pathname: string): void {
  const section = [
    "/projects",
    "/calendar",
    "/reports",
    "/journal",
    "/listen",
  ].find((root) => pathname === root || pathname.startsWith(`${root}/`));
  if (section !== undefined) {
    write(SECTION_KEY, section);
  }
}

export function lastSection(): string | null {
  return read(SECTION_KEY);
}

export function rememberScroll(path: string, y: number): void {
  scrolls.set(path, y);
}

export function scrollFor(path: string): number {
  return scrolls.get(path) ?? 0;
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Хранилище недоступно — вкладка просто откроется на библиотеке.
  }
}
