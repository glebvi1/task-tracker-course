import {
  createReadStream,
  createWriteStream,
  constants as fsConstants,
} from "node:fs";
import { open } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import type { FastifyInstance } from "fastify";
import * as v from "valibot";

import {
  type Episode,
  LINK_MESSAGES,
  type Library,
  linkVerdict,
  MAX_UPLOAD_BYTES,
  type Pulse,
  SPEEDS,
  UPLOAD_PART_BYTES,
} from "#src/domain/listen.ts";
import { InstantSchema } from "#src/domain/model.ts";
import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { voiceConfigured } from "#src/server/voice/deepgram.ts";

import { LISTEN_ERRORS } from "./errors.ts";
import {
  audioFile,
  coverFile,
  fileSize,
  removeFiles,
  roomFor,
  uploadFile,
} from "./files.ts";
import { byteRange, chunkSpan, settledAt, titleFromFileName } from "./rules.ts";
import { listenStore } from "./store.ts";
import { cancelListenJob, kickListenWorker } from "./worker.ts";

// HTTP раздела «Слушать». Всё — только после входа: аудио личное, как и весь трекер. Ответы в
// общем конверте `{ ok, result }`, кроме байтов аудио и обложки. Тексты `HttpError` видит
// пользователь, поэтому они человеческие.
//
// Метки времени с устройства (`at`, `updatedAt`) — ключи last-write-wins. Сервер их не
// заменяет своими, а только прижимает к «сейчас», если часы устройства ушли далеко в будущее.

/** Запас над частью загрузки: клиент режет файл ровно по `UPLOAD_PART_BYTES`, лишнее — ошибка. */
const PART_LIMIT = UPLOAD_PART_BYTES + 64 * 1024;

/**
 * Аудио и куски неизменяемы: версия файла живёт в адресе (`?r=`) или меняется вместе с
 * выпуском, поэтому устройство может кэшировать их без перепроверки.
 */
const IMMUTABLE = "private, max-age=31536000, immutable";

const MSG = {
  noRoom: "На сервере кончается место",
  tooBig: "Файл больше 5 ГБ",
  notFound: "выпуск не найден",
  noAudio: "аудио нет",
  noUpload: "загрузка не найдена",
  offset: "смещение не совпадает",
  partTooBig: "часть загрузки слишком большая",
  pastEnd: "часть выходит за размер файла",
  busy: "эта загрузка уже идёт",
  idTaken: "выпуск с таким id уже есть",
  removed: "Выпуск удалён — добавьте его заново",
} as const;

const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const IdParams = v.object({ id: Id });
const At = v.pipe(v.string(), InstantSchema);

const AddLinkBody = v.object({
  id: Id,
  url: v.pipe(v.string(), v.maxLength(4096)),
});

const UploadBody = v.object({
  id: Id,
  fileName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(1000)),
  size: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
});

const OffsetQuery = v.object({
  offset: v.pipe(
    v.string(),
    v.regex(/^\d+$/),
    v.transform(Number),
    v.safeInteger(),
  ),
});

const RenameBody = v.object({
  title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(400)),
});

const Seconds = v.pipe(v.number(), v.finite(), v.minValue(0));

const PositionBody = v.object({
  positionSec: Seconds,
  listened: v.boolean(),
  at: At,
});

const TakeawayBody = v.object({
  episodeId: Id,
  text: v.string(),
  timecodeSec: v.nullable(Seconds),
  createdAt: At,
  updatedAt: At,
});

const AtQuery = v.object({ at: At });

const SpeedBody = v.object({
  speed: v.picklist(SPEEDS),
  at: At,
});

const PlaybackBody = v.object({
  deviceId: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  episodeId: Id,
  at: At,
});

const PulseQuery = v.object({ since: v.optional(At) });

const ChunkParams = v.object({
  id: Id,
  n: v.pipe(v.string(), v.regex(/^\d{1,7}$/), v.transform(Number)),
});

