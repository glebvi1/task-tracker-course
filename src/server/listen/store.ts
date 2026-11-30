import type { PoolClient } from "pg";

import type {
  Episode,
  EpisodeOrigin,
  EpisodeStatus,
  Playback,
  Pulse,
  Takeaway,
} from "#src/domain/listen.ts";
import type { Day, Instant } from "#src/domain/model.ts";
import { pool } from "#src/server/db.ts";

import { LISTEN_ERRORS } from "./errors.ts";
import {
  newer,
  queuePlaces,
  takeawayDeleteWins,
  takeawayEditWins,
} from "./rules.ts";

// Хранилище раздела «Слушать»: своя схема рядом со схемой трекера, общий пул. Задачи трекера
// про эти таблицы не знают, и наоборот.
//
// Все изменения идут под одной транзакционной advisory-блокировкой. Пользователь один, запись
// редкая (позиция раз в несколько секунд), а решения тут составные: «найти дубль по ключу →
// восстановить удалённый → перевесить выводы». С одной блокировкой их не нужно продумывать
// на взаимные блокировки строк, а цена — последовательная запись, которой никто не заметит.

const SCHEMA_LOCK_KEY = 771_204_312;
const WRITE_LOCK_KEY = 771_204_313;

const SCHEMA = `
-- Выпуск. id создаёт устройство: добавление без сети и повторная отправка не плодят дублей.
-- Очередь обработки — эта же таблица: status + queued_at, отдельной очереди нет.
CREATE TABLE IF NOT EXISTS listen_episode (
  id           TEXT PRIMARY KEY,
  origin       TEXT NOT NULL CHECK (origin IN ('link', 'file')),
  source_url   TEXT,
  -- Ключ из ссылки (linkVerdict) и ключ самого видео от yt-dlp. По ним узнаются дубли: первый —
  -- сразу при добавлении, второй — после разбора ссылки, у которой id не виден из адреса.
  link_key     TEXT,
  media_key    TEXT,
  title        TEXT NOT NULL,
  -- Переименованный руками выпуск не получает название из метаданных, пока идёт обработка.
  title_locked BOOLEAN NOT NULL DEFAULT FALSE,
  author       TEXT NOT NULL DEFAULT '',
  cover_rev    TEXT,
  cover_bytes  INTEGER,
  duration_sec DOUBLE PRECISION,
  published_on TEXT,
  status       TEXT NOT NULL
    CHECK (status IN ('uploading', 'queued', 'processing', 'ready', 'error')),
  progress     INTEGER NOT NULL DEFAULT 0,
  error        TEXT,
  duplicate_of TEXT,
  audio_rev    TEXT,
  audio_bytes  BIGINT,
  chunk_count  INTEGER,
  -- Аудио удалено, но остались выводы: название, автор и обложка живут ради них.
  removed      BOOLEAN NOT NULL DEFAULT FALSE,
  listened     BOOLEAN NOT NULL DEFAULT FALSE,
  position_sec DOUBLE PRECISION NOT NULL DEFAULT 0,
  position_at  TEXT,
  queued_at    TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_listen_episode_link_key ON listen_episode(link_key);
CREATE INDEX IF NOT EXISTS idx_listen_episode_media_key ON listen_episode(media_key);
CREATE INDEX IF NOT EXISTS idx_listen_episode_queue ON listen_episode(status, queued_at);

-- Возобновляемая загрузка файла. Строка живёт, пока исходник лежит на диске: и во время
-- загрузки, и после — до успешной обработки. Поэтому «Повторить» знает, есть ли из чего.
CREATE TABLE IF NOT EXISTS listen_upload (
  episode_id TEXT PRIMARY KEY REFERENCES listen_episode(id) ON DELETE CASCADE,
  file_name  TEXT NOT NULL,
  size       BIGINT NOT NULL CHECK (size > 0),
  received   BIGINT NOT NULL DEFAULT 0 CHECK (received >= 0 AND received <= size),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Вывод. Внешний ключ без каскада намеренно: выводы переживают выпуск, и ошибка в коде
-- удаления должна упасть на ограничении, а не молча стереть мысли пользователя.
-- deleted_at — надгробие для last-write-wins между устройствами.
CREATE TABLE IF NOT EXISTS listen_takeaway (
  id           TEXT PRIMARY KEY,
  episode_id   TEXT NOT NULL REFERENCES listen_episode(id),
  text         TEXT NOT NULL,
  timecode_sec DOUBLE PRECISION,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_listen_takeaway_episode ON listen_takeaway(episode_id);

CREATE TABLE IF NOT EXISTS listen_settings (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  speed     DOUBLE PRECISION NOT NULL,
  speed_at  TEXT NOT NULL
);

-- Кто играет сейчас: одно устройство за раз, поэтому одна строка.
CREATE TABLE IF NOT EXISTS listen_playback (
  singleton  BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  device_id  TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  at         TEXT NOT NULL
);
`;

