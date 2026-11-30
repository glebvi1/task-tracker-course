import { LINK_MESSAGES } from "#src/domain/listen.ts";

// Человеческие тексты ошибок обработки выпуска. Показываются пользователю в статусе выпуска,
// поэтому сырой вывод `yt-dlp` сюда не просачивается: он уходит в лог сервера, а наружу — одна
// фраза, по которой понятно, что делать дальше. Подстроки сверены с живым прогоном по
// источникам (`etc/listen-sources.md`).

export const LISTEN_ERRORS = {
  private: "Это приватное видео",
  login: "Видео доступно только после входа (например, 18+)",
  paid: "Платное видео не поддерживается",
  missing: "Видео не найдено или удалено",
  unsupported: "Этот сайт не поддерживается",
  drm: "Этот сайт защищает звук от скачивания — он не поддерживается",
  bot: "YouTube просит подтвердить, что это не робот — нужен прокси или cookies",
  geo: "Видео недоступно из страны сервера — нужен прокси",
  stalled: "Источник не отвечает, попробуйте позже",
  generic: "Не удалось получить выпуск",
  collection: LINK_MESSAGES.collection,
  empty: "В посте нет видео или аудио",
  live: "Прямые трансляции не поддерживаются — добавьте запись после окончания эфира",
  tooLong: "Выпуск длиннее 24 часов",
  duplicate: "Уже в библиотеке",
  silent: "В файле нет звука",
  silentLink: "В выпуске нет звука",
  file: "Не удалось обработать файл",
  reupload: "Выберите файл заново",
  removed: "Аудио удалено",
} as const;

/**
 * Текст ошибки по выводу `yt-dlp`.
 *
 * Разбираются только строки `ERROR:`, если они есть: предупреждения идут вперемешку и сбивают
 * с толку — у «засвеченного» адреса даже приватное видео приходит с `HTTP Error 429` в
 * предупреждении, а настоящая причина остаётся в `ERROR`.
 *
 * Порядок проверок важен: бот-проверка тоже советует «--cookies», приватное видео тоже просит
 * «Sign in», а гео-блок нередко пишется рядом с «unavailable» — частные случаи идут раньше общих.
 */
export function ytdlpFailure(stderr: string, url = ""): string {
  const errors = stderr
    .split(/\r?\n/)
    .filter((line) => line.startsWith("ERROR:"));
  const text = (errors.length > 0 ? errors.join("\n") : stderr).toLowerCase();
  const says = (...needles: readonly string[]): boolean =>
    needles.some((needle) => text.includes(needle));

  if (says("[drm]", "drm protection")) {
    // Spotify отсекается ещё по ссылке, но короткая `spotify.link` может увести на него редиректом.
    return url.toLowerCase().includes("spotify")
      ? LINK_MESSAGES.spotify
      : LISTEN_ERRORS.drm;
  }
  if (says("not a bot", "confirm you’re not", "confirm you're not")) {
    return LISTEN_ERRORS.bot;
  }
  if (
    says(
      "in your country",
      "geo restrict",
      "geo-restrict",
      "georestrict",
      "not available from your location",
      "unavailable in your region",
    )
  ) {
    return LISTEN_ERRORS.geo;
  }
  if (says("private video", "is private", "access restricted")) {
    return LISTEN_ERRORS.private;
  }
  if (
    says(
      "members-only",
      "members only",
      "channel's members",
      "requires payment",
      "paid content",
      "purchase",
      "premium",
      "subscription",
    )
  ) {
    return LISTEN_ERRORS.paid;
  }
  if (
    says(
      "confirm your age",
      "age-restricted",
      "age restricted",
      "inappropriate for some users",
      "login required",
      "requires authentication",
      "sign in",
      "log in",
    )
  ) {
    return LISTEN_ERRORS.login;
  }
  if (says("unsupported url")) {
    return LISTEN_ERRORS.unsupported;
  }
  // «Video unavailable … try again later» YouTube отдаёт и на временную блокировку адреса:
  // это не удалённое видео, и такой текст отправил бы человека удалять рабочую ссылку.
  if (
    says(
      "try again later",
      "timed out",
      "timeout",
      "connection reset",
      "connection refused",
      "httpsconnection",
      "name resolution",
      "network is unreachable",
      "http error 429",
      "too many requests",
    )
  ) {
    return LISTEN_ERRORS.stalled;
  }
  if (
    says(
      "video unavailable",
      "is unavailable",
      "not found",
      "404",
      "does not exist",
      "has been removed",
      "has been deleted",
      "no longer available",
      "recording is not available",
      "been terminated",
    )
  ) {
    return LISTEN_ERRORS.missing;
  }
  return LISTEN_ERRORS.generic;
}
