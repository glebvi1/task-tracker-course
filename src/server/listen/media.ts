import { copyFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import * as v from "valibot";

import { MAX_EPISODE_SECONDS } from "#src/domain/listen.ts";
import type { Day } from "#src/domain/model.ts";
import { config } from "#src/server/config.ts";
import { err, ok, type Result } from "#src/server/result.ts";

import { LISTEN_ERRORS, ytdlpFailure } from "./errors.ts";
import { runTool } from "./tool.ts";

// Извлечение звука: `yt-dlp` достаёт выпуск по ссылке, `ffprobe` читает теги и длительность,
// `ffmpeg` делает из чего угодно Opus в WebM. Разбор их вывода — чистые функции (они и
// покрыты тестами), запуск — тонкие обёртки над `runTool`.

/** Молчание дольше этого — источник завис. Скачивание при живом прогрессе может идти часами. */
const QUIET_MS = 5 * 60_000;

/** `yt-dlp -J` не показывает прогресса, поэтому для него это общий потолок. */
const PROBE_MS = 3 * 60_000;

/**
 * Формат для скачивания. Где есть отдельная звуковая дорожка, берём её; где звук только внутри
 * видео (Rutube, VK отдают HLS целиком), — видео не выше 480p: картинка всё равно выбрасывается,
 * а 4K ради звука съел бы и время, и трафик сервера.
 */
const FORMAT = "bestaudio/best[height<=?480]/best";

// ─── Ссылка ────────────────────────────────────────────────────────────────────

export type LinkInfo =
  | { kind: "collection" }
  | { kind: "live" }
  | { kind: "too-long" }
  /** `yt-dlp` отработал без ошибки, но ничего не нашёл: пост Телеграма без медиа. */
  | { kind: "empty" }
  | { kind: "unreadable" }
  | {
      kind: "single";
      /** `extractor_key` в нижнем регистре и id — тот же формат, что у ключа из `linkVerdict`. */
      mediaKey: string | null;
      extractor: string;
      title: string | null;
      author: string | null;
      durationSec: number | null;
      publishedOn: Day | null;
      sourceUrl: string | null;
    };

/** Разбор JSON `yt-dlp -J`: одно видео или нет, и что из метаданных нам нужно. */
export function linkInfo(raw: unknown): LinkInfo {
  if (raw === null) {
    return { kind: "empty" };
  }
  const parsed = v.safeParse(InfoSchema, raw);
  if (!parsed.success) {
    return { kind: "unreadable" };
  }
  const x = parsed.output;
  if (x._type === "playlist" || x._type === "multi_video") {
    return { kind: "collection" };
  }
  if (
    x.is_live === true ||
    x.live_status === "is_live" ||
    x.live_status === "is_upcoming"
  ) {
    return { kind: "live" };
  }
  if (x.duration != null && x.duration > MAX_EPISODE_SECONDS) {
    return { kind: "too-long" };
  }
  const extractor = x.extractor_key ?? "";
  const { id } = x;
  return {
    kind: "single",
    mediaKey:
      extractor !== "" && id !== undefined
        ? `${extractor.toLowerCase()}:${String(id)}`
        : null,
    extractor,
    title: filled(x.title),
    author: firstFilled([
      x.channel,
      x.uploader,
      x.creator,
      x.artist,
      x.series,
      x.album_artist,
    ]),
    durationSec: x.duration ?? null,
    publishedOn:
      compactDay(x.upload_date) ??
      compactDay(x.release_date) ??
      timestampDay(x.release_timestamp ?? x.timestamp),
    sourceUrl: filled(x.webpage_url),
  };
}

/** Строка прогресса из `--progress-template` (см. `downloadLink`). */
export function ytdlpProgress(
  line: string,
): { downloaded: number; fraction: number | null } | null {
  const match = /^\[listen\] (\S+) (\S+) (\S+)$/.exec(line.trim());
  if (match === null) {
    return null;
  }
  const [, downloadedRaw = "", totalRaw = "", estimateRaw = ""] = match;
  const downloaded = Number(downloadedRaw);
  if (!Number.isFinite(downloaded)) {
    return null;
  }
  const total = [Number(totalRaw), Number(estimateRaw)].find(
    (n) => Number.isFinite(n) && n > 0,
  );
  return {
    downloaded,
    fraction: total === undefined ? null : Math.min(1, downloaded / total),
  };
}

/** Строка `ffmpeg -progress pipe:1`: секунды обработанного звука или конец. */
export function ffmpegProgress(line: string): number | "end" | null {
  const text = line.trim();
  if (text === "progress=end") {
    return "end";
  }
  const match = /^out_time_(?:us|ms)=(\d+)$/.exec(text);
  return match === null ? null : Number(match[1]) / 1_000_000;
}

export type SourceRegion = "youtube" | "ru" | "other";

/** Откуда ссылка: от этого зависят прокси и cookies. */
export function sourceRegion(url: string): SourceRegion {
  if (!URL.canParse(url)) {
    return "other";
  }
  const host = new URL(url).hostname.toLowerCase();
  const within = (domain: string): boolean =>
    host === domain || host.endsWith(`.${domain}`);
  if (["youtube.com", "youtu.be", "youtube-nocookie.com"].some(within)) {
    return "youtube";
  }
  if (
    [
      "rutube.ru",
      "vk.com",
      "vk.ru",
      "vkvideo.ru",
      "dzen.ru",
      "yandex.ru",
      "yandex.com",
      "yandex.net",
      "ok.ru",
      "mave.digital",
    ].some(within)
  ) {
    return "ru";
  }
  return "other";
}

/** Прокси и cookies для ссылки. Частная настройка источника важнее общей. */
export function networkChoice(
  url: string,
  listen: Pick<typeof config.listen, "proxy" | "cookies">,
): { proxy: string; cookies: string } {
  switch (sourceRegion(url)) {
    case "youtube":
      return {
        proxy: listen.proxy.youtube || listen.proxy.any,
        cookies: listen.cookies.youtube,
      };
    case "ru":
      return {
        proxy: listen.proxy.ru || listen.proxy.any,
        cookies: listen.cookies.ru,
      };
    case "other":
      return { proxy: listen.proxy.any, cookies: "" };
  }
}

/** Метаданные ссылки. Файл JSON остаётся в рабочем каталоге для скачивания без второго запроса. */
export async function probeLink(
  url: string,
  work: string,
  signal: AbortSignal,
): Promise<Result<{ info: LinkInfo; infoPath: string }>> {
  // `--flat-playlist` обязателен: без него ссылка на плейлист или канал не падает, а
  // разворачивается целиком и висит минутами. С ним коллекция за секунды приходит как
  // `_type: playlist`, а одно видео — как обычно, с форматами (проверено на Rutube).
  // `--no-playlist` оставляет от `watch?v=…&list=…` само видео.
  const args = [
    "-J",
    "--flat-playlist",
    "--no-playlist",
    ...(await commonArgs(url, work)),
    "--",
    url,
  ];
  const run = await runTool(config.listen.ytdlp, args, {
    signal,
    quietMs: PROBE_MS,
    collect: true,
  });
  const failure = ytdlpRunFailure(run, `yt-dlp -J ${url}`, url);
  if (failure !== null) {
    return err(failure);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(run.stdout);
  } catch {
    console.error(`yt-dlp -J ${url}: не JSON`, run.stdout.slice(0, 300));
    return err(LISTEN_ERRORS.generic);
  }
  const infoPath = path.join(work, "info.json");
  await writeFile(infoPath, run.stdout, "utf8");
  return ok({ info: linkInfo(raw), infoPath });
}

/**
 * Скачивание по уже полученным метаданным (`--load-info-json`): второй запрос к странице
 * источника не нужен — это и быстрее, и лишний раз не будит защиту YouTube от роботов.
 */
export async function downloadLink(
  url: string,
  infoPath: string,
  work: string,
  signal: AbortSignal,
  onFraction: (fraction: number) => void,
): Promise<Result<{ source: string; thumbnail: string | null }>> {
  let downloaded = -1;
  const args = [
    "--load-info-json",
    infoPath,
    "-f",
    FORMAT,
    "--newline",
    "--progress-template",
    "download:[listen] %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s",
    // Rutube и VK отдают HLS сотнями фрагментов: по одному два часа не скачиваются и за пять
    // минут, восемью параллельно — за полминуты (прогон с прода, `etc/listen-sources.md`).
    "--concurrent-fragments",
    "8",
    "--write-thumbnail",
    "-o",
    path.join(work, "source.%(ext)s"),
    "-o",
    `thumbnail:${path.join(work, "cover.%(ext)s")}`,
    ...(await commonArgs(url, work)),
  ];
  const run = await runTool(config.listen.ytdlp, args, {
    signal,
    quietMs: QUIET_MS,
    onLine(line) {
      const progress = ytdlpProgress(line);
      if (progress === null || progress.downloaded <= downloaded) {
        return false;
      }
      downloaded = progress.downloaded;
      if (progress.fraction !== null) {
        onFraction(progress.fraction);
      }
      return true;
    },
  });
  const failure = ytdlpRunFailure(run, `yt-dlp ${url}`, url);
  if (failure !== null) {
    return err(failure);
  }
  const names = await readdir(work);
  const source = names.find(
    (name) => name.startsWith("source.") && !/\.(part|ytdl|temp)$/.test(name),
  );
  if (source === undefined) {
    console.error(`yt-dlp ${url}: скачивание прошло, но файла нет`, names);
    return err(LISTEN_ERRORS.generic);
  }
  const thumbnail = names.find((name) => name.startsWith("cover."));
  return ok({
    source: path.join(work, source),
    thumbnail: thumbnail === undefined ? null : path.join(work, thumbnail),
  });
}

async function commonArgs(url: string, work: string): Promise<string[]> {
  const { proxy, cookies } = networkChoice(url, config.listen);
  const args = [
    // Конфиги `yt-dlp` на машине не должны менять поведение сервера.
    "--ignore-config",
    "--no-warnings",
    // YouTube решает свои JS-проверки только с внешним рантаймом; Node уже есть в образе.
    "--js-runtimes",
    `node:${process.execPath}`,
    "--socket-timeout",
    "30",
    "--retries",
    "10",
  ];
  if (proxy !== "") {
    args.push("--proxy", proxy);
  }
  if (cookies !== "") {
    // `yt-dlp` дописывает обновлённые cookies обратно в файл. Оригинал смонтирован только на
    // чтение и общий для всех обработок — поэтому каждая работает со своей копией.
    const copy = path.join(work, "cookies.txt");
    await copyFile(cookies, copy);
    args.push("--cookies", copy);
  }
  return args;
}

function ytdlpRunFailure(
  run: Awaited<ReturnType<typeof runTool>>,
  what: string,
  url: string,
): string | null {
  switch (run.ended) {
    case "aborted":
      return LISTEN_ERRORS.generic;
    case "quiet":
      console.error(`${what}: источник молчит, процесс остановлен`);
      return LISTEN_ERRORS.stalled;
    case "not-started":
      console.error(`${what}: не запустился — ${run.stderr}`);
      return LISTEN_ERRORS.generic;
    case "exit":
      if (run.code === 0) {
        return null;
      }
      console.error(
        `${what}: код ${String(run.code)}\n${run.stderr.slice(-2000)}`,
      );
      return ytdlpFailure(run.stderr, url);
  }
}

// ─── Файл ──────────────────────────────────────────────────────────────────────

export interface FileMeta {
  hasAudio: boolean;
  durationSec: number | null;
  title: string | null;
  author: string | null;
  publishedOn: Day | null;
  /** Индекс потока с вложенной картинкой (обложка в ID3 и m4a). */
  coverStream: number | null;
}

/** Разбор JSON `ffprobe -show_format -show_streams`. */
export function fileMeta(raw: unknown): FileMeta | null {
  const parsed = v.safeParse(ProbeSchema, raw);
  if (!parsed.success) {
    return null;
  }
  const streams = parsed.output.streams ?? [];
  const format = parsed.output.format ?? {};
  const audio = streams.find((s) => s.codec_type === "audio");
  // Ключи тегов в разных контейнерах в разном регистре (`title` в mp3, `TITLE` в mkv), а в
  // ogg/opus теги живут не в контейнере, а в звуковом потоке.
  const tags = new Map<string, string>();
  for (const source of [format.tags, audio?.tags]) {
    for (const [key, x] of Object.entries(source ?? {})) {
      const name = key.toLowerCase();
      if (!tags.has(name) && x.trim() !== "") {
        tags.set(name, x.trim());
      }
    }
  }
  const duration = Number(format.duration);
  const cover = streams.find(
    (s) => s.codec_type === "video" && s.disposition?.attached_pic === 1,
  );
  const date = /^(\d{4}-\d{2}-\d{2})/.exec(tags.get("date") ?? "");
  return {
    hasAudio: audio !== undefined,
    durationSec: Number.isFinite(duration) && duration > 0 ? duration : null,
    title: tags.get("title")?.slice(0, 400) ?? null,
    author:
      firstFilled([
        tags.get("artist"),
        tags.get("album_artist"),
        tags.get("author"),
      ]) ?? null,
    publishedOn: date?.[1] ?? null,
    coverStream: cover?.index ?? null,
  };
}

export async function probeFile(
  file: string,
  signal: AbortSignal,
): Promise<FileMeta | null> {
  const run = await runTool(
    [config.listen.ffprobe],
    [
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      file,
    ],
    { signal, quietMs: PROBE_MS, collect: true },
  );
  if (run.ended !== "exit" || run.code !== 0) {
    console.error(
      `ffprobe ${file}: ${run.ended} ${String(run.code)} ${run.stderr.slice(-500)}`,
    );
    return null;
  }
  try {
    return fileMeta(JSON.parse(run.stdout));
  } catch {
    return null;
  }
}

/** Opus в WebM, моно, 32 кбит/с, индекс перемотки в начале файла — формат из ФЗ, п. 10. */
export async function convertAudio(
  source: string,
  out: string,
  durationSec: number | null,
  signal: AbortSignal,
  onFraction: (fraction: number) => void,
): Promise<boolean> {
  let reached = -1;
  const run = await runTool(
    [config.listen.ffmpeg],
    [
      "-hide_banner",
      "-nostdin",
      "-y",
      "-loglevel",
      "error",
      "-i",
      source,
      "-map",
      "0:a:0",
      "-vn",
      "-ac",
      "1",
      "-c:a",
      "libopus",
      "-b:a",
      "32k",
      // Без ограничения VBR на музыке и шуме вырастал до ~40 кбит/с — 18 МБ на час вместо 14.
      "-vbr",
      "constrained",
      "-application",
      "voip",
      "-f",
      "webm",
      "-cues_to_front",
      "1",
      "-progress",
      "pipe:1",
      "-nostats",
      out,
    ],
    {
      signal,
      quietMs: QUIET_MS,
      onLine(line) {
        const progress = ffmpegProgress(line);
        if (progress === "end") {
          onFraction(1);
          return true;
        }
        if (progress === null || progress <= reached) {
          return false;
        }
        reached = progress;
        if (durationSec !== null && durationSec > 0) {
          onFraction(Math.min(1, progress / durationSec));
        }
        return true;
      },
    },
  );
  if (run.ended !== "exit" || run.code !== 0) {
    console.error(
      `ffmpeg ${source}: ${run.ended} ${String(run.code)}\n${run.stderr.slice(-2000)}`,
    );
    return false;
  }
  return true;
}

/** Обложка не больше 512 px в JPEG — из картинки или из вложенного потока аудиофайла. */
export async function makeCover(
  input: string,
  stream: number | null,
  out: string,
  signal: AbortSignal,
): Promise<boolean> {
  const run = await runTool(
    [config.listen.ffmpeg],
    [
      "-hide_banner",
      "-nostdin",
      "-y",
      "-loglevel",
      "error",
      "-i",
      input,
      ...(stream === null ? [] : ["-map", `0:${String(stream)}`]),
      "-frames:v",
      "1",
      "-vf",
      "scale='min(512,iw)':'min(512,ih)':force_original_aspect_ratio=decrease",
      "-q:v",
      "3",
      "-update",
      "1",
      out,
    ],
    { signal, quietMs: PROBE_MS },
  );
  if (run.ended !== "exit" || run.code !== 0) {
    console.error(
      `обложка ${input}: ${run.ended} ${String(run.code)} ${run.stderr.slice(-500)}`,
    );
    return false;
  }
  return true;
}

// ─── Детали разбора ────────────────────────────────────────────────────────────

const text = v.nullish(v.string());

const InfoSchema = v.looseObject({
  _type: v.optional(v.string()),
  id: v.optional(v.union([v.string(), v.number()])),
  extractor_key: v.optional(v.string()),
  title: text,
  channel: text,
  uploader: text,
  creator: text,
  artist: text,
  series: text,
  album_artist: text,
  duration: v.nullish(v.number()),
  upload_date: text,
  release_date: text,
  timestamp: v.nullish(v.number()),
  release_timestamp: v.nullish(v.number()),
  webpage_url: text,
  is_live: v.nullish(v.boolean()),
  live_status: text,
});

const Tags = v.optional(v.record(v.string(), v.string()));

const ProbeSchema = v.looseObject({
  streams: v.optional(
    v.array(
      v.looseObject({
        index: v.number(),
        codec_type: v.optional(v.string()),
        disposition: v.optional(
          v.looseObject({ attached_pic: v.optional(v.number()) }),
        ),
        tags: Tags,
      }),
    ),
  ),
  format: v.optional(
    v.looseObject({
      duration: v.optional(v.string()),
      tags: Tags,
    }),
  ),
});

function filled(x: string | null | undefined): string | null {
  const trimmed = x?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

function firstFilled(
  candidates: readonly (string | null | undefined)[],
): string | null {
  for (const candidate of candidates) {
    const x = filled(candidate);
    if (x !== null) {
      return x;
    }
  }
  return null;
}

/** `20220324` → `2022-03-24`. */
function compactDay(x: string | null | undefined): Day | null {
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(x ?? "");
  return match === null ? null : `${match[1]}-${match[2]}-${match[3]}`;
}

function timestampDay(x: number | null | undefined): Day | null {
  if (x == null || !Number.isFinite(x)) {
    return null;
  }
  return new Date(x * 1000).toISOString().slice(0, 10);
}