const RevQuery = v.object({ r: v.optional(v.string()) });

/** Загрузки, в которые сейчас пишется часть: две записи в один файл перемешали бы байты. */
const writing = new Set<string>();

export function registerListenRoutes(app: FastifyInstance): void {
  // Тело части загрузки отдаётся обработчику потоком, мимо общего `bodyLimit` в 2 МБ:
  // для потокового парсера Fastify лимит не применяет, и его держит сам маршрут.
  app.addContentTypeParser(
    "application/octet-stream",
    function untouched(_req, _payload, done) {
      // Поток не читается здесь: обработчик сам пишет `req.raw` на диск.
      done(null, undefined);
    },
  );

  // ── Состояние ────────────────────────────────────────────────────────────────

  app.get("/api/listen/library", async (req, reply) => {
    await requireAuth(req);
    const [episodes, takeaways, settings, playback, serverBytes, roomy] =
      await Promise.all([
        listenStore.episodes(),
        listenStore.takeaways(),
        listenStore.settings(),
        listenStore.playback(),
        listenStore.serverBytes(),
        roomFor(0),
      ]);
    const library: Library = {
      episodes,
      takeaways,
      speed: settings.speed,
      speedAt: settings.speedAt,
      serverBytes,
      diskLow: !roomy,
      voice: voiceConfigured(),
      playback,
      now: new Date().toISOString(),
    };
    return reply.send({ ok: true, result: library });
  });

  app.get("/api/listen/pulse", async (req, reply) => {
    await requireAuth(req);
    const { since } = v.parse(PulseQuery, req.query);
    const now = new Date();
    const [playback, positions] = await Promise.all([
      listenStore.playback(),
      listenStore.positions(since === undefined ? null : settledAt(since, now)),
    ]);
    const pulse: Pulse = { playback, positions, now: now.toISOString() };
    return reply.send({ ok: true, result: pulse });
  });

  // ── Добавление ───────────────────────────────────────────────────────────────

  app.post("/api/listen/episodes", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(AddLinkBody, req.body);
    const verdict = linkVerdict(body.url);
    if (verdict.kind !== "single") {
      throw new HttpError(422, LINK_MESSAGES[verdict.kind]);
    }
    const outcome = await listenStore.addLink({
      id: body.id,
      url: verdict.url,
      // Ссылка без видимого id сравнивается сама с собой: та же ссылка — тот же выпуск, а
      // дубль в другой форме узнает воркер по ключу от `yt-dlp`.
      linkKey: verdict.key ?? `url:${verdict.url}`,
      roomy: await roomFor(0),
    });
    if (outcome.kind === "no-room") {
      throw new HttpError(507, MSG.noRoom);
    }
    if (outcome.kind === "created" || outcome.kind === "restored") {
      kickListenWorker();
    }
    return reply.send({
      ok: true,
      result: {
        episode: await episodeOrFail(outcome.id),
        duplicate: outcome.kind === "duplicate",
        restored: outcome.kind === "restored",
      },
    });
  });

  app.post("/api/listen/uploads", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(UploadBody, req.body);
    if (body.size > MAX_UPLOAD_BYTES) {
      throw new HttpError(413, MSG.tooBig);
    }
    const outcome = await listenStore.startUpload({
      id: body.id,
      fileName: body.fileName,
      size: body.size,
      title: titleFromFileName(body.fileName),
      roomy: await roomFor(body.size),
    });
    switch (outcome) {
      case "no-room":
        throw new HttpError(507, MSG.noRoom);
      case "taken":
      case "other-file":
        throw new HttpError(409, MSG.idTaken);
      case "created":
      case "reattached":
        // Файл от прежней попытки с тем же id начинал бы новую загрузку с чужого хвоста.
        await removeFiles(uploadFile(body.id));
        break;
      case "resumed":
        break;
    }
    return reply.send({
      ok: true,
      result: { episode: await episodeOrFail(body.id) },
    });
  });

  app.get("/api/listen/uploads/:id", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(IdParams, req.params);
    const upload = await listenStore.upload(id);
    if (upload === null) {
      throw new HttpError(404, MSG.noUpload);
    }
    return reply.send({
      ok: true,
      result: { received: upload.received, size: upload.size },
    });
  });

  app.put("/api/listen/uploads/:id", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(IdParams, req.params);
    const { offset } = v.parse(OffsetQuery, req.query);
    const declared = Number(req.headers["content-length"] ?? "0");
    if (declared > PART_LIMIT) {
      throw new HttpError(413, MSG.partTooBig);
    }
    if (req.headers["content-type"] !== "application/octet-stream") {
      throw new HttpError(415, "нужно тело application/octet-stream");
    }
    if (writing.has(id)) {
      throw new HttpError(409, MSG.busy);
    }
    writing.add(id);
    try {
      const upload = await listenStore.upload(id);
      if (upload === null) {
        throw new HttpError(404, MSG.noUpload);
      }
      if (upload.status !== "uploading") {
        // Повтор последней части после обрыва ответа: файл уже целиком на сервере.
        if (offset === upload.size) {
          return await reply.send(
            await uploadState(id, upload.size, upload.size),
          );
        }
        throw new HttpError(409, MSG.offset);
      }
      if (offset !== upload.received) {
        throw new HttpError(409, MSG.offset);
      }
      const written = await writePart(
        uploadFile(id),
        req.raw,
        upload.received,
        upload.size,
      );
      const received = upload.received + written;
      const status = await listenStore.setReceived(id, received);
      if (status === null) {
        await removeFiles(uploadFile(id));
        throw new HttpError(404, MSG.noUpload);
      }
      if (status === "queued") {
        kickListenWorker();
      }
      return await reply.send(await uploadState(id, received, upload.size));
    } finally {
      writing.delete(id);
    }
  });

  // ── Выпуск ───────────────────────────────────────────────────────────────────

  app.patch("/api/listen/episodes/:id", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(IdParams, req.params);
    const { title } = v.parse(RenameBody, req.body);
    if (!(await listenStore.rename(id, title))) {
      throw new HttpError(404, MSG.notFound);
    }
    return reply.send({ ok: true, result: await episodeOrFail(id) });
  });

  app.post("/api/listen/episodes/:id/retry", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(IdParams, req.params);
    const upload = await listenStore.upload(id);
    const sourceReady =
      upload !== null &&
      upload.received === upload.size &&
      (await fileSize(uploadFile(id))) === upload.size;
    const outcome = await listenStore.retry(id, {
      sourceReady,
      roomy: await roomFor(0),
    });
    switch (outcome) {
      case "not-found":
        throw new HttpError(404, MSG.notFound);
      case "removed":
        throw new HttpError(409, MSG.removed);
      case "no-source":
        throw new HttpError(409, LISTEN_ERRORS.reupload);
      case "no-room":
        throw new HttpError(507, MSG.noRoom);
      case "queued":
        kickListenWorker();
        break;
      case "unchanged":
        break;
    }
    return reply.send({ ok: true, result: await episodeOrFail(id) });
  });

  app.delete("/api/listen/episodes/:id", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(IdParams, req.params);
    // Сначала база, потом процессы: иначе воркер успел бы снова взять ещё `processing` выпуск.
    const outcome = await listenStore.remove(id);
    if (outcome === null) {
      throw new HttpError(404, MSG.notFound);
    }
    cancelListenJob(id);
    await removeFiles(
      uploadFile(id),
      ...(outcome.audioRev === null ? [] : [audioFile(id, outcome.audioRev)]),
      ...(outcome.coverRev === null ? [] : [coverFile(id, outcome.coverRev)]),
    );
    return reply.send({ ok: true, result: { removed: outcome.removed } });
  });

  app.put("/api/listen/episodes/:id/position", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(IdParams, req.params);
    const body = v.parse(PositionBody, req.body);
    const found = await listenStore.savePosition(id, {
      // Точность — секунда (ФЗ, п. 6): дробь с устройства только плодила бы «разные» позиции.
      positionSec: Math.floor(body.positionSec),
      listened: body.listened,
      at: settledAt(body.at, new Date()),
    });
    if (!found) {
      throw new HttpError(404, MSG.notFound);
    }
    return reply.send({ ok: true, result: await episodeOrFail(id) });
  });

  // ── Выводы ───────────────────────────────────────────────────────────────────

  app.put("/api/listen/takeaways/:id", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(IdParams, req.params);
    const body = v.parse(TakeawayBody, req.body);
    const now = new Date();
    const outcome = await listenStore.saveTakeaway({
      id,
      episodeId: body.episodeId,
      text: body.text,
      timecodeSec: body.timecodeSec,
      createdAt: settledAt(body.createdAt, now),
      updatedAt: settledAt(body.updatedAt, now),
    });
    if (outcome.kind === "no-episode") {
      throw new HttpError(404, MSG.notFound);
    }
    await dropCover(outcome.purged);
    return reply.send({ ok: true, result: { takeaway: outcome.takeaway } });
  });

  app.delete("/api/listen/takeaways/:id", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(IdParams, req.params);
    const { at } = v.parse(AtQuery, req.query);
    const purged = await listenStore.deleteTakeaway(
      id,
      settledAt(at, new Date()),
    );
    await dropCover(purged);
    return reply.send({ ok: true, result: null });
  });

  // ── Настройки и воспроизведение ──────────────────────────────────────────────

  app.put("/api/listen/settings", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(SpeedBody, req.body);
    const saved = await listenStore.saveSpeed(
      body.speed,
      settledAt(body.at, new Date()),
    );
    return reply.send({ ok: true, result: saved });
  });

  app.post("/api/listen/playback", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(PlaybackBody, req.body);
    const playback = await listenStore.savePlayback({
      deviceId: body.deviceId,
      episodeId: body.episodeId,
      // Метка захвата — часы сервера, а не устройства: «кто запустил позже» сравнивается между
      // телефоном и компьютером, и отставшие часы одного из них иначе решали бы спор.
      at: new Date().toISOString(),
    });
    return reply.send({ ok: true, result: playback });
  });

  // ── Байты ────────────────────────────────────────────────────────────────────

  app.get("/api/listen/:id/audio", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(IdParams, req.params);
    const file = await readyAudio(id);
    const range = byteRange(req.headers.range, file.size);
    reply
      .header("Accept-Ranges", "bytes")
      .header("Cache-Control", IMMUTABLE)
      .type("audio/webm");
    switch (range.kind) {
      case "unsatisfiable":
        return reply
          .code(416)
          .header("Content-Range", `bytes */${String(file.size)}`)
          .send();
      case "full":
        return reply
          .header("Content-Length", String(file.size))
          .send(createReadStream(file.path));
      case "partial":
        return reply
          .code(206)
          .header(
            "Content-Range",
            `bytes ${String(range.start)}-${String(range.end)}/${String(file.size)}`,
          )
          .header("Content-Length", String(range.end - range.start + 1))
          .send(
            createReadStream(file.path, { start: range.start, end: range.end }),
          );
    }
  });

  app.get("/api/listen/:id/audio/:n", async (req, reply) => {
    await requireAuth(req);
    const { id, n } = v.parse(ChunkParams, req.params);
    const { r } = v.parse(RevQuery, req.query);
    const file = await readyAudio(id);
    const span = chunkSpan(n, file.size);
    // Чужая версия — это куски другого файла: отдать их значило бы склеить на устройстве
    // звук из двух разных обработок.
    if (r !== file.rev || span === null) {
      throw new HttpError(404, MSG.noAudio);
    }
    return reply
      .header("Cache-Control", IMMUTABLE)
      .header("Content-Length", String(span.end - span.start + 1))
      .type("application/octet-stream")
      .send(createReadStream(file.path, { start: span.start, end: span.end }));
  });

  app.get("/api/listen/:id/cover", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(IdParams, req.params);
    const { r } = v.parse(RevQuery, req.query);
    const rev = await listenStore.coverRev(id);
    const path = rev === null ? null : coverFile(id, rev);
    const size = path === null ? null : await fileSize(path);
    if (rev === null || path === null || size === null || r !== rev) {
      throw new HttpError(404, "обложки нет");
    }
    return reply
      .header("Cache-Control", IMMUTABLE)
      .header("Content-Length", String(size))
      .type("image/jpeg")
      .send(createReadStream(path));
  });
}