/** Идемпотентная схема раздела. Вызывается после `initDb()`: пул и `DATABASE_URL` те же. */
export async function initListenDb(): Promise<void> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock($1)", [SCHEMA_LOCK_KEY]);
    await db.query(SCHEMA);
    await db.query("COMMIT");
  } catch (e: unknown) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}

/** Выпуск в работе воркера. */
export interface ListenJob {
  id: string;
  origin: EpisodeOrigin;
  sourceUrl: string | null;
}

/** Что известно о выпуске по итогам разбора. `null` — оставить как есть. */
export interface EpisodeDescription {
  title: string | null;
  author: string | null;
  durationSec: number | null;
  publishedOn: Day | null;
  sourceUrl: string | null;
}

export interface ProcessedAudio {
  audioRev: string;
  audioBytes: number;
  chunks: number;
  durationSec: number | null;
  cover: { rev: string; bytes: number } | null;
}

export const listenStore = {
  // ── Чтение ───────────────────────────────────────────────────────────────────

  async episode(id: string): Promise<Episode | null> {
    const [rows, places] = await Promise.all([
      pool.query<EpisodeRow>(`${EPISODE_SELECT} WHERE e.id = $1`, [id]),
      queue(),
    ]);
    const row = rows.rows.at(0);
    return row === undefined ? null : episodeOf(row, places);
  },

  /** Живые выпуски и удалённые, у которых остались выводы. */
  async episodes(): Promise<Episode[]> {
    const [rows, places] = await Promise.all([
      pool.query<EpisodeRow>(
        `${EPISODE_SELECT}
         WHERE e.removed = FALSE OR EXISTS (
           SELECT 1 FROM listen_takeaway t WHERE t.episode_id = e.id AND t.deleted_at IS NULL
         )
         ORDER BY e.created_at DESC, e.id`,
      ),
      queue(),
    ]);
    return rows.rows.map((row) => episodeOf(row, places));
  },

  async takeaways(): Promise<Takeaway[]> {
    const { rows } = await pool.query<TakeawayRow>(
      `SELECT * FROM listen_takeaway WHERE deleted_at IS NULL ORDER BY created_at DESC, id`,
    );
    return rows.map(takeawayOf);
  },

  async settings(): Promise<{ speed: number; speedAt: Instant | null }> {
    const { rows } = await pool.query<SettingsRow>(
      "SELECT speed, speed_at FROM listen_settings",
    );
    const row = rows.at(0);
    return row === undefined
      ? { speed: 1, speedAt: null }
      : { speed: row.speed, speedAt: row.speed_at };
  },

  async playback(): Promise<Playback | null> {
    const { rows } = await pool.query<PlaybackRow>(
      "SELECT device_id, episode_id, at FROM listen_playback",
    );
    const row = rows.at(0);
    return row === undefined
      ? null
      : { deviceId: row.device_id, episodeId: row.episode_id, at: row.at };
  },

  /** Аудио и обложки на сервере — то, что пользователь может освободить удалением. */
  async serverBytes(): Promise<number> {
    const { rows } = await pool.query<{ bytes: number }>(
      `SELECT COALESCE(SUM(COALESCE(audio_bytes, 0) + COALESCE(cover_bytes, 0)), 0)::float8 AS bytes
       FROM listen_episode`,
    );
    return rows.at(0)?.bytes ?? 0;
  },

  async positions(since: Instant | null): Promise<Pulse["positions"]> {
    const { rows } = await pool.query<{
      id: string;
      position_sec: number;
      listened: boolean;
      position_at: Instant;
    }>(
      `SELECT id, position_sec, listened, position_at FROM listen_episode
       WHERE removed = FALSE AND position_at IS NOT NULL
         AND ($1::text IS NULL OR position_at > $1::text)
       ORDER BY position_at`,
      [since],
    );
    return rows.map((row) => ({
      episodeId: row.id,
      positionSec: row.position_sec,
      listened: row.listened,
      positionAt: row.position_at,
    }));
  },

  /** Готовое аудио выпуска: только у обработанного и не удалённого. */
  async audio(id: string): Promise<{ rev: string } | null> {
    const { rows } = await pool.query<{ audio_rev: string }>(
      `SELECT audio_rev FROM listen_episode
       WHERE id = $1 AND status = 'ready' AND removed = FALSE AND audio_rev IS NOT NULL`,
      [id],
    );
    const row = rows.at(0);
    return row === undefined ? null : { rev: row.audio_rev };
  },

  async coverRev(id: string): Promise<string | null> {
    const { rows } = await pool.query<{ cover_rev: string | null }>(
      "SELECT cover_rev FROM listen_episode WHERE id = $1",
      [id],
    );
    return rows.at(0)?.cover_rev ?? null;
  },

  async upload(id: string): Promise<{
    size: number;
    received: number;
    status: EpisodeStatus;
  } | null> {
    const { rows } = await pool.query<{
      size: number;
      received: number;
      status: EpisodeStatus;
    }>(
      `SELECT u.size::float8 AS size, u.received::float8 AS received, e.status
       FROM listen_upload u JOIN listen_episode e ON e.id = u.episode_id
       WHERE u.episode_id = $1`,
      [id],
    );
    return rows.at(0) ?? null;
  },

  // ── Добавление ───────────────────────────────────────────────────────────────

  /**
   * Добавление ссылки. Решение принимается под блокировкой целиком: две вкладки, отправившие
   * одну ссылку одновременно, иначе создали бы два выпуска одного видео.
   */
  async addLink(input: {
    id: string;
    url: string;
    linkKey: string;
    roomy: boolean;
  }): Promise<
    | { kind: "existing" | "duplicate" | "restored" | "created"; id: string }
    | { kind: "no-room" }
  > {
    return mutation(async function decide(db) {
      if ((await episodeRow(db, input.id)) !== null) {
        return { kind: "existing", id: input.id };
      }
      const { rows } = await db.query<{ id: string; removed: boolean }>(
        `SELECT id, removed FROM listen_episode
         WHERE (link_key = $1 OR media_key = $1) AND duplicate_of IS NULL
         ORDER BY removed, created_at LIMIT 1`,
        [input.linkKey],
      );
      const match = rows.at(0);
      if (match !== undefined && !match.removed) {
        return { kind: "duplicate", id: match.id };
      }
      if (!input.roomy) {
        return { kind: "no-room" };
      }
      if (match !== undefined) {
        await requeue(db, match.id, now());
        return { kind: "restored", id: match.id };
      }
      const at = now();
      await db.query(
        `INSERT INTO listen_episode
           (id, origin, source_url, link_key, title, status, queued_at, created_at, updated_at)
         VALUES ($1, 'link', $2, $3, $2, 'queued', $4, $4, $4)`,
        [input.id, input.url, input.linkKey, at],
      );
      return { kind: "created", id: input.id };
    });
  },

  /**
   * Начало или возобновление загрузки файла. Выпуск из файла без исходника на сервере (удалён
   * или обработка упала, а исходник убран) принимает новую загрузку — это «Добавить заново» и
   * «Выберите файл заново», и выводы остаются при нём.
   */
  async startUpload(input: {
    id: string;
    fileName: string;
    size: number;
    title: string;
    roomy: boolean;
  }): Promise<
    "created" | "resumed" | "reattached" | "no-room" | "taken" | "other-file"
  > {
    return mutation(async function decide(db) {
      const own = await episodeRow(db, input.id);
      const at = now();
      if (own === null) {
        if (!input.roomy) {
          return "no-room";
        }
        await db.query(
          `INSERT INTO listen_episode (id, origin, title, status, created_at, updated_at)
           VALUES ($1, 'file', $2, 'uploading', $3, $3)`,
          [input.id, input.title, at],
        );
        await insertUpload(db, input, at);
        return "created";
      }
      if (own.origin !== "file") {
        return "taken";
      }
      if (own.status === "uploading" && own.upload_size !== null) {
        return own.upload_size === input.size ? "resumed" : "other-file";
      }
      // Упавший выпуск принимает новый файл даже при живом исходнике: человек мог выбрать
      // файл заново вместо «Повторить», и старый исходник тогда просто заменяется.
      if (!(own.removed || own.status === "error")) {
        return "taken";
      }
      if (!input.roomy) {
        return "no-room";
      }
      await db.query(
        `UPDATE listen_episode
         SET removed = FALSE, status = 'uploading', progress = 0, error = NULL,
             duplicate_of = NULL, queued_at = NULL, updated_at = $2
         WHERE id = $1`,
        [input.id, at],
      );
      await insertUpload(db, input, at);
      return "reattached";
    });
  },

  /**
   * Сколько байт загрузки лежит на диске. Дошло до размера — выпуск встаёт в очередь.
   * Возвращает статус выпуска после записи или `null`, если загрузки уже нет (выпуск удалили).
   */
  async setReceived(
    id: string,
    received: number,
  ): Promise<EpisodeStatus | null> {
    return mutation(async function record(db) {
      const { rows } = await db.query<{ size: number; status: EpisodeStatus }>(
        `SELECT u.size::float8 AS size, e.status
         FROM listen_upload u JOIN listen_episode e ON e.id = u.episode_id
         WHERE u.episode_id = $1`,
        [id],
      );
      const row = rows.at(0);
      if (row === undefined) {
        return null;
      }
      if (row.status !== "uploading") {
        return row.status;
      }
      const at = now();
      await db.query(
        "UPDATE listen_upload SET received = $2, updated_at = $3 WHERE episode_id = $1",
        [id, received, at],
      );
      if (received < row.size) {
        await db.query(
          "UPDATE listen_episode SET progress = $2, updated_at = $3 WHERE id = $1",
          [id, Math.floor((received * 100) / row.size), at],
        );
        return "uploading";
      }
      await db.query(
        `UPDATE listen_episode SET status = 'queued', progress = 0, queued_at = $2, updated_at = $2
         WHERE id = $1`,
        [id, at],
      );
      return "queued";
    });
  },

  // ── Правки выпуска ───────────────────────────────────────────────────────────

  async rename(id: string, title: string): Promise<boolean> {
    const { rowCount } = await pool.query(
      `UPDATE listen_episode SET title = $2, title_locked = TRUE, updated_at = $3 WHERE id = $1`,
      [id, title, now()],
    );
    return rowCount === 1;
  },

  async retry(
    id: string,
    input: { sourceReady: boolean; roomy: boolean },
  ): Promise<
    "not-found" | "removed" | "unchanged" | "no-source" | "no-room" | "queued"
  > {
    return mutation(async function decide(db) {
      const own = await episodeRow(db, id);
      if (own === null) {
        return "not-found";
      }
      if (own.removed) {
        return "removed";
      }
      if (own.status !== "error") {
        return "unchanged";
      }
      if (own.origin === "file" && !input.sourceReady) {
        return "no-source";
      }
      if (!input.roomy) {
        return "no-room";
      }
      await requeue(db, id, now());
      return "queued";
    });
  },

  /**
   * Удаление выпуска. С живыми выводами строка остаётся (`removed`) без аудио и позиции, но с
   * названием, автором и обложкой; без выводов — стирается целиком. Возвращает версии файлов,
   * которые больше не нужны, — удаляет их вызывающий, после фиксации транзакции.
   */
  async remove(id: string): Promise<{
    removed: boolean;
    audioRev: string | null;
    coverRev: string | null;
  } | null> {
    return mutation(async function decide(db) {
      const own = await episodeRow(db, id);
      // Надгробие для библиотеки уже не существует: повторное удаление — «не найден».
      if (own === null || own.removed) {
        return null;
      }
      await db.query("DELETE FROM listen_upload WHERE episode_id = $1", [id]);
      if (await hasLiveTakeaways(db, id)) {
        await db.query(
          `UPDATE listen_episode
           SET removed = TRUE, status = 'error', error = $2, progress = 0, duplicate_of = NULL,
               audio_rev = NULL, audio_bytes = NULL, chunk_count = NULL, listened = FALSE,
               position_sec = 0, position_at = NULL, queued_at = NULL, updated_at = $3
           WHERE id = $1`,
          [id, LISTEN_ERRORS.removed, now()],
        );
        return { removed: true, audioRev: own.audio_rev, coverRev: null };
      }
      // Без выводов выпуск не стирается сразу, а остаётся надгробием: вывод, записанный к нему
      // без сети на другом устройстве, приедет позже и должен найти, к чему привязаться. В
      // библиотеке надгробие не видно, а через месяц его стирает уборка (`purgeTombstones`).
      await db.query(
        `UPDATE listen_episode
         SET removed = TRUE, status = 'error', error = $2, progress = 0, duplicate_of = NULL,
             audio_rev = NULL, audio_bytes = NULL, chunk_count = NULL, listened = FALSE,
             position_sec = 0, position_at = NULL, queued_at = NULL, updated_at = $3
         WHERE id = $1`,
        [id, LISTEN_ERRORS.removed, now()],
      );
      return { removed: false, audioRev: own.audio_rev, coverRev: null };
    });
  },

  /** Позиция last-write-wins по моменту прослушивания. У удалённого выпуска позиции нет. */
  async savePosition(
    id: string,
    input: { positionSec: number; listened: boolean; at: Instant },
  ): Promise<boolean> {
    return mutation(async function decide(db) {
      const { rows } = await db.query<{
        removed: boolean;
        position_at: Instant | null;
      }>("SELECT removed, position_at FROM listen_episode WHERE id = $1", [id]);
      const row = rows.at(0);
      if (row === undefined) {
        return false;
      }
      if (!row.removed && newer(input.at, row.position_at)) {
        await db.query(
          `UPDATE listen_episode SET position_sec = $2, listened = $3, position_at = $4, updated_at = $5
           WHERE id = $1`,
          [id, input.positionSec, input.listened, input.at, now()],
        );
      }
      return true;
    });
  },

  // ── Выводы ───────────────────────────────────────────────────────────────────

  /**
   * Правка вывода last-write-wins. Возвращает вывод после решения: проигравшая правка видит
   * текущее состояние, удалённый вывод — `null`. `purgedCover` — обложка выпуска, стёртого
   * вместе с последним выводом (вывод могли перенести с удалённого выпуска на другой).
   */
  async saveTakeaway(t: Takeaway): Promise<
    | { kind: "no-episode" }
    | {
        kind: "saved";
        takeaway: Takeaway | null;
        purged: { id: string; coverRev: string | null } | null;
      }
  > {
    return mutation(async function decide(db) {
      if ((await episodeRow(db, t.episodeId)) === null) {
        return { kind: "no-episode" };
      }
      const current = await takeawayRow(db, t.id);
      const known =
        current === null
          ? null
          : { updatedAt: current.updated_at, deletedAt: current.deleted_at };
      let purged: { id: string; coverRev: string | null } | null = null;
      if (takeawayEditWins(t.updatedAt, known)) {
        await db.query(
          `INSERT INTO listen_takeaway (id, episode_id, text, timecode_sec, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (id) DO UPDATE
           SET episode_id = EXCLUDED.episode_id, text = EXCLUDED.text,
               timecode_sec = EXCLUDED.timecode_sec, updated_at = EXCLUDED.updated_at,
               deleted_at = NULL`,
          [t.id, t.episodeId, t.text, t.timecodeSec, t.createdAt, t.updatedAt],
        );
        if (current !== null && current.episode_id !== t.episodeId) {
          purged = await purgeOrphan(db, current.episode_id);
        }
      }
      const saved = await takeawayRow(db, t.id);
      return {
        kind: "saved",
        takeaway:
          saved === null || saved.deleted_at !== null
            ? null
            : takeawayOf(saved),
        purged,
      };
    });
  },

  /** Надгробие вывода. Удалённый выпуск без живых выводов стирается следом. */
  async deleteTakeaway(
    id: string,
    at: Instant,
  ): Promise<{ id: string; coverRev: string | null } | null> {
    return mutation(async function decide(db) {
      const current = await takeawayRow(db, id);
      if (current === null) {
        return null;
      }
      const known = {
        updatedAt: current.updated_at,
        deletedAt: current.deleted_at,
      };
      if (takeawayDeleteWins(at, known)) {
        await db.query(
          "UPDATE listen_takeaway SET text = '', deleted_at = $2 WHERE id = $1",
          [id, at],
        );
      }
      return purgeOrphan(db, current.episode_id);
    });
  },

  // ── Настройки и воспроизведение ──────────────────────────────────────────────

  async saveSpeed(
    speed: number,
    at: Instant,
  ): Promise<{ speed: number; speedAt: Instant }> {
    return mutation(async function decide(db) {
      const { rows } = await db.query<SettingsRow>(
        "SELECT speed, speed_at FROM listen_settings",
      );
      const row = rows.at(0);
      if (row !== undefined && !newer(at, row.speed_at)) {
        return { speed: row.speed, speedAt: row.speed_at };
      }
      await db.query(
        `INSERT INTO listen_settings (singleton, speed, speed_at) VALUES (TRUE, $1, $2)
         ON CONFLICT (singleton) DO UPDATE SET speed = EXCLUDED.speed, speed_at = EXCLUDED.speed_at`,
        [speed, at],
      );
      return { speed, speedAt: at };
    });
  },

  /**
   * Захват воспроизведения. Равная метка тоже захватывает: два нажатия ▶ в одну миллисекунду
   * на разных устройствах неразличимы, и последний пришедший ничем не хуже первого.
   */
  async savePlayback(p: Playback): Promise<Playback> {
    return mutation(async function decide(db) {
      const { rows } = await db.query<PlaybackRow>(
        "SELECT device_id, episode_id, at FROM listen_playback",
      );
      const row = rows.at(0);
      if (row !== undefined && newer(row.at, p.at)) {
        return {
          deviceId: row.device_id,
          episodeId: row.episode_id,
          at: row.at,
        };
      }
      await db.query(
        `INSERT INTO listen_playback (singleton, device_id, episode_id, at) VALUES (TRUE, $1, $2, $3)
         ON CONFLICT (singleton) DO UPDATE
         SET device_id = EXCLUDED.device_id, episode_id = EXCLUDED.episode_id, at = EXCLUDED.at`,
        [p.deviceId, p.episodeId, p.at],
      );
      return p;
    });
  },

  // ── Воркер ───────────────────────────────────────────────────────────────────

  /**
   * Следующий выпуск в работу. Прерванный рестартом (`processing`) идёт первым: он уже был
   * впереди очереди, когда процесс остановили.
   */
  async claimNext(): Promise<ListenJob | null> {
    return mutation(async function claim(db) {
      const { rows } = await db.query<{
        id: string;
        origin: EpisodeOrigin;
        source_url: string | null;
      }>(
        `UPDATE listen_episode SET status = 'processing', progress = 0, updated_at = $1
         WHERE id = (
           SELECT id FROM listen_episode
           WHERE removed = FALSE AND status IN ('processing', 'queued')
           ORDER BY status = 'processing' DESC, queued_at, id
           LIMIT 1
         )
         RETURNING id, origin, source_url`,
        [now()],
      );
      const row = rows.at(0);
      return row === undefined
        ? null
        : { id: row.id, origin: row.origin, sourceUrl: row.source_url };
    });
  },

  async progress(id: string, percent: number): Promise<void> {
    await pool.query(
      `UPDATE listen_episode SET progress = $2, updated_at = $3
       WHERE id = $1 AND status = 'processing'`,
      [id, percent, now()],
    );
  },

  async describe(id: string, d: EpisodeDescription): Promise<void> {
    await pool.query(
      `UPDATE listen_episode
       SET title = CASE WHEN title_locked OR $2::text IS NULL THEN title ELSE $2 END,
           author = COALESCE($3, author),
           duration_sec = COALESCE($4, duration_sec),
           published_on = COALESCE($5, published_on),
           source_url = COALESCE($6, source_url),
           updated_at = $7
       WHERE id = $1 AND status = 'processing' AND removed = FALSE`,
      [id, d.title, d.author, d.durationSec, d.publishedOn, d.sourceUrl, now()],
    );
  },

  /**
   * Ключ видео после разбора ссылки. Совпал с живым выпуском — этот становится ошибкой
   * «Уже в библиотеке»; с удалённым — удалённый возвращается в очередь на место этого, а этот
   * исчезает, передав ему выводы, если их успели написать.
   */
  async claimMedia(
    id: string,
    mediaKey: string,
  ): Promise<"own" | "duplicate" | "restored" | "gone"> {
    return mutation(async function decide(db) {
      const own = await episodeRow(db, id);
      if (own === null || own.removed || own.status !== "processing") {
        return "gone";
      }
      const { rows } = await db.query<{ id: string; removed: boolean }>(
        `SELECT id, removed FROM listen_episode
         WHERE id <> $1 AND duplicate_of IS NULL AND (media_key = $2 OR link_key = $2)
         ORDER BY removed, created_at LIMIT 1`,
        [id, mediaKey],
      );
      const other = rows.at(0);
      const at = now();
      if (other === undefined) {
        await db.query(
          "UPDATE listen_episode SET media_key = $2, updated_at = $3 WHERE id = $1",
          [id, mediaKey, at],
        );
        return "own";
      }
      if (!other.removed) {
        // Ключи снимаются, чтобы следующая такая же ссылка находила оригинал, а не этот дубль.
        await db.query(
          `UPDATE listen_episode
           SET status = 'error', error = $2, duplicate_of = $3, link_key = NULL, media_key = NULL,
               progress = 0, updated_at = $4
           WHERE id = $1`,
          [id, LISTEN_ERRORS.duplicate, other.id, at],
        );
        // Ссылку добавили без сети и успели записать к ней выводы, а дубль узнался только при
        // разборе — выводы переезжают к оригиналу, как если бы дубль узнался сразу.
        await db.query(
          "UPDATE listen_takeaway SET episode_id = $2 WHERE episode_id = $1",
          [id, other.id],
        );
        return "duplicate";
      }
      await requeue(db, other.id, own.queued_at ?? at);
      await db.query(
        "UPDATE listen_takeaway SET episode_id = $2 WHERE episode_id = $1",
        [id, other.id],
      );
      await db.query("DELETE FROM listen_episode WHERE id = $1", [id]);
      return "restored";
    });
  },

  /**
   * Итог обработки. Применяется, только если выпуск всё ещё в работе: удалённый посреди
   * обработки не должен ожить. Возвращает прежние версии файлов для уборки.
   */
  async finish(
    id: string,
    audio: ProcessedAudio,
  ): Promise<
    | { applied: false }
    | { applied: true; oldAudioRev: string | null; oldCoverRev: string | null }
  > {
    return mutation(async function decide(db) {
      const own = await episodeRow(db, id);
      if (own === null || own.removed || own.status !== "processing") {
        return { applied: false };
      }
      await db.query(
        `UPDATE listen_episode
         SET status = 'ready', progress = 100, error = NULL, audio_rev = $2, audio_bytes = $3,
             chunk_count = $4, duration_sec = COALESCE($5, duration_sec),
             cover_rev = COALESCE($6, cover_rev), cover_bytes = COALESCE($7, cover_bytes),
             updated_at = $8
         WHERE id = $1`,
        [
          id,
          audio.audioRev,
          audio.audioBytes,
          audio.chunks,
          audio.durationSec,
          audio.cover?.rev ?? null,
          audio.cover?.bytes ?? null,
          now(),
        ],
      );
      await db.query("DELETE FROM listen_upload WHERE episode_id = $1", [id]);
      return {
        applied: true,
        oldAudioRev: own.audio_rev,
        oldCoverRev: audio.cover === null ? null : own.cover_rev,
      };
    });
  },

  async fail(id: string, message: string): Promise<void> {
    await pool.query(
      `UPDATE listen_episode SET status = 'error', error = $2, progress = 0, updated_at = $3
       WHERE id = $1 AND status = 'processing' AND removed = FALSE`,
      [id, message, now()],
    );
  },

  // ── Уборка ───────────────────────────────────────────────────────────────────

  /** Надгробия удалённых выпусков без выводов, пролежавшие дольше срока, стираются целиком. */
  async purgeTombstones(
    before: Instant,
  ): Promise<{ id: string; coverRev: string | null }[]> {
    return mutation(async function decide(db) {
      const { rows } = await db.query<{ id: string; cover_rev: string | null }>(
        `SELECT e.id, e.cover_rev FROM listen_episode e
         WHERE e.removed = TRUE AND e.updated_at < $1 AND NOT EXISTS (
           SELECT 1 FROM listen_takeaway t WHERE t.episode_id = e.id AND t.deleted_at IS NULL
         )`,
        [before],
      );
      for (const row of rows) {
        await purge(db, row.id);
      }
      return rows.map((row) => ({ id: row.id, coverRev: row.cover_rev }));
    });
  },

  /**
   * Незавершённая загрузка, брошенная раньше `before`, уходит вместе с файлом. Выпуск с
   * выводами остаётся удалённым, без выводов — стирается. Возвращает, что убрать с диска.
   */
  async abandonUploads(
    before: Instant,
  ): Promise<{ id: string; coverRev: string | null }[]> {
    return mutation(async function decide(db) {
      const { rows } = await db.query<{ id: string }>(
        `SELECT e.id FROM listen_upload u JOIN listen_episode e ON e.id = u.episode_id
         WHERE e.status = 'uploading' AND u.updated_at < $1`,
        [before],
      );
      const dropped: { id: string; coverRev: string | null }[] = [];
      for (const { id } of rows) {
        const own = await episodeRow(db, id);
        await db.query("DELETE FROM listen_upload WHERE episode_id = $1", [id]);
        if (await hasLiveTakeaways(db, id)) {
          await db.query(
            `UPDATE listen_episode SET removed = TRUE, status = 'error', error = $2, progress = 0,
               updated_at = $3 WHERE id = $1`,
            [id, LISTEN_ERRORS.removed, now()],
          );
          dropped.push({ id, coverRev: null });
          continue;
        }
        await purge(db, id);
        dropped.push({ id, coverRev: own?.cover_rev ?? null });
      }
      return dropped;
    });
  },

  /**
   * Исходники выпусков из файла, чья обработка упала раньше `before`. Хранить гигабайты ради
   * «Повторить» вечно диск не позволяет: через сутки повтор попросит выбрать файл заново.
   */
  async dropFailedSources(before: Instant): Promise<string[]> {
    const { rows } = await pool.query<{ id: string }>(
      `DELETE FROM listen_upload u USING listen_episode e
       WHERE e.id = u.episode_id AND e.status = 'error' AND e.updated_at < $1
       RETURNING u.episode_id AS id`,
      [before],
    );
    return rows.map((row) => row.id);
  },

  /** Какие файлы на диске ещё нужны — для уборки сирот после сбоев. */
  async fileRefs(): Promise<{
    audio: Set<string>;
    covers: Set<string>;
    uploads: Set<string>;
    processing: Set<string>;
  }> {
    const { rows } = await pool.query<{
      id: string;
      audio_rev: string | null;
      cover_rev: string | null;
      status: EpisodeStatus;
      has_upload: boolean;
    }>(
      `SELECT e.id, e.audio_rev, e.cover_rev, e.status, u.episode_id IS NOT NULL AS has_upload
       FROM listen_episode e LEFT JOIN listen_upload u ON u.episode_id = e.id`,
    );
    const refs = {
      audio: new Set<string>(),
      covers: new Set<string>(),
      uploads: new Set<string>(),
      processing: new Set<string>(),
    };
    for (const row of rows) {
      if (row.audio_rev !== null) {
        refs.audio.add(`${row.id}-${row.audio_rev}.webm`);
      }
      if (row.cover_rev !== null) {
        refs.covers.add(`${row.id}-${row.cover_rev}.jpg`);
      }
      if (row.has_upload) {
        refs.uploads.add(row.id);
      }
      if (row.status === "processing") {
        refs.processing.add(row.id);
      }
    }
    return refs;
  },
};

