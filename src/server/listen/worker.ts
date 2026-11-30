import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  rename,
  stat,
} from "node:fs/promises";
import path from "node:path";

import { chunkCount, MAX_EPISODE_SECONDS } from "#src/domain/listen.ts";
import { config } from "#src/server/config.ts";
import { errorText } from "#src/server/result.ts";

import { LISTEN_ERRORS } from "./errors.ts";
import {
  audioFile,
  coverFile,
  fileSize,
  listenSubdir,
  newRev,
  prepareListenDirs,
  removeFiles,
  uploadFile,
  workDir,
} from "./files.ts";
import {
  convertAudio,
  downloadLink,
  type FileMeta,
  makeCover,
  probeFile,
  probeLink,
} from "./media.ts";
import { type ListenJob, listenStore } from "./store.ts";
import { runTool } from "./tool.ts";

// Воркер обработки выпусков: очередь — сама таблица выпусков, берётся строго один выпуск за
// раз. Живёт в процессе сервера, а не отдельным сервисом: пользователь один, выпуски приходят
// единицами в день, и второй контейнер с общим томом стоил бы дороже, чем экономил.
//
// Пинок при добавлении даёт мгновенный старт, опрос раз в несколько секунд — страховку: пинок
// теряется, если выпуск встал в очередь в другом процессе (живая проверка, будущая реплика).

const POLL_MS = 5_000;
const SWEEP_MS = 60 * 60_000;
const UPDATE_MS = 24 * 60 * 60_000;
/** Брошенная загрузка и исходник упавшей обработки живут сутки. */
const ABANDON_MS = 24 * 60 * 60_000;
/** Файл без ссылки из базы моложе часа может быть ещё не записан в базу — не трогаем. */
const ORPHAN_AGE_MS = 60 * 60_000;
/** Прогресс в базу не чаще раза в секунду: библиотеку опрашивают, а не слушают поток. */
const PROGRESS_MS = 1_000;

interface Current {
  id: string;
  controller: AbortController;
}

const state: {
  started: boolean;
  stopping: boolean;
  current: Current | null;
  wake: (() => void) | null;
} = { started: false, stopping: false, current: null, wake: null };

/** Запускает воркер и возвращает синхронную остановку для обработчика сигнала. */
export function startListenWorker(): () => void {
  if (state.started) {
    return stopListenWorker;
  }
  state.started = true;
  state.stopping = false;

  void loop();
  const sweeper = setInterval(function sweepTick() {
    void sweep();
  }, SWEEP_MS);
  const updater = config.listen.ytdlpUpdate
    ? setInterval(function updateTick() {
        void updateYtdlp();
      }, UPDATE_MS)
    : null;
  timers.push(sweeper, ...(updater === null ? [] : [updater]));
  return stopListenWorker;
}

const timers: NodeJS.Timeout[] = [];

/**
 * Остановка на SIGTERM. Дочерние процессы убиваются сразу (иначе `yt-dlp` в своей группе
 * процессов пережил бы контейнер), а выпуск остаётся `processing` и после старта
 * подхватывается первым.
 */
export function stopListenWorker(): void {
  state.stopping = true;
  state.started = false;
  for (const timer of timers.splice(0)) {
    clearInterval(timer);
  }
  state.current?.controller.abort();
  state.wake?.();
}

/** Новый выпуск в очереди: не ждать очередного опроса. Без запущенного воркера — ничего. */
export function kickListenWorker(): void {
  state.wake?.();
}

/**
 * Выпуск удалили посреди обработки: убить его процессы. Состояние в базе к этому моменту уже
 * записано удалением, поэтому воркер ничего в неё не пишет и просто берёт следующий.
 */
export function cancelListenJob(id: string): void {
  if (state.current?.id === id) {
    state.current.controller.abort();
  }
}

async function loop(): Promise<void> {
  try {
    await prepareListenDirs();
    if (config.listen.ytdlpUpdate) {
      await updateYtdlp();
    }
    await sweep();
  } catch (e: unknown) {
    console.error("воркер «Слушать»: подготовка не удалась:", errorText(e));
  }

  while (!state.stopping) {
    let job: ListenJob | null = null;
    try {
      job = await listenStore.claimNext();
    } catch (e: unknown) {
      console.error("воркер «Слушать»: очередь недоступна:", errorText(e));
    }
    if (job === null) {
      await idle();
      continue;
    }
    const controller = new AbortController();
    state.current = { id: job.id, controller };
    try {
      await processJob(job, controller.signal);
    } catch (e: unknown) {
      console.error(`воркер «Слушать»: выпуск ${job.id} упал:`, e);
      if (!controller.signal.aborted) {
        await listenStore
          .fail(job.id, failureFor(job))
          .catch(function ignore() {
            // База недоступна — выпуск останется `processing` и будет подхвачен снова.
          });
      }
    } finally {
      state.current = null;
      await removeFiles(workDir(job.id)).catch(function ignore() {
        // Уборка каталога не повод останавливать очередь: сироты подберёт `sweep`.
      });
    }
  }
}