async function episodeOrFail(id: string): Promise<Episode> {
  const episode = await listenStore.episode(id);
  if (episode === null) {
    throw new HttpError(404, MSG.notFound);
  }
  return episode;
}

async function uploadState(
  id: string,
  received: number,
  size: number,
): Promise<{
  ok: true;
  result: { received: number; size: number; episode: Episode };
}> {
  return {
    ok: true,
    result: { received, size, episode: await episodeOrFail(id) },
  };
}

async function readyAudio(
  id: string,
): Promise<{ path: string; size: number; rev: string }> {
  const audio = await listenStore.audio(id);
  const path = audio === null ? null : audioFile(id, audio.rev);
  const size = path === null ? null : await fileSize(path);
  if (audio === null || path === null || size === null) {
    throw new HttpError(404, MSG.noAudio);
  }
  return { path, size, rev: audio.rev };
}

async function dropCover(
  purged: { id: string; coverRev: string | null } | null,
): Promise<void> {
  if (purged?.coverRev != null) {
    await removeFiles(coverFile(purged.id, purged.coverRev));
  }
}

/**
 * Пишет часть в файл с позиции `received`. Хвост прерванной прошлой части отрезается: до
 * `received` данные подтверждены базой, после — нет. Лимит части и размер файла проверяются
 * по фактическим байтам, а не по заголовку: `Content-Length` может и не прийти.
 */