// ─── Детали ────────────────────────────────────────────────────────────────────

async function mutation<T>(work: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock($1)", [WRITE_LOCK_KEY]);
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (e: unknown) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}

const EPISODE_SELECT = `
  SELECT e.id, e.origin, e.source_url, e.title, e.author, e.cover_rev, e.duration_sec,
         e.published_on, e.status, e.progress, e.error, e.duplicate_of, e.audio_rev,
         e.audio_bytes::float8 AS audio_bytes, e.chunk_count, e.removed, e.listened,
         e.position_sec, e.position_at, e.queued_at, e.created_at,
         u.size::float8 AS upload_size, u.received::float8 AS upload_received,
         u.file_name AS upload_file_name
  FROM listen_episode e LEFT JOIN listen_upload u ON u.episode_id = e.id`;

interface EpisodeRow {
  id: string;
  origin: EpisodeOrigin;
  source_url: string | null;
  title: string;
  author: string;
  cover_rev: string | null;
  duration_sec: number | null;
  published_on: Day | null;
  status: EpisodeStatus;
  progress: number;
  error: string | null;
  duplicate_of: string | null;
  audio_rev: string | null;
  audio_bytes: number | null;
  chunk_count: number | null;
  removed: boolean;
  listened: boolean;
  position_sec: number;
  position_at: Instant | null;
  queued_at: Instant | null;
  created_at: Instant;
  upload_size: number | null;
  upload_received: number | null;
  upload_file_name: string | null;
}