function idle(): Promise<void> {
  return new Promise(function waiting(resolve) {
    const timer = setTimeout(done, POLL_MS);
    function done(): void {
      clearTimeout(timer);
      state.wake = null;
      resolve();
    }
    state.wake = done;
  });
}

function failureFor(job: ListenJob): string {
  return job.origin === "file" ? LISTEN_ERRORS.file : LISTEN_ERRORS.generic;
}

// ─── Обработка ─────────────────────────────────────────────────────────────────

async function processJob(job: ListenJob, signal: AbortSignal): Promise<void> {
  const work = workDir(job.id);
  // Прерванная рестартом обработка оставила полускачанное: начинаем с чистого каталога,
  // `yt-dlp` с чужим `.part` мог бы и дописать, и испортить файл.
  await removeFiles(work);
  await mkdir(work, { recursive: true });

  const progress = progressWriter(job.id);
  const outcome =
    job.origin === "link"
      ? await linkAudio(job, work, signal, progress)
      : await fileAudio(job, signal, progress);
  if (signal.aborted || state.stopping) {
    return;
  }
  if (outcome.kind === "failed") {
    await listenStore.fail(job.id, outcome.message);
    return;
  }
  if (outcome.kind === "settled") {
    return;
  }
  await publish(job, work, outcome, signal, progress);
}

type Extracted =
  | { kind: "failed"; message: string }
  /** Выпуск ушёл сам: дубль, восстановленный оригинал или удалён по ходу. */
  | { kind: "settled" }
  | {
      kind: "source";
      source: string;
      meta: FileMeta;
      /** Готовая картинка обложки или `null` — тогда ищется вложенная в исходнике. */
      thumbnail: string | null;
    };

type Progress = (percent: number) => void;

async function linkAudio(
  job: ListenJob,
  work: string,
  signal: AbortSignal,
  progress: Progress,
): Promise<Extracted> {
  const url = job.sourceUrl;
  if (url === null) {
    return { kind: "failed", message: LISTEN_ERRORS.generic };
  }
  const probed = await probeLink(url, work, signal);
  if (!probed.ok) {
    return { kind: "failed", message: probed.error };
  }
  const { info, infoPath } = probed.value;
  switch (info.kind) {
    case "collection":
      return { kind: "failed", message: LISTEN_ERRORS.collection };
    case "live":
      return { kind: "failed", message: LISTEN_ERRORS.live };
    case "too-long":
      return { kind: "failed", message: LISTEN_ERRORS.tooLong };
    case "empty":
      return { kind: "failed", message: LISTEN_ERRORS.empty };
    case "unreadable":
      return { kind: "failed", message: LISTEN_ERRORS.generic };
    case "single":
      break;
  }

  if (info.mediaKey !== null) {
    const claim = await listenStore.claimMedia(job.id, info.mediaKey);
    if (claim === "restored") {
      kickListenWorker();
    }
    if (claim !== "own") {
      return { kind: "settled" };
    }
  }
  await listenStore.describe(job.id, {
    title: info.title,
    author: info.author,
    durationSec: info.durationSec,
    publishedOn: info.publishedOn,
    sourceUrl: info.sourceUrl,
  });

  const downloaded = await downloadLink(
    url,
    infoPath,
    work,
    signal,
    function onFraction(fraction) {
      progress(fraction * 60);
    },
  );
  if (!downloaded.ok) {
    return { kind: "failed", message: downloaded.error };
  }
  const meta = await probeFile(downloaded.value.source, signal);
  if (meta === null) {
    return { kind: "failed", message: LISTEN_ERRORS.generic };
  }
  if (!meta.hasAudio) {
    return { kind: "failed", message: LISTEN_ERRORS.silentLink };
  }
  // У прямого mp3, Apple и эфира `yt-dlp` длительности не знает — лимит проверяется по файлу.
  if (meta.durationSec !== null && meta.durationSec > MAX_EPISODE_SECONDS) {
    return { kind: "failed", message: LISTEN_ERRORS.tooLong };
  }
  // Названия и автора из тегов добираем только там, где источник их не дал: у `Generic`
  // для mp3 «название» — имя файла, а в тегах ID3 лежит настоящее.
  const generic = info.extractor.toLowerCase() === "generic";
  await listenStore.describe(job.id, {
    title: generic ? meta.title : null,
    author: info.author === null ? meta.author : null,
    durationSec: info.durationSec === null ? meta.durationSec : null,
    publishedOn: info.publishedOn === null ? meta.publishedOn : null,
    sourceUrl: null,
  });
  return {
    kind: "source",
    source: downloaded.value.source,
    meta,
    thumbnail: downloaded.value.thumbnail,
  };
}