async function writePart(
  file: string,
  body: NodeJS.ReadableStream,
  received: number,
  size: number,
): Promise<number> {
  // Чтение-запись с созданием: файл первой части появляется, существующий не обнуляется. Не
  // `a+` — на Windows файл, открытый на дозапись, обрезать нельзя (EPERM на `ftruncate`).
  const handle = await open(file, fsConstants.O_RDWR | fsConstants.O_CREAT);
  try {
    await handle.truncate(received);
  } finally {
    await handle.close();
  }
  let written = 0;
  // Лишние байты дочитываются вхолостую, а не обрывают поток ошибкой: оборванный запрос
  // Fastify уже не может получить ответ, и клиент ждал бы его до таймаута вместо 413/400.
  const refused: { error: HttpError | null } = { error: null };
  try {
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        if (refused.error !== null) {
          callback();
          return;
        }
        if (written + chunk.length > PART_LIMIT) {
          refused.error = new HttpError(413, MSG.partTooBig);
          callback();
          return;
        }
        if (received + written + chunk.length > size) {
          refused.error = new HttpError(400, MSG.pastEnd);
          callback();
          return;
        }
        written += chunk.length;
        callback(null, chunk);
      },
    });
    // Поток сам закрывает файл: `pipeline` ждёт его `close`, и поток с `autoClose: false`
    // подвешивал бы запрос навсегда.
    await pipeline(
      body,
      counter,
      createWriteStream(file, { flags: "r+", start: received }),
    );
    if (refused.error !== null) {
      // Записанное до отказа не засчитывается: следующая попытка отрежет его по `received`.
      throw refused.error;
    }
  } catch (e: unknown) {
    // Недописанная часть не засчитывается: следующая попытка отрежет её по `received`.
    if (e instanceof HttpError) {
      throw e;
    }
    console.error("часть загрузки оборвалась:", e);
    throw new HttpError(400, "часть загрузки оборвалась");
  }
  return written;
}