function episodeOf(
  row: EpisodeRow,
  places: ReadonlyMap<string, number>,
): Episode {
  const {
    upload_size: size,
    upload_received: received,
    upload_file_name: fileName,
    audio_rev: rev,
    audio_bytes: bytes,
    chunk_count: chunks,
  } = row;
  const upload =
    size === null || received === null || fileName === null
      ? null
      : { id: row.id, size, received, fileName };
  const audio =
    row.status !== "ready" || rev === null || bytes === null || chunks === null
      ? null
      : { rev, bytes, chunks };
  return {
    id: row.id,
    origin: row.origin,
    sourceUrl: row.source_url,
    title: row.title,
    author: row.author,
    coverRev: row.cover_rev,
    durationSec: row.duration_sec,
    publishedOn: row.published_on,
    status: row.status,
    progress:
      row.status === "uploading" && upload !== null
        ? Math.floor((upload.received * 100) / upload.size)
        : row.progress,
    queuePlace: places.get(row.id) ?? null,
    error: row.error,
    duplicateOf: row.duplicate_of,
    audio,
    upload,
    removed: row.removed,
    listened: row.listened,
    positionSec: row.position_sec,
    positionAt: row.position_at,
    createdAt: row.created_at,
  };
}

async function queue(): Promise<ReadonlyMap<string, number>> {
  const { rows } = await pool.query<{
    id: string;
    status: EpisodeStatus;
    queued_at: Instant | null;
    removed: boolean;
  }>(
    `SELECT id, status, queued_at, removed FROM listen_episode
     WHERE status = 'queued' AND removed = FALSE`,
  );
  return queuePlaces(
    rows.map((row) => ({
      id: row.id,
      status: row.status,
      queuedAt: row.queued_at,
      removed: row.removed,
    })),
  );
}