async function fileAudio(
  job: ListenJob,
  signal: AbortSignal,
  progress: Progress,
): Promise<Extracted> {
  const source = uploadFile(job.id);
  const upload = await listenStore.upload(job.id);
  const size = await fileSize(source);
  if (upload === null || size === null || size < upload.size) {
    return { kind: "failed", message: LISTEN_ERRORS.reupload };
  }
  const meta = await probeFile(source, signal);
  if (meta === null) {
    return { kind: "failed", message: LISTEN_ERRORS.file };
  }
  if (!meta.hasAudio) {
    return { kind: "failed", message: LISTEN_ERRORS.silent };
  }
  if (meta.durationSec !== null && meta.durationSec > MAX_EPISODE_SECONDS) {
    return { kind: "failed", message: LISTEN_ERRORS.tooLong };
  }
  await listenStore.describe(job.id, {
    title: meta.title,
    author: meta.author,
    durationSec: meta.durationSec,
    publishedOn: meta.publishedOn,
    sourceUrl: null,
  });
  progress(5);
  return { kind: "source", source, meta, thumbnail: null };
}

/** Общая вторая половина: обложка, конвертация, проверка результата и выкладка файлов. */
async function publish(
  job: ListenJob,
  work: string,
  extracted: Extract<Extracted, { kind: "source" }>,
  signal: AbortSignal,
  progress: Progress,
): Promise<void> {
  const { source, meta, thumbnail } = extracted;
  const coverDraft = path.join(work, "cover-out.jpg");
  const coverMade =
    thumbnail !== null
      ? await makeCover(thumbnail, null, coverDraft, signal)
      : meta.coverStream !== null &&
        (await makeCover(source, meta.coverStream, coverDraft, signal));
  if (signal.aborted) {
    return;
  }

  const base = job.origin === "link" ? 60 : 5;
  const audioDraft = path.join(work, "audio-out.webm");
  const converted = await convertAudio(
    source,
    audioDraft,
    meta.durationSec,
    signal,
    function onFraction(fraction) {
      progress(base + fraction * (99 - base));
    },
  );
  if (cancelled(signal)) {
    return;
  }
  if (!converted) {
    await listenStore.fail(job.id, failureFor(job));
    return;
  }
  const result = await probeFile(audioDraft, signal);
  const audioBytes = await fileSize(audioDraft);
  if (
    result === null ||
    !result.hasAudio ||
    audioBytes === null ||
    audioBytes === 0
  ) {
    await listenStore.fail(job.id, failureFor(job));
    return;
  }
  if (result.durationSec !== null && result.durationSec > MAX_EPISODE_SECONDS) {
    await listenStore.fail(job.id, LISTEN_ERRORS.tooLong);
    return;
  }

  const audioRev = newRev();
  const coverRev = newRev();
  const finalAudio = audioFile(job.id, audioRev);
  const finalCover = coverFile(job.id, coverRev);
  await rename(audioDraft, finalAudio);
  const coverBytes = coverMade ? await fileSize(coverDraft) : null;
  if (coverBytes !== null) {
    await rename(coverDraft, finalCover);
  }

  const finished = await listenStore.finish(job.id, {
    audioRev,
    audioBytes,
    chunks: chunkCount(audioBytes),
    durationSec: result.durationSec,
    cover: coverBytes === null ? null : { rev: coverRev, bytes: coverBytes },
  });
  if (!finished.applied) {
    // Выпуск удалили, пока шла конвертация: новые файлы никому не нужны.
    await removeFiles(finalAudio, finalCover);
    return;
  }
  const stale = [
    ...(finished.oldAudioRev === null
      ? []
      : [audioFile(job.id, finished.oldAudioRev)]),
    ...(finished.oldCoverRev === null
      ? []
      : [coverFile(job.id, finished.oldCoverRev)]),
    ...(job.origin === "file" ? [uploadFile(job.id)] : []),
  ];
  await removeFiles(...stale);
}

/**
 * Отмена читается функцией, а не полем напрямую: сигнал меняется между `await`, а TypeScript
 * после первой проверки считает `signal.aborted` навсегда ложным.
 */
