import { mkdtemp, readFile, rm, statfs, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { Episode, Library, Pulse, Takeaway } from "#src/domain/listen.ts";
import { CHUNK_BYTES } from "#src/domain/listen.ts";

// HTTP раздела «Слушать» на живом Postgres и настоящем диске: хранилище, правила LWW и файлы
// вместе. Воркер не запускается — выпуски остаются в очереди, а готовое аудио подкладывается
// руками. Гейт по `DATABASE_URL`, как у `db.integration.test.ts`. Запуск:
//   DATABASE_URL=postgres://tracker:tracker@localhost:5437/tracker_listen_test \
//     node ../../node_modules/vitest/vitest.mjs run --no-file-parallelism listen/routes.integration
// eslint-disable-next-line n/no-process-env -- гейт интеграционного теста: без БД пропускаем
const DB_URL = process.env.DATABASE_URL;

const GB = 1024 ** 3;

// Порог свободного места выставляется так, чтобы ссылка проходила, а файл на 5 ГБ — нет: так 507
// проверяется на настоящем `statfs`, а не на заглушке. Замер до сбора тестов — от него зависит skipIf.
const FREE_BYTES = await freeSpace();

describe.skipIf(!DB_URL)("раздел «Слушать» на Postgres", () => {
  let app: FastifyInstance;
  let cookie = "";
  let dir = "";
  let db: pg.Pool;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "tracker-listen-test-"));
    vi.stubEnv("LISTEN_DIR", dir);
    vi.stubEnv(
      "LISTEN_MIN_FREE_GB",
      String(Math.max(1, (FREE_BYTES - 2 * GB) / GB)),
    );

    const { initDb } = await import("#src/server/db.ts");
    const { initListenDb } = await import("#src/server/listen/store.ts");
    const { buildServer } = await import("#src/server/server.ts");
    const { SESSION_COOKIE, signSession } =
      await import("#src/server/auth/session.ts");
    await initDb();
    await initListenDb();

    db = new pg.Pool({ connectionString: DB_URL });
    await db.query(
      `DELETE FROM listen_takeaway; DELETE FROM listen_upload; DELETE FROM listen_episode;
       DELETE FROM listen_settings; DELETE FROM listen_playback;`,
    );
    app = buildServer();
    cookie = `${SESSION_COOKIE}=${await signSession()}`;
  });

  afterAll(async () => {
    await app.close();
    await db.end();
    const { closeDb } = await import("#src/server/db.ts");
    await closeDb();
    await rm(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  describe("вход и маршруты", () => {
    it("без cookie — 401 «нужен вход», и для JSON, и для байтов", async () => {
      for (const url of ["/api/listen/library", "/api/listen/abcdefgh/audio"]) {
        const res = await app.inject({ method: "GET", url });
        expect(res.statusCode).toBe(401);
        expect(res.json<{ detail: string }>().detail).toBe("нужен вход");
      }
    });

    it("`/library` и `/pulse` не ловятся маршрутами с `:id`", async () => {
      const library = await call<Library>("GET", "/api/listen/library");
      expect(library.status).toBe(200);
      expect(library.result.speed).toBe(1);
      expect(library.result.voice).toBeTypeOf("boolean");
      const pulse = await call<Pulse>("GET", "/api/listen/pulse");
      expect(pulse.status).toBe(200);
      expect(pulse.result.playback).toBeNull();
    });
  });

  describe("добавление ссылкой", () => {
    it("youtu.be и watch?v= — один выпуск, повтор того же id идемпотентен", async () => {
      const first = await addLink(
        "ep-youtube-1",
        "https://youtu.be/dQw4w9WgXcQ?t=42",
      );
      expect(first.status).toBe(200);
      expect(first.result).toMatchObject({ duplicate: false, restored: false });
      expect(first.result.episode).toMatchObject({
        status: "queued",
        queuePlace: 1,
        sourceUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        author: "",
      });

      const again = await addLink(
        "ep-youtube-1",
        "https://youtu.be/dQw4w9WgXcQ",
      );
      expect(again.result).toMatchObject({ duplicate: false });

      const other = await addLink(
        "ep-youtube-2",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123",
      );
      expect(other.result.duplicate).toBe(true);
      expect(other.result.episode.id).toBe("ep-youtube-1");
      const { rows } = await db.query(
        "SELECT id FROM listen_episode WHERE id = 'ep-youtube-2'",
      );
      expect(rows).toHaveLength(0);
    });

    it("плейлист, Spotify и мусор — 422 с человеческим текстом", async () => {
      const cases = [
        [
          "https://www.youtube.com/playlist?list=PL1",
          "Нужна ссылка на одно видео или выпуск",
        ],
        [
          "https://open.spotify.com/episode/1",
          "Подкасты Spotify не поддерживаются — они защищены",
        ],
        ["просто текст", "Это не похоже на ссылку"],
      ] as const;
      for (const [url, detail] of cases) {
        const res = await addLink("ep-bad-link", url);
        expect(res.status).toBe(422);
        expect(res.detail).toBe(detail);
      }
    });

    it("кривой id — 400", async () => {
      const res = await addLink("коротко", "https://youtu.be/abc");
      expect(res.status).toBe(400);
    });

    it("удаление с выводами оставляет выпуск, повторная ссылка его восстанавливает", async () => {
      await addLink(
        "ep-restore-1",
        "https://rutube.ru/video/c6cc4d620b1d4338901770a44b3e82f4/",
      );
      await putTakeaway(
        "tk-restore-1",
        "ep-restore-1",
        "мысль",
        "2026-09-14T10:00:00.000Z",
      );

      const removed = await call<{ removed: boolean }>(
        "DELETE",
        "/api/listen/episodes/ep-restore-1",
      );
      expect(removed.result).toStrictEqual({ removed: true });
      const library = await call<Library>("GET", "/api/listen/library");
      expect(
        library.result.episodes.find((e) => e.id === "ep-restore-1"),
      ).toMatchObject({
        removed: true,
        audio: null,
      });

      const restored = await addLink(
        "ep-restore-2",
        "https://rutube.ru/video/c6cc4d620b1d4338901770a44b3e82f4/?r=wd",
      );
      expect(restored.result).toMatchObject({
        restored: true,
        duplicate: false,
      });
      expect(restored.result.episode).toMatchObject({
        id: "ep-restore-1",
        removed: false,
        status: "queued",
      });
      const after = await call<Library>("GET", "/api/listen/library");
      expect(after.result.takeaways.map((t) => t.id)).toContain("tk-restore-1");
    });

    it("удаление без выводов стирает выпуск целиком", async () => {
      await addLink(
        "ep-gone-1",
        "https://rutube.ru/video/0123456789abcdef0123456789abcdef/",
      );
      const removed = await call<{ removed: boolean }>(
        "DELETE",
        "/api/listen/episodes/ep-gone-1",
      );
      expect(removed.result).toStrictEqual({ removed: false });
      const missing = await call("DELETE", "/api/listen/episodes/ep-gone-1");
      expect(missing.status).toBe(404);
    });

    it("дубль, узнанный только при разборе ссылки, передаёт выводы оригиналу", async () => {
      await addLink(
        "ep-media-1",
        "https://rutube.ru/video/d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0/",
      );
      await addLink("ep-media-2", "https://vkvideo.ru/video-1_2");
      await db.query(
        "UPDATE listen_episode SET status = 'processing' WHERE id IN ('ep-media-1', 'ep-media-2')",
      );
      const { listenStore } = await import("#src/server/listen/store.ts");
      await expect(
        listenStore.claimMedia("ep-media-1", "media:same"),
      ).resolves.toBe("own");
      await putTakeaway(
        "tk-media-1",
        "ep-media-2",
        "мысль, записанная без сети",
        "2026-09-14T10:00:00.000Z",
      );

      await expect(
        listenStore.claimMedia("ep-media-2", "media:same"),
      ).resolves.toBe("duplicate");
      const library = await call<Library>("GET", "/api/listen/library");
      expect(
        library.result.episodes.find((e) => e.id === "ep-media-2"),
      ).toMatchObject({ status: "error", duplicateOf: "ep-media-1" });
      expect(
        library.result.takeaways.find((t) => t.id === "tk-media-1")?.episodeId,
      ).toBe("ep-media-1");
    });
  });

  describe("загрузка файла частями", () => {
    const bytes = Buffer.from("0123456789abcdefghij");

    it("обрыв, повтор с того же смещения, чужое смещение и финализация", async () => {
      const created = await call<{ episode: Episode }>(
        "POST",
        "/api/listen/uploads",
        {
          id: "ep-upload-1",
          fileName: "Лекция про энтропию.mp3",
          size: bytes.length,
        },
      );
      expect(created.result.episode).toMatchObject({
        origin: "file",
        status: "uploading",
        title: "Лекция про энтропию",
        upload: { size: 20, received: 0, fileName: "Лекция про энтропию.mp3" },
      });

      const first = await putPart("ep-upload-1", 0, bytes.subarray(0, 8));
      expect(first.result).toMatchObject({ received: 8, size: 20 });

      // Прерванная часть оставила на диске хвост, которого база не подтвердила.
      await writeFile(
        path.join(dir, "uploads", "ep-upload-1"),
        "мусор хвоста",
        { flag: "a" },
      );
      const wrong = await putPart("ep-upload-1", 4, bytes.subarray(4, 8));
      expect(wrong.status).toBe(409);
      expect(wrong.detail).toBe("смещение не совпадает");

      const state = await call<{ received: number; size: number }>(
        "GET",
        "/api/listen/uploads/ep-upload-1",
      );
      expect(state.result).toStrictEqual({ received: 8, size: 20 });

      const second = await putPart("ep-upload-1", 8, bytes.subarray(8, 16));
      expect(second.result.episode).toMatchObject({
        status: "uploading",
        progress: 80,
      });

      const last = await putPart("ep-upload-1", 16, bytes.subarray(16));
      expect(last.result.received).toBe(20);
      expect(last.result.episode.status).toBe("queued");
      await expect(
        readFile(path.join(dir, "uploads", "ep-upload-1")),
      ).resolves.toStrictEqual(bytes);

      // Ответ на последнюю часть потерялся — повтор не ломает готовую загрузку.
      const repeat = await putPart("ep-upload-1", 20, Buffer.alloc(0));
      expect(repeat.status).toBe(200);
    });

    it("возобновление, другой размер под тем же id и лимит 5 ГБ", async () => {
      const body = { id: "ep-upload-2", fileName: "a.m4a", size: 100 };
      await call("POST", "/api/listen/uploads", body);
      await putPart("ep-upload-2", 0, Buffer.alloc(10, 1));
      const resumed = await call<{ episode: Episode }>(
        "POST",
        "/api/listen/uploads",
        body,
      );
      expect(resumed.result.episode.upload).toMatchObject({ received: 10 });

      const other = await call("POST", "/api/listen/uploads", {
        ...body,
        size: 101,
      });
      expect(other.status).toBe(409);

      const huge = await call("POST", "/api/listen/uploads", {
        id: "ep-upload-huge",
        fileName: "b.mkv",
        size: 5 * GB + 1,
      });
      expect(huge.status).toBe(413);
      expect(huge.detail).toBe("Файл больше 5 ГБ");

      const past = await putPart("ep-upload-2", 10, Buffer.alloc(200, 1));
      expect(past.status).toBe(400);
    });

    // На почти полном диске порог опустился бы до 1 ГБ, и 5 ГБ проверить было бы не на чем.
    it.skipIf(FREE_BYTES < 8 * GB)(
      "файл, не влезающий с запасом, — 507 «На сервере кончается место»",
      async () => {
        const res = await call("POST", "/api/listen/uploads", {
          id: "ep-upload-full",
          fileName: "c.mp4",
          size: 5 * GB,
        });
        expect(res.status).toBe(507);
        expect(res.detail).toBe("На сервере кончается место");
      },
    );

    it("повтор выпуска из файла без исходника просит файл, новая загрузка к нему привязывается", async () => {
      await call("POST", "/api/listen/uploads", {
        id: "ep-upload-3",
        fileName: "d.mp3",
        size: 5,
      });
      await db.query(
        "DELETE FROM listen_upload WHERE episode_id = 'ep-upload-3'",
      );
      await db.query(
        "UPDATE listen_episode SET status = 'error', error = 'x' WHERE id = 'ep-upload-3'",
      );

      const retry = await call(
        "POST",
        "/api/listen/episodes/ep-upload-3/retry",
      );
      expect(retry.status).toBe(409);
      expect(retry.detail).toBe("Выберите файл заново");

      const again = await call<{ episode: Episode }>(
        "POST",
        "/api/listen/uploads",
        {
          id: "ep-upload-3",
          fileName: "d.mp3",
          size: 5,
        },
      );
      expect(again.result.episode).toMatchObject({
        status: "uploading",
        error: null,
      });
    });
  });

  describe("аудио, куски и обложка", () => {
    const size = CHUNK_BYTES * 2 + 100;

    beforeAll(async () => {
      await addLink(
        "ep-audio-1",
        "https://rutube.ru/video/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/",
      );
      await db.query(
        `UPDATE listen_episode SET status = 'ready', audio_rev = 'rev1', audio_bytes = $1, chunk_count = 3
         WHERE id = 'ep-audio-1'`,
        [size],
      );
      const audio = Buffer.alloc(size);
      audio.writeUInt32BE(0xcafebabe, CHUNK_BYTES * 2);
      await writeFile(path.join(dir, "audio", "ep-audio-1-rev1.webm"), audio);
    });

    it("файл целиком и по диапазону, 416 за концом", async () => {
      const full = await app.inject({
        method: "GET",
        url: "/api/listen/ep-audio-1/audio",
        headers: { cookie },
      });
      expect(full.statusCode).toBe(200);
      expect(full.headers["accept-ranges"]).toBe("bytes");
      expect(full.headers["content-type"]).toBe("audio/webm");
      expect(full.headers["cache-control"]).toBe(
        "private, max-age=31536000, immutable",
      );
      expect(full.rawPayload).toHaveLength(size);

      const part = await app.inject({
        method: "GET",
        url: "/api/listen/ep-audio-1/audio",
        headers: { cookie, range: `bytes=${String(CHUNK_BYTES * 2)}-` },
      });
      expect(part.statusCode).toBe(206);
      expect(part.headers["content-range"]).toBe(
        `bytes ${String(CHUNK_BYTES * 2)}-${String(size - 1)}/${String(size)}`,
      );
      expect(part.rawPayload.readUInt32BE(0)).toBe(0xcafebabe);

      const beyond = await app.inject({
        method: "GET",
        url: "/api/listen/ep-audio-1/audio",
        headers: { cookie, range: `bytes=${String(size)}-` },
      });
      expect(beyond.statusCode).toBe(416);
      expect(beyond.headers["content-range"]).toBe(`bytes */${String(size)}`);
    });

    it("кусок по версии: 200 с коротким последним, 404 на чужую версию и за концом", async () => {
      const last = await app.inject({
        method: "GET",
        url: "/api/listen/ep-audio-1/audio/2?r=rev1",
        headers: { cookie },
      });
      expect(last.statusCode).toBe(200);
      expect(last.headers["content-type"]).toBe("application/octet-stream");
      expect(last.rawPayload).toHaveLength(100);

      for (const url of [
        "/api/listen/ep-audio-1/audio/0?r=old",
        "/api/listen/ep-audio-1/audio/3?r=rev1",
        "/api/listen/ep-audio-1/audio/0",
      ]) {
        const res = await app.inject({
          method: "GET",
          url,
          headers: { cookie },
        });
        expect(res.statusCode).toBe(404);
      }
    });

    it("нет аудио у необработанного и нет обложки — 404", async () => {
      const queued = await app.inject({
        method: "GET",
        url: "/api/listen/ep-youtube-1/audio",
        headers: { cookie },
      });
      expect(queued.statusCode).toBe(404);
      const cover = await app.inject({
        method: "GET",
        url: "/api/listen/ep-audio-1/cover?r=x",
        headers: { cookie },
      });
      expect(cover.statusCode).toBe(404);
    });

    it("серверный объём считает аудио", async () => {
      const library = await call<Library>("GET", "/api/listen/library");
      expect(library.result.serverBytes).toBeGreaterThanOrEqual(size);
      expect(
        library.result.episodes.find((e) => e.id === "ep-audio-1")?.audio,
      ).toStrictEqual({
        rev: "rev1",
        bytes: size,
        chunks: 3,
      });
    });
  });

  describe("позиция, выводы, скорость и воспроизведение", () => {
    it("позиция: старая метка не перебивает свежую, пульс отдаёт изменения", async () => {
      const fresh = await putPosition(
        "ep-audio-1",
        651.7,
        "2026-09-14T20:00:00.000Z",
      );
      expect(fresh.result).toMatchObject({
        positionSec: 651,
        positionAt: "2026-09-14T20:00:00.000Z",
      });

      const stale = await putPosition(
        "ep-audio-1",
        30,
        "2026-09-14T19:00:00.000Z",
      );
      expect(stale.result).toMatchObject({ positionSec: 651 });

      const future = await putPosition(
        "ep-audio-1",
        700,
        "2099-01-01T00:00:00.000Z",
      );
      expect(Date.parse(future.result.positionAt ?? "")).toBeLessThan(
        Date.parse("2099-01-01"),
      );

      const pulse = await call<Pulse>(
        "GET",
        "/api/listen/pulse?since=2026-09-14T19:30:00.000Z",
      );
      expect(pulse.result.positions).toContainEqual(
        expect.objectContaining({ episodeId: "ep-audio-1", positionSec: 700 }),
      );
      const missing = await putPosition(
        "ep-nothing",
        1,
        "2026-09-14T20:00:00.000Z",
      );
      expect(missing.status).toBe(404);
    });

    it("выводы: LWW правок, надгробие и удаление выпуска с последним выводом", async () => {
      const t1 = "2026-09-14T10:00:00.000Z";
      const t0 = "2026-09-14T09:00:00.000Z";
      const t2 = "2026-09-14T11:00:00.000Z";

      const saved = await putTakeaway(
        "tk-lww-1",
        "ep-audio-1",
        "строка\nвторая",
        t1,
        24 * 60 + 10,
      );
      expect(saved.result.takeaway).toMatchObject({
        text: "строка\nвторая",
        timecodeSec: 1450,
      });

      const loser = await putTakeaway(
        "tk-lww-1",
        "ep-audio-1",
        "старая правка",
        t0,
      );
      expect(loser.result.takeaway?.text).toBe("строка\nвторая");

      const empty = await putTakeaway("tk-voice-1", "ep-audio-1", "", t1);
      expect(empty.result.takeaway?.text).toBe("");

      await call("DELETE", `/api/listen/takeaways/tk-lww-1?at=${t0}`);
      let library = await call<Library>("GET", "/api/listen/library");
      expect(library.result.takeaways.map((t) => t.id)).toContain("tk-lww-1");

      await call("DELETE", `/api/listen/takeaways/tk-lww-1?at=${t2}`);
      library = await call<Library>("GET", "/api/listen/library");
      expect(library.result.takeaways.map((t) => t.id)).not.toContain(
        "tk-lww-1",
      );

      const late = await putTakeaway(
        "tk-lww-1",
        "ep-audio-1",
        "запоздалая правка",
        t1,
      );
      expect(late.result.takeaway).toBeNull();

      const noEpisode = await putTakeaway("tk-orphan-1", "ep-nothing", "x", t1);
      expect(noEpisode.status).toBe(404);
      expect(noEpisode.detail).toBe("выпуск не найден");

      // Удалённый выпуск живёт, пока у него есть выводы, и уходит с последним.
      await addLink(
        "ep-last-1",
        "https://rutube.ru/video/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/",
      );
      await putTakeaway("tk-last-1", "ep-last-1", "единственный", t1);
      await call("DELETE", "/api/listen/episodes/ep-last-1");
      await call("DELETE", `/api/listen/takeaways/tk-last-1?at=${t2}`);
      library = await call<Library>("GET", "/api/listen/library");
      expect(library.result.episodes.map((e) => e.id)).not.toContain(
        "ep-last-1",
      );
    });

    it("скорость: только ряд SPEEDS и last-write-wins", async () => {
      const set = await call<{ speed: number; speedAt: string }>(
        "PUT",
        "/api/listen/settings",
        {
          speed: 1.5,
          at: "2026-09-14T12:00:00.000Z",
        },
      );
      expect(set.result).toStrictEqual({
        speed: 1.5,
        speedAt: "2026-09-14T12:00:00.000Z",
      });
      const stale = await call<{ speed: number }>(
        "PUT",
        "/api/listen/settings",
        {
          speed: 2,
          at: "2026-09-14T11:00:00.000Z",
        },
      );
      expect(stale.result.speed).toBe(1.5);
      const bad = await call("PUT", "/api/listen/settings", {
        speed: 1.1,
        at: "2026-09-14T13:00:00.000Z",
      });
      expect(bad.status).toBe(400);
    });

    it("воспроизведение: последний захват по часам сервера виден в пульсе", async () => {
      const laptop = {
        deviceId: "laptop",
        episodeId: "ep-audio-1",
        at: "2026-09-14T12:00:05.000Z",
      };
      await call("POST", "/api/listen/playback", laptop);
      // Часы телефона отстали на сутки, но ▶ на нём нажали позже — захватывает он.
      const phone = await call<{ deviceId: string; at: string }>(
        "POST",
        "/api/listen/playback",
        { ...laptop, deviceId: "phone", at: "2026-09-13T12:00:00.000Z" },
      );
      expect(phone.result.deviceId).toBe("phone");
      expect(Date.parse(phone.result.at)).toBeGreaterThan(
        Date.parse(laptop.at),
      );
      const pulse = await call<Pulse>("GET", "/api/listen/pulse");
      expect(pulse.result.playback).toStrictEqual(phone.result);
    });

    it("переименование и повтор не упавшего выпуска", async () => {
      const renamed = await call<Episode>(
        "PATCH",
        "/api/listen/episodes/ep-audio-1",
        { title: "  Новое имя " },
      );
      expect(renamed.result.title).toBe("Новое имя");
      const empty = await call("PATCH", "/api/listen/episodes/ep-audio-1", {
        title: " ",
      });
      expect(empty.status).toBe(400);
      const retry = await call<Episode>(
        "POST",
        "/api/listen/episodes/ep-audio-1/retry",
      );
      expect(retry.result.status).toBe("ready");
    });
  });

  // ── Помощники ──────────────────────────────────────────────────────────────

  /* eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters --
     тип ответа задаёт вызывающий, как у `res.json<T>()` */
  async function call<T = unknown>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    payload?: Record<string, unknown>,
  ): Promise<{ status: number; result: T; detail: string | undefined }> {
    const res = await app.inject({
      method,
      url,
      headers: { cookie },
      ...(payload === undefined ? {} : { payload }),
    });
    const body = res.json<{ result: T; detail?: string }>();
    return { status: res.statusCode, result: body.result, detail: body.detail };
  }

  function addLink(id: string, url: string) {
    return call<{ episode: Episode; duplicate: boolean; restored: boolean }>(
      "POST",
      "/api/listen/episodes",
      { id, url },
    );
  }

  async function putPart(id: string, offset: number, part: Buffer) {
    const res = await app.inject({
      method: "PUT",
      url: `/api/listen/uploads/${id}?offset=${String(offset)}`,
      headers: { cookie, "content-type": "application/octet-stream" },
      payload: part,
    });
    const body = res.json<{
      result: { received: number; size: number; episode: Episode };
      detail?: string;
    }>();
    return { status: res.statusCode, result: body.result, detail: body.detail };
  }

  function putPosition(id: string, positionSec: number, at: string) {
    return call<Episode>("PUT", `/api/listen/episodes/${id}/position`, {
      positionSec,
      listened: false,
      at,
    });
  }

  function putTakeaway(
    id: string,
    episodeId: string,
    text: string,
    updatedAt: string,
    timecodeSec: number | null = null,
  ) {
    return call<{ takeaway: Takeaway | null }>(
      "PUT",
      `/api/listen/takeaways/${id}`,
      {
        episodeId,
        text,
        timecodeSec,
        createdAt: "2026-09-14T08:00:00.000Z",
        updatedAt,
      },
    );
  }
});

async function freeSpace(): Promise<number> {
  const disk = await statfs(tmpdir());
  return disk.bavail * disk.bsize;
}