interface OwnRow {
  origin: EpisodeOrigin;
  status: EpisodeStatus;
  removed: boolean;
  audio_rev: string | null;
  cover_rev: string | null;
  queued_at: Instant | null;
  upload_size: number | null;
}

async function episodeRow(db: PoolClient, id: string): Promise<OwnRow | null> {
  const { rows } = await db.query<OwnRow>(
    `SELECT e.origin, e.status, e.removed, e.audio_rev, e.cover_rev, e.queued_at,
            u.size::float8 AS upload_size
     FROM listen_episode e LEFT JOIN listen_upload u ON u.episode_id = e.id
     WHERE e.id = $1`,
    [id],
  );
  return rows.at(0) ?? null;
}

async function insertUpload(
  db: PoolClient,
  input: { id: string; fileName: string; size: number },
  at: Instant,
): Promise<void> {
  await db.query(
    `INSERT INTO listen_upload (episode_id, file_name, size, received, created_at, updated_at)
     VALUES ($1, $2, $3, 0, $4, $4)
     ON CONFLICT (episode_id) DO UPDATE
     SET file_name = EXCLUDED.file_name, size = EXCLUDED.size, received = 0,
         created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at`,
    [input.id, input.fileName, input.size, at],
  );
}

async function requeue(
  db: PoolClient,
  id: string,
  queuedAt: Instant,
): Promise<void> {
  await db.query(
    `UPDATE listen_episode
     SET removed = FALSE, status = 'queued', progress = 0, error = NULL, duplicate_of = NULL,
         queued_at = $2, updated_at = $3
     WHERE id = $1`,
    [id, queuedAt, now()],
  );
}