function cancelled(signal: AbortSignal): boolean {
  return signal.aborted;
}

function progressWriter(id: string): Progress {
  let lastAt = 0;
  let lastPercent = -1;
  return function progress(raw) {
    const percent = Math.max(0, Math.min(99, Math.floor(raw)));
    const at = Date.now();
    if (percent <= lastPercent || at - lastAt < PROGRESS_MS) {
      return;
    }
    lastAt = at;
    lastPercent = percent;
    void listenStore.progress(id, percent).catch(function ignore() {
      // Пропущенный процент не стоит обработки: следующий придёт через секунду.
    });
  };
}

// ─── Уборка ────────────────────────────────────────────────────────────────────

/**
 * Периодическая уборка: брошенные загрузки, исходники упавших обработок старше суток и файлы,
 * на которые база больше не ссылается (падение между записью файла и базы, удаление посреди
 * обработки).
 */
async function sweep(): Promise<void> {
  try {
    const before = new Date(Date.now() - ABANDON_MS).toISOString();
    for (const dropped of await listenStore.abandonUploads(before)) {
      await removeFiles(
        uploadFile(dropped.id),
        ...(dropped.coverRev === null
          ? []
          : [coverFile(dropped.id, dropped.coverRev)]),
      );
    }
    // Надгробие ждёт опоздавший вывод с устройства, которое было без сети, — месяца хватит.
    const tombstones = new Date(
      Date.now() - 30 * 24 * 60 * 60 * 1000,
    ).toISOString();
    for (const dropped of await listenStore.purgeTombstones(tombstones)) {
      if (dropped.coverRev !== null) {
        await removeFiles(coverFile(dropped.id, dropped.coverRev));
      }
    }
    for (const id of await listenStore.dropFailedSources(before)) {
      await removeFiles(uploadFile(id));
    }
    await sweepOrphans();
  } catch (e: unknown) {
    console.error("воркер «Слушать»: уборка не удалась:", errorText(e));
  }
}

async function sweepOrphans(): Promise<void> {
  const refs = await listenStore.fileRefs();
  const current = state.current?.id ?? null;
  const groups = [
    {
      dir: listenSubdir("audio"),
      keep: (name: string) => refs.audio.has(name),
    },
    {
      dir: listenSubdir("covers"),
      keep: (name: string) => refs.covers.has(name),
    },
    {
      dir: listenSubdir("uploads"),
      keep: (name: string) => refs.uploads.has(name),
    },
    {
      dir: listenSubdir("work"),
      keep: (name: string) => name === current || refs.processing.has(name),
    },
  ];
  const cutoff = Date.now() - ORPHAN_AGE_MS;
  for (const group of groups) {
    for (const name of await readdir(group.dir)) {
      if (group.keep(name)) {
        continue;
      }
      const file = path.join(group.dir, name);
      const info = await stat(file).catch(function missing() {
        return null;
      });
      if (info !== null && info.mtimeMs < cutoff) {
        await removeFiles(file);
      }
    }
  }
}

// ─── Обновление yt-dlp ─────────────────────────────────────────────────────────

/**
 * Копия `yt-dlp` в томе и её суточное самообновление. Образ пересобирается редко, а YouTube
 * ломает `yt-dlp` регулярно: без этого исправленный релиз доезжал бы до прода только со
 * следующей выкладкой. Копия нужна потому, что бинарь в слое образа при пересоздании
 * контейнера откатывался бы к старой версии.
 */
async function updateYtdlp(): Promise<void> {
  const bin = config.listen.ytdlp.at(0);
  if (bin === undefined) {
    return;
  }
  try {
    if ((await fileSize(bin)) === null) {
      await mkdir(path.dirname(bin), { recursive: true });
      await copyFile(config.listen.ytdlpImage, bin);
      await chmod(bin, 0o755);
      console.log(`yt-dlp скопирован в ${bin}`);
    }
    const run = await runTool(config.listen.ytdlp, ["-U"], {
      signal: new AbortController().signal,
      quietMs: 5 * 60_000,
      collect: true,
    });
    const summary =
      `${run.stdout}\n${run.stderr}`.trim().split(/\r?\n/).at(-1) ?? "";
    if (run.code === 0) {
      console.log(`yt-dlp -U: ${summary}`);
    } else {
      console.error(
        `yt-dlp -U не удался (${run.ended} ${String(run.code)}): ${summary}`,
      );
    }
  } catch (e: unknown) {
    console.error("yt-dlp: обновление не удалось:", errorText(e));
  }
}