async function hasLiveTakeaways(
  db: PoolClient,
  episodeId: string,
): Promise<boolean> {
  const { rows } = await db.query<{ live: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM listen_takeaway WHERE episode_id = $1 AND deleted_at IS NULL
     ) AS live`,
    [episodeId],
  );
  return rows.at(0)?.live === true;
}

/** Строка выпуска целиком: надгробия его выводов уходят первыми, иначе не пустит внешний ключ. */
async function purge(db: PoolClient, id: string): Promise<void> {
  await db.query("DELETE FROM listen_takeaway WHERE episode_id = $1", [id]);
  await db.query("DELETE FROM listen_episode WHERE id = $1", [id]);
}

/** Удалённый выпуск, у которого не осталось живых выводов, стирается вместе с обложкой. */
async function purgeOrphan(
  db: PoolClient,
  episodeId: string,
): Promise<{ id: string; coverRev: string | null } | null> {
  const own = await episodeRow(db, episodeId);
  if (own === null || !own.removed || (await hasLiveTakeaways(db, episodeId))) {
    return null;
  }
  await purge(db, episodeId);
  return { id: episodeId, coverRev: own.cover_rev };
}

interface TakeawayRow {
  id: string;
  episode_id: string;
  text: string;
  timecode_sec: number | null;
  created_at: Instant;
  updated_at: Instant;
  deleted_at: Instant | null;
}

async function takeawayRow(
  db: PoolClient,
  id: string,
): Promise<TakeawayRow | null> {
  const { rows } = await db.query<TakeawayRow>(
    "SELECT * FROM listen_takeaway WHERE id = $1",
    [id],
  );
  return rows.at(0) ?? null;
}

function takeawayOf(row: TakeawayRow): Takeaway {
  return {
    id: row.id,
    episodeId: row.episode_id,
    text: row.text,
    timecodeSec: row.timecode_sec,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface SettingsRow {
  speed: number;
  speed_at: Instant;
}

interface PlaybackRow {
  device_id: string;
  episode_id: string;
  at: Instant;
}

function now(): Instant {
  return new Date().toISOString();
}
