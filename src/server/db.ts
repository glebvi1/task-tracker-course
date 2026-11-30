import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import * as v from "valibot";

import type {
  Capture,
  CaptureStatus,
  Contact,
  Day,
  Draft,
  Goal,
  GoalActionBrief,
  GoalLinkDecision,
  GoalLinkKind,
  GoalLinkProposal,
  GoalLinkState,
  GoalPeriod,
  GoalWeeklyReport,
  GoalStatus,
  Instant,
  JournalEntry,
  MentorRole,
  OwnerContext,
  OwnerContextKind,
  Project,
  ProjectContext,
  ProjectContextKind,
  RecurFreq,
  RecurLanding,
  Recurrence,
  Report,
  ReportFacts,
  ReportKind,
  Source,
  Sprint,
  Task,
  TaskLog,
  TaskStatus,
} from "#src/domain/model.ts";
import { GoalActionBriefSchema } from "#src/domain/model.ts";
import { taskPlan } from "#src/domain/task-plan.ts";
import { isDay, weekStart } from "#src/domain/time.ts";
import { HttpError } from "#src/server/auth/guard.ts";
import { config } from "#src/server/config.ts";
import { migrateTaskWeek } from "#src/server/task-week.ts";

// Слой Postgres: пул, идемпотентная инициализация схемы и типобезопасный репозиторий `store`.
// Паттерн тот же, что в `service/Repetitor`: `CREATE TABLE IF NOT EXISTS` под advisory-lock,
// временны́е метки — строками (день `YYYY-MM-DD`, момент — ISO UTC), чтобы не зависеть от
// часового пояса сервера и переносить дамп копией.

// Пул не открывает соединение до первого запроса — создавать его на импорте безопасно
// (юнит-тесты чистых функций тянут модуль, но без живого Postgres не падают).
const rawPool = new pg.Pool(
  config.databaseUrl ? { connectionString: config.databaseUrl } : {},
);
export const wikiClient = new AsyncLocalStorage<pg.PoolClient>();
export const wikiPool = rawPool;
export const pool = {
  query<T extends pg.QueryResultRow>(sql: string, args?: unknown[]) {
    return (wikiClient.getStore() ?? rawPool).query<T>(sql, args);
  },
  connect() {
    return rawPool.connect();
  },
  end() {
    return rawPool.end();
  },
};

const SCHEMA_LOCK_KEY = 771_204_311;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS project (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  archived   BOOLEAN NOT NULL DEFAULT FALSE,
  system     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TEXT NOT NULL
);
-- Колонка добавлена после первого релиза: на уже созданной таблице CREATE TABLE IF NOT EXISTS
-- ничего не меняет, поэтому досоздаём её отдельно.
ALTER TABLE project ADD COLUMN IF NOT EXISTS system BOOLEAN NOT NULL DEFAULT FALSE;

-- Цель относится к календарному месяцу или году и всегда принадлежит проекту. Начало
-- периода нормализовано до первого числа: выборка одного периода остаётся простой и не
-- требует хранить вычисляемую дату конца.
CREATE TABLE IF NOT EXISTS goal (
  id                   TEXT PRIMARY KEY,
  project_id           TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  period               TEXT NOT NULL CHECK (period IN ('month', 'year')),
  starts_on            TEXT NOT NULL,
  description          TEXT NOT NULL,
  completion_criterion TEXT NOT NULL,
  status               TEXT NOT NULL CHECK (status IN ('active', 'done')),
  created_at           TEXT NOT NULL,
  done_at              TEXT,
  CHECK (
    starts_on ~ '^[0-9]{4}-(0[1-9]|1[0-2])-01$'
    AND (period = 'month' OR starts_on ~ '^[0-9]{4}-01-01$')
  ),
  CHECK ((status = 'done') = (done_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_goal_project ON goal(project_id);
CREATE INDEX IF NOT EXISTS idx_goal_period ON goal(period, starts_on);

-- Спринт — список задач внутри проекта. Стадию (прошлый/текущий/будущий) не храним:
-- она однозначно выводится из дат, а второе хранилище правды пришлось бы чинить.
CREATE TABLE IF NOT EXISTS sprint (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  title      TEXT NOT NULL DEFAULT '',
  starts_on  TEXT NOT NULL,
  ends_on    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sprint_project ON sprint(project_id);

CREATE TABLE IF NOT EXISTS task (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  sprint_id         TEXT REFERENCES sprint(id) ON DELETE SET NULL,
  title             TEXT NOT NULL,
  status            TEXT NOT NULL,
  planned_for       TEXT,
  remind_on         TEXT,
  remind_time       TEXT,
  event_on          TEXT,
  event_time        TEXT,
  calendar_event_id TEXT UNIQUE,
  created_at        TEXT NOT NULL,
  done_at           TEXT,
  source            TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_project ON task(project_id);
CREATE INDEX IF NOT EXISTS idx_task_sprint ON task(sprint_id);
CREATE INDEX IF NOT EXISTS idx_task_planned ON task(planned_for);
CREATE INDEX IF NOT EXISTS idx_task_remind ON task(remind_on);
CREATE INDEX IF NOT EXISTS idx_task_event ON task(event_on);

-- Лог задачи: «что сделал, где застрял, чем закрыл». Именно это читает ментор при разборе,
-- поэтому пополняется и из веба, и голосом, и хранится записями с датой, а не одним полем.
CREATE TABLE IF NOT EXISTS task_log (
  id      TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  at      TEXT NOT NULL,
  text    TEXT NOT NULL,
  source  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_log_task ON task_log(task_id);
CREATE INDEX IF NOT EXISTS idx_task_log_at ON task_log(at);

-- Вечерний дневник «как прошёл день». Отдельно от логов задач: это контекст про человека,
-- а не про задачу, и вечерний отчёт триггерится именно появлением записи за сегодня.
CREATE TABLE IF NOT EXISTS journal (
  id     TEXT PRIMARY KEY,
  day    TEXT NOT NULL,
  at     TEXT NOT NULL,
  text   TEXT NOT NULL,
  source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_journal_day ON journal(day);
ALTER TABLE journal ADD COLUMN IF NOT EXISTS request_id TEXT UNIQUE;

CREATE TABLE IF NOT EXISTS mentor_role (
  id      TEXT PRIMARY KEY,
  slot    INTEGER NOT NULL UNIQUE,
  name    TEXT NOT NULL,
  persona TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE
);
-- Основная роль — та, чьим голосом разбор приходит чаще прочих. Колонка добавлена после
-- первого релиза, поэтому досоздаётся отдельно. Имя не primary: это слово зарезервировано.
ALTER TABLE mentor_role ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE;
-- Основная ровно одна: частичный уникальный индекс не даёт развести две таких роли даже
-- при гонке двух запросов, а setPrimaryRole снимает флаг с прежней в одной транзакции.
CREATE UNIQUE INDEX IF NOT EXISTS idx_mentor_role_primary
  ON mentor_role((is_primary)) WHERE is_primary;

-- Справочный материал проекта: приложенные файлы и зеркала гугл-таблиц. Текст таблицы
-- материализуется при подключении и обновляется суточной синхронизацией — так отказ Google
-- не обрезает разбор ментора, а сборка отчёта не ходит в сеть.
CREATE TABLE IF NOT EXISTS project_context (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  name       TEXT NOT NULL,
  source_url TEXT NOT NULL DEFAULT '',
  text       TEXT NOT NULL,
  chars      INTEGER NOT NULL,
  enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  synced_at  TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_project_context_project ON project_context(project_id);

-- Общий контекст про владельца: кто он, чем занят, что для него важно. В отличие от
-- материалов проекта подмешивается в КАЖДЫЙ промпт — и в разбор речи, и в любой отчёт, —
-- потому что объясняет не задачу, а человека, который её завёл.
--
-- Две разновидности в одной таблице: note — то, что он написал руками (ровно одна строка),
-- file — приложенные материалы. Разделять их на две таблицы было бы делением по способу
-- ввода, а не по смыслу: в промпт они уходят одинаково.
CREATE TABLE IF NOT EXISTS owner_context (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  name       TEXT NOT NULL,
  text       TEXT NOT NULL,
  chars      INTEGER NOT NULL,
  enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TEXT NOT NULL
);
-- Заметка ровно одна: частичный уникальный индекс делает её сохранение обычным апсертом,
-- а не парой «прочитать и решить, вставлять или обновлять».
CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_context_note
  ON owner_context(kind) WHERE kind = 'note';

-- Правки промптов, сделанные владельцем. Хранятся ТОЛЬКО отличия от умолчания: умолчание
-- живёт в коде (mentor/text.ts), и «вернуть исходный» — это удаление строки, а не попытка
-- вспомнить прежний текст. Иначе правка умолчания в коде не доезжала бы до уже правленого
-- промпта, и два источника правды разъехались бы молча.
CREATE TABLE IF NOT EXISTS prompt_text (
  key        TEXT PRIMARY KEY,
  text       TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Правило повторения: заводится один раз и материализуется задачами вперёд. Даты вхождений
-- считает чистая функция occurrences от starts_on, «следующий запуск» не храним — указатель
-- пришлось бы двигать фоновым процессом, и пропущенный прогон разрывал бы цепочку.
CREATE TABLE IF NOT EXISTS recurrence (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  freq       TEXT NOT NULL,
  starts_on  TEXT NOT NULL,
  ends_on    TEXT,
  lands_as   TEXT NOT NULL DEFAULT 'remind',
  at_time    TEXT,
  origin     TEXT UNIQUE,
  enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recurrence_project ON recurrence(project_id);

CREATE TABLE IF NOT EXISTS routine (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS routine_check (
  id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL REFERENCES routine(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  done BOOLEAN NOT NULL,
  UNIQUE(routine_id,day)
);
ALTER TABLE task ADD COLUMN IF NOT EXISTS routine_id TEXT REFERENCES routine(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_task_routine ON task(routine_id) WHERE routine_id IS NOT NULL;
CREATE OR REPLACE FUNCTION detach_moved_routine_task() RETURNS TRIGGER AS $routine$
BEGIN
  -- Перенос обычной карточки не переносит ежедневную привычку на другой день.
  IF NEW.planned_for IS DISTINCT FROM OLD.planned_for OR NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    NEW.routine_id := NULL;
  END IF;
  RETURN NEW;
END
$routine$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS detach_moved_routine_task ON task;
CREATE TRIGGER detach_moved_routine_task BEFORE UPDATE ON task FOR EACH ROW
EXECUTE FUNCTION detach_moved_routine_task();
CREATE OR REPLACE FUNCTION sync_routine_task_check() RETURNS TRIGGER AS $routine$
BEGIN
  IF NEW.routine_id IS NOT NULL AND NEW.planned_for IS NOT NULL THEN
    INSERT INTO routine_check(id,routine_id,day,done)
    VALUES(NEW.routine_id||':'||NEW.planned_for,NEW.routine_id,NEW.planned_for,NEW.status='done')
    ON CONFLICT(routine_id,day) DO UPDATE SET done=EXCLUDED.done
      WHERE routine_check.done IS DISTINCT FROM EXCLUDED.done;
  END IF;
  RETURN NULL;
END
$routine$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS sync_routine_task_check ON task;
CREATE TRIGGER sync_routine_task_check AFTER INSERT OR UPDATE OF status,routine_id ON task
FOR EACH ROW EXECUTE FUNCTION sync_routine_task_check();

-- Задача, порождённая правилом. SET NULL, а не каскад: удаление правила не должно стирать
-- историю уже сделанных поздравлений.
ALTER TABLE task ADD COLUMN IF NOT EXISTS recurrence_id TEXT
  REFERENCES recurrence(id) ON DELETE SET NULL;
ALTER TABLE task ADD COLUMN IF NOT EXISTS occurrence_on TEXT;
-- Идемпотентность материализации живёт в БД, а не в памяти прогона: повторный запуск в тот
-- же день не заводит второе вхождение.
CREATE UNIQUE INDEX IF NOT EXISTS idx_task_occurrence
  ON task(recurrence_id, occurrence_on) WHERE recurrence_id IS NOT NULL;

-- Версионный журнал нужен отчётам, собираемым после фактического среза. Обычные таблицы
-- хранят только текущее состояние, поэтому без журнала поздняя правка или каскадное удаление
-- переписали бы уже завершённую неделю ещё до первой сборки её неизменяемого снимка.
CREATE TABLE IF NOT EXISTS goal_report_audit_meta (
  singleton  BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  started_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS goal_report_entity_version (
  sequence    BIGSERIAL PRIMARY KEY,
  entity      TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  action      TEXT NOT NULL CHECK (action IN ('present','deleted')),
  snapshot    JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_goal_report_entity_version_at
  ON goal_report_entity_version(entity, entity_id, recorded_at DESC, sequence DESC);

CREATE OR REPLACE FUNCTION goal_report_audit_timestamp() RETURNS TEXT AS $audit$
  SELECT to_char(
    clock_timestamp() AT TIME ZONE 'UTC',
    'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
  )
$audit$ LANGUAGE SQL;

CREATE OR REPLACE FUNCTION record_goal_report_entity_version() RETURNS TRIGGER AS $audit$
DECLARE
  body JSONB;
  stamp TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    body := to_jsonb(OLD);
  ELSE
    body := to_jsonb(NEW);
  END IF;

  IF TG_OP = 'INSERT' THEN
    stamp := COALESCE(body ->> 'created_at', body ->> 'at', goal_report_audit_timestamp());
  ELSE
    stamp := goal_report_audit_timestamp();
  END IF;

  INSERT INTO goal_report_entity_version(entity, entity_id, recorded_at, action, snapshot)
  VALUES (
    TG_TABLE_NAME,
    body ->> 'id',
    stamp,
    CASE WHEN TG_OP = 'DELETE' THEN 'deleted' ELSE 'present' END,
    body
  );
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$audit$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS goal_report_audit ON project;
CREATE TRIGGER goal_report_audit AFTER INSERT OR UPDATE OR DELETE ON project
  FOR EACH ROW EXECUTE FUNCTION record_goal_report_entity_version();
DROP TRIGGER IF EXISTS goal_report_audit ON goal;
CREATE TRIGGER goal_report_audit AFTER INSERT OR UPDATE OR DELETE ON goal
  FOR EACH ROW EXECUTE FUNCTION record_goal_report_entity_version();
DROP TRIGGER IF EXISTS goal_report_audit ON sprint;
CREATE TRIGGER goal_report_audit AFTER INSERT OR UPDATE OR DELETE ON sprint
  FOR EACH ROW EXECUTE FUNCTION record_goal_report_entity_version();
DROP TRIGGER IF EXISTS goal_report_audit ON task;
CREATE TRIGGER goal_report_audit AFTER INSERT OR UPDATE OR DELETE ON task
  FOR EACH ROW EXECUTE FUNCTION record_goal_report_entity_version();
DROP TRIGGER IF EXISTS goal_report_audit ON task_log;
CREATE TRIGGER goal_report_audit AFTER INSERT OR UPDATE OR DELETE ON task_log
  FOR EACH ROW EXECUTE FUNCTION record_goal_report_entity_version();
DROP TRIGGER IF EXISTS goal_report_audit ON journal;
CREATE TRIGGER goal_report_audit AFTER INSERT OR UPDATE OR DELETE ON journal
  FOR EACH ROW EXECUTE FUNCTION record_goal_report_entity_version();
DROP TRIGGER IF EXISTS goal_report_audit ON project_context;
CREATE TRIGGER goal_report_audit AFTER INSERT OR UPDATE OR DELETE ON project_context
  FOR EACH ROW EXECUTE FUNCTION record_goal_report_entity_version();
DROP TRIGGER IF EXISTS goal_report_audit ON owner_context;
CREATE TRIGGER goal_report_audit AFTER INSERT OR UPDATE OR DELETE ON owner_context
  FOR EACH ROW EXECUTE FUNCTION record_goal_report_entity_version();

INSERT INTO goal_report_audit_meta(singleton, started_at)
VALUES (TRUE, goal_report_audit_timestamp()) ON CONFLICT (singleton) DO NOTHING;

-- Первый запуск не может восстановить прежние редакции уже существующих строк. Он создаёт
-- baseline из текущего состояния; точная темпоральность начинается с поля started_at выше.
INSERT INTO goal_report_entity_version(entity, entity_id, recorded_at, action, snapshot)
SELECT 'project', id, created_at, 'present', to_jsonb(t) FROM project t
WHERE NOT EXISTS (
  SELECT 1 FROM goal_report_entity_version v WHERE v.entity = 'project' AND v.entity_id = t.id
);
INSERT INTO goal_report_entity_version(entity, entity_id, recorded_at, action, snapshot)
SELECT 'goal', id, created_at, 'present', to_jsonb(t) FROM goal t
WHERE NOT EXISTS (
  SELECT 1 FROM goal_report_entity_version v WHERE v.entity = 'goal' AND v.entity_id = t.id
);
INSERT INTO goal_report_entity_version(entity, entity_id, recorded_at, action, snapshot)
SELECT 'sprint', id, created_at, 'present', to_jsonb(t) FROM sprint t
WHERE NOT EXISTS (
  SELECT 1 FROM goal_report_entity_version v WHERE v.entity = 'sprint' AND v.entity_id = t.id
);
INSERT INTO goal_report_entity_version(entity, entity_id, recorded_at, action, snapshot)
SELECT 'task', id, created_at, 'present', to_jsonb(t) FROM task t
WHERE NOT EXISTS (
  SELECT 1 FROM goal_report_entity_version v WHERE v.entity = 'task' AND v.entity_id = t.id
);
INSERT INTO goal_report_entity_version(entity, entity_id, recorded_at, action, snapshot)
SELECT 'task_log', id, at, 'present', to_jsonb(t) FROM task_log t
WHERE NOT EXISTS (
  SELECT 1 FROM goal_report_entity_version v WHERE v.entity = 'task_log' AND v.entity_id = t.id
);
INSERT INTO goal_report_entity_version(entity, entity_id, recorded_at, action, snapshot)
SELECT 'journal', id, at, 'present', to_jsonb(t) FROM journal t
WHERE NOT EXISTS (
  SELECT 1 FROM goal_report_entity_version v WHERE v.entity = 'journal' AND v.entity_id = t.id
);
INSERT INTO goal_report_entity_version(entity, entity_id, recorded_at, action, snapshot)
SELECT 'project_context', id, created_at, 'present', to_jsonb(t) FROM project_context t
WHERE NOT EXISTS (
  SELECT 1 FROM goal_report_entity_version v
  WHERE v.entity = 'project_context' AND v.entity_id = t.id
);
INSERT INTO goal_report_entity_version(entity, entity_id, recorded_at, action, snapshot)
SELECT 'owner_context', id, created_at, 'present', to_jsonb(t) FROM owner_context t
WHERE NOT EXISTS (
  SELECT 1 FROM goal_report_entity_version v
  WHERE v.entity = 'owner_context' AND v.entity_id = t.id
);

CREATE TABLE IF NOT EXISTS report (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  day         TEXT NOT NULL,
  role_name   TEXT NOT NULL,
  facts       JSONB NOT NULL,
  mentor_text TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_report_day ON report(kind, day);
-- Выборка отрезком дней (календарь) идёт без вида отчёта, а составной индекс выше ведёт
-- по kind — по одному дню он не работает.
CREATE INDEX IF NOT EXISTS idx_report_day_only ON report(day);

-- Недельный отчёт по целям — отдельный неизменяемый снимок. Старый report хранит другой
-- пользовательский сценарий и допускает несколько сборок периода, поэтому расширять его
-- означало бы унаследовать изменяемость как раз там, где история обязана быть однозначной.
CREATE TABLE IF NOT EXISTS goal_weekly_report (
  id           TEXT PRIMARY KEY,
  period_start TEXT NOT NULL UNIQUE,
  period_end   TEXT NOT NULL,
  cutoff_at    TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  snapshot     JSONB NOT NULL,
  input_snapshot JSONB NOT NULL,
  prompt_version TEXT NOT NULL,
  generator    JSONB NOT NULL
);
ALTER TABLE goal_weekly_report
  ADD COLUMN IF NOT EXISTS input_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE goal_weekly_report
  ADD COLUMN IF NOT EXISTS prompt_version TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE goal_weekly_report
  ADD COLUMN IF NOT EXISTS generator JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS idx_goal_weekly_report_generated
  ON goal_weekly_report(generated_at DESC);

-- Полноценный продукт хранится рядом с черновым архивом: старая схема остаётся пригодной
-- для отката приложения, а два горизонта одной недели получают собственные снимки.
CREATE TABLE IF NOT EXISTS goal_weekly_report_v2 (
  id             TEXT PRIMARY KEY,
  period_start   TEXT NOT NULL,
  period_end     TEXT NOT NULL,
  cutoff_at      TEXT NOT NULL,
  generated_at   TEXT NOT NULL,
  horizon        TEXT NOT NULL CHECK (horizon IN ('month','year')),
  snapshot       JSONB NOT NULL,
  input_snapshot JSONB NOT NULL,
  prompt_version TEXT NOT NULL,
  generator      JSONB NOT NULL,
  UNIQUE (period_start, horizon)
);
CREATE INDEX IF NOT EXISTS idx_goal_weekly_report_v2_generated
  ON goal_weekly_report_v2(horizon, generated_at DESC);

-- Короткий план — производная конкретного полного снимка, а не новая версия фактов.
-- Полный v2 остаётся неизменяемым и пригодным для отдельного подробного просмотра.
CREATE TABLE IF NOT EXISTS goal_weekly_report_brief_v1 (
  source_report_id TEXT NOT NULL REFERENCES goal_weekly_report_v2(id),
  schema_version   TEXT NOT NULL,
  generated_at     TEXT NOT NULL,
  snapshot         JSONB NOT NULL,
  prompt_version   TEXT NOT NULL,
  generator        JSONB NOT NULL,
  PRIMARY KEY (source_report_id, schema_version)
);

-- Доставка изменяема отдельно от неизменяемого отчёта. Lease возвращает зависший sending
-- в работу после падения процесса между отправкой и подтверждением.
CREATE TABLE IF NOT EXISTS goal_weekly_delivery (
  report_id          TEXT PRIMARY KEY REFERENCES goal_weekly_report(id),
  state              TEXT NOT NULL CHECK (state IN ('pending','sending','sent')),
  attempts           INTEGER NOT NULL DEFAULT 0,
  lease_until        TEXT,
  telegram_message_id BIGINT,
  sent_at            TEXT,
  last_error         TEXT NOT NULL DEFAULT ''
);

-- Один воскресный прогон доставляет оба горизонта одним сообщением. Старый outbox остаётся
-- для истории первой версии, но новые отправки дедуплицируются по неделе, а не по отчёту.
CREATE TABLE IF NOT EXISTS goal_report_delivery_v2 (
  period_start       TEXT PRIMARY KEY,
  report_ids         JSONB NOT NULL,
  state              TEXT NOT NULL CHECK (state IN ('pending','sending','sent')),
  attempts           INTEGER NOT NULL DEFAULT 0,
  lease_until        TEXT,
  telegram_message_id BIGINT,
  sent_at            TEXT,
  last_error         TEXT NOT NULL DEFAULT ''
);

-- Предложение и решения разделены: снимок отчёта неизменяем, а подтверждение влияет только
-- на будущие разборы. Журнал решений позволяет поздней сборке восстановить состояние на срез.
CREATE TABLE IF NOT EXISTS goal_link (
  id             TEXT PRIMARY KEY,
  kind           TEXT NOT NULL CHECK (kind IN ('task-goal','goal-goal')),
  source_id      TEXT NOT NULL,
  target_goal_id TEXT NOT NULL,
  reason         TEXT NOT NULL,
  evidence       TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  UNIQUE (kind, source_id, target_goal_id)
);
CREATE TABLE IF NOT EXISTS goal_link_decision (
  sequence   BIGSERIAL PRIMARY KEY,
  link_id    TEXT NOT NULL REFERENCES goal_link(id) ON DELETE CASCADE,
  decision   TEXT NOT NULL CHECK (decision IN ('confirmed','rejected')),
  decided_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_goal_link_decision_latest
  ON goal_link_decision(link_id, decided_at DESC, sequence DESC);

-- Черновик разбора голосовухи: «вот что я понял» до подтверждения. Живёт в БД, а не в памяти,
-- чтобы перезапуск бота не терял неподтверждённую карточку.
CREATE TABLE IF NOT EXISTS capture (
  id              TEXT PRIMARY KEY,
  at              TEXT NOT NULL,
  transcript      TEXT NOT NULL,
  draft           JSONB NOT NULL,
  status          TEXT NOT NULL,
  chat_message_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_capture_status ON capture(status, at);

-- Зеркало CRM-таблицы (гугл-таблица нетворкинга). Перезаписывается целиком при синхронизации.
CREATE TABLE IF NOT EXISTS contact (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  telegram  TEXT NOT NULL DEFAULT '',
  birthday  TEXT,
  note      TEXT NOT NULL DEFAULT '',
  synced_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contact_birthday ON contact(birthday);
-- Устойчивый ключ человека между прогонами: без него зеркало перезаписывалось бы целиком и
-- «появился новый» было бы не отличить от «прогон прошёл».
ALTER TABLE contact ADD COLUMN IF NOT EXISTS key TEXT;
ALTER TABLE contact ADD COLUMN IF NOT EXISTS first_seen_at TEXT;
-- Единственная миграция данных в схеме: инструмента миграций нет, а без ключа все уже
-- известные люди на первом же прогоне сошли бы за новых и разом получили бы поздравления.
UPDATE contact SET key = id WHERE key IS NULL;
UPDATE contact SET first_seen_at = synced_at WHERE first_seen_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_contact_key ON contact(key);

-- Отметки прогонов планировщика. Первичный ключ (вид, день) делает отправку идемпотентной:
-- перезапуск процесса в 08:05 не пришлёт второй утренний отчёт.
CREATE TABLE IF NOT EXISTS job_run (
  kind    TEXT NOT NULL,
  day     TEXT NOT NULL,
  ran_at  TEXT NOT NULL,
  PRIMARY KEY (kind, day)
);

-- Пинки по напоминаниям: одно напоминание — одно сообщение с кнопками «сделано / не сделано».
-- Ключ (задача, день, слот) делает отправку идемпотентной, а answered_at гасит следующие
-- слоты дня: нажал кнопку утром — днём и вечером уже не дёргаем. Идентификатор сообщения
-- нужен, чтобы после ответа переписать карточку и снять с неё кнопки: пинков за день до трёх,
-- и живые кнопки на предыдущих сообщениях были бы ловушкой.
CREATE TABLE IF NOT EXISTS remind_ping (
  task_id     TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  day         TEXT NOT NULL,
  slot        TEXT NOT NULL,
  sent_at     TEXT NOT NULL,
  message_id  INTEGER,
  answered_at TEXT,
  answer      TEXT,
  PRIMARY KEY (task_id, day, slot)
);
CREATE INDEX IF NOT EXISTS idx_remind_ping_day ON remind_ping(day);

-- Мелкое служебное состояние: offset long-polling Телеграма, время последней синхронизации.
CREATE TABLE IF NOT EXISTS kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export async function initDb(): Promise<void> {
  if (!config.databaseUrl) {
    throw new Error("DATABASE_URL не задан — Postgres не сконфигурирован");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [SCHEMA_LOCK_KEY]);
    await client.query(SCHEMA);
    const { initWikiDb } = await import("#src/server/wiki-db.ts");
    await initWikiDb(client);
    await migrateTaskWeek(client);
    await client.query("COMMIT");
  } catch (e: unknown) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

export async function closeDb(): Promise<void> {
  await pool.end();
}

/** Короткая живая проба для readiness: процесс без доступной БД не является здоровым core. */
export async function dbHealthy(): Promise<boolean> {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

/** Короткий id: попадает в `callback_data` Телеграма (лимит 64 байта) и в промпт модели. */
export function newId(): string {
  return randomUUID().replaceAll("-", "").slice(0, 12);
}

function now(): Instant {
  return new Date().toISOString();
}

async function entityRowsAt<T>(
  entity: string,
  cutoffAt: Instant,
): Promise<T[]> {
  const { rows } = await pool.query<EntityVersionRow<T>>(
    `WITH latest AS (
       SELECT DISTINCT ON (entity_id) entity_id, action, snapshot
       FROM goal_report_entity_version
       WHERE entity = $1 AND recorded_at < $2
       ORDER BY entity_id, recorded_at DESC, sequence DESC
     )
     SELECT action, snapshot FROM latest
     WHERE action = 'present'`,
    [entity, cutoffAt],
  );
  return rows.map(function snapshot(row) {
    return row.snapshot;
  });
}

// ─── Репозиторий ───────────────────────────────────────────────────────────────

export const store = {
  // ── Проекты ──────────────────────────────────────────────────────────────────

  async projects(): Promise<Project[]> {
    const { rows } = await pool.query<ProjectRow>(
      // Служебные проекты уходят в конец списка: они нужны системе, а не глазам.
      "SELECT * FROM project ORDER BY archived, system, created_at",
    );
    return rows.map(rowToProject);
  },

  async createProject(
    name: string,
    note = "",
    system = false,
  ): Promise<Project> {
    const project: Project = {
      id: newId(),
      name,
      note,
      archived: false,
      system,
      createdAt: now(),
    };
    await pool.query(
      `INSERT INTO project (id, name, note, archived, system, created_at)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        project.id,
        project.name,
        project.note,
        project.archived,
        project.system,
        project.createdAt,
      ],
    );
    return project;
  },

  async updateProject(
    id: string,
    patch: Partial<Pick<Project, "name" | "note" | "archived">>,
  ): Promise<Project | null> {
    const { rows } = await pool.query<ProjectRow>(
      `UPDATE project SET
         name     = COALESCE($2, name),
         note     = COALESCE($3, note),
         archived = COALESCE($4, archived)
       WHERE id = $1 RETURNING *`,
      [id, patch.name ?? null, patch.note ?? null, patch.archived ?? null],
    );
    const row = rows.at(0);
    return row ? rowToProject(row) : null;
  },

  async deleteProject(id: string): Promise<void> {
    await pool.query("DELETE FROM project WHERE id = $1", [id]);
  },

  // ── Цели ─────────────────────────────────────────────────────────────────────

  async goals(): Promise<Goal[]> {
    const { rows } = await pool.query<GoalRow>(
      "SELECT * FROM goal ORDER BY starts_on, created_at",
    );
    return rows.map(rowToGoal);
  },

  async goal(id: string): Promise<Goal | null> {
    const { rows } = await pool.query<GoalRow>(
      "SELECT * FROM goal WHERE id = $1",
      [id],
    );
    const row = rows.at(0);
    return row ? rowToGoal(row) : null;
  },

  async createGoal(input: GoalInput): Promise<Goal> {
    const status = input.status ?? "active";
    const createdAt = now();
    const goal: Goal = {
      id: newId(),
      projectId: input.projectId,
      period: input.period,
      startsOn: input.startsOn,
      description: input.description,
      completionCriterion: input.completionCriterion,
      status,
      createdAt,
      doneAt: status === "done" ? createdAt : null,
    };
    await pool.query(
      `INSERT INTO goal (id, project_id, period, starts_on, description,
                         completion_criterion, status, created_at, done_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        goal.id,
        goal.projectId,
        goal.period,
        goal.startsOn,
        goal.description,
        goal.completionCriterion,
        goal.status,
        goal.createdAt,
        goal.doneAt,
      ],
    );
    return goal;
  },

  async updateGoal(id: string, patch: GoalPatch): Promise<Goal | null> {
    const sets: string[] = [];
    const values: unknown[] = [id];
    for (const [column, value] of goalPatchColumns(patch)) {
      values.push(value);
      sets.push(`${column} = $${String(values.length)}`);
    }
    if (sets.length === 0) {
      return this.goal(id);
    }
    const { rows } = await pool.query<GoalRow>(
      `UPDATE goal SET ${sets.join(", ")} WHERE id = $1 RETURNING *`,
      values,
    );
    const row = rows.at(0);
    return row ? rowToGoal(row) : null;
  },

  async deleteGoal(id: string): Promise<void> {
    await pool.query("DELETE FROM goal WHERE id = $1", [id]);
  },

  // ── Спринты ──────────────────────────────────────────────────────────────────

  async sprints(): Promise<Sprint[]> {
    const { rows } = await pool.query<SprintRow>(
      "SELECT * FROM sprint ORDER BY starts_on, created_at",
    );
    return rows.map(rowToSprint);
  },

  async createSprint(
    projectId: string,
    startsOn: Day,
    endsOn: Day,
    title = "",
  ): Promise<Sprint> {
    const sprint: Sprint = {
      id: newId(),
      projectId,
      title,
      startsOn,
      endsOn,
      createdAt: now(),
    };
    await pool.query(
      `INSERT INTO sprint (id, project_id, title, starts_on, ends_on, created_at)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        sprint.id,
        sprint.projectId,
        sprint.title,
        sprint.startsOn,
        sprint.endsOn,
        sprint.createdAt,
      ],
    );
    return sprint;
  },

  async updateSprint(
    id: string,
    patch: Partial<Pick<Sprint, "title" | "startsOn" | "endsOn">>,
  ): Promise<Sprint | null> {
    const { rows } = await pool.query<SprintRow>(
      `UPDATE sprint SET
         title     = COALESCE($2, title),
         starts_on = COALESCE($3, starts_on),
         ends_on   = COALESCE($4, ends_on)
       WHERE id = $1 RETURNING *`,
      [id, patch.title ?? null, patch.startsOn ?? null, patch.endsOn ?? null],
    );
    const row = rows.at(0);
    return row ? rowToSprint(row) : null;
  },

  async deleteSprint(id: string): Promise<void> {
    await pool.query("DELETE FROM sprint WHERE id = $1", [id]);
  },

  async sprint(id: string): Promise<Sprint | null> {
    const { rows } = await pool.query<SprintRow>(
      "SELECT * FROM sprint WHERE id = $1",
      [id],
    );
    const row = rows.at(0);
    return row ? rowToSprint(row) : null;
  },

  /** Идущий спринт проекта — тот, в чей отрезок попадает день. */
  async currentSprint(projectId: string, day: Day): Promise<Sprint | null> {
    const { rows } = await pool.query<SprintRow>(
      `SELECT * FROM sprint
       WHERE project_id = $1 AND starts_on <= $2 AND ends_on >= $2
       ORDER BY starts_on LIMIT 1`,
      [projectId, day],
    );
    const row = rows.at(0);
    return row ? rowToSprint(row) : null;
  },

  // ── Задачи ───────────────────────────────────────────────────────────────────

  async tasks(): Promise<Task[]> {
    const { rows } = await pool.query<TaskRow>(
      "SELECT * FROM task ORDER BY created_at",
    );
    return rows.map(rowToTask);
  },

  async task(id: string): Promise<Task | null> {
    const { rows } = await pool.query<TaskRow>(
      "SELECT * FROM task WHERE id = $1",
      [id],
    );
    const row = rows.at(0);
    return row ? rowToTask(row) : null;
  },

  async createTask(input: TaskInput): Promise<Task> {
    const plannedWeek = await normalizedTaskWeek({}, input);
    const task: Task = {
      id: newId(),
      projectId: input.projectId,
      sprintId: input.sprintId ?? null,
      title: input.title,
      status: input.status ?? "backlog",
      plannedFor: input.plannedFor ?? null,
      plannedWeek,
      remindOn: input.remindOn ?? null,
      remindTime: input.remindTime ?? null,
      eventOn: input.eventOn ?? null,
      eventTime: input.eventTime ?? null,
      calendarEventId: input.calendarEventId ?? null,
      recurrenceId: input.recurrenceId ?? null,
      occurrenceOn: input.occurrenceOn ?? null,
      createdAt: now(),
      doneAt: null,
      source: input.source,
    };
    await pool.query(
      `INSERT INTO task (id, project_id, sprint_id, title, status, planned_for,
                         remind_on, remind_time, event_on, event_time,
                         calendar_event_id, recurrence_id, occurrence_on,
                         created_at, done_at, source, planned_week)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [
        task.id,
        task.projectId,
        task.sprintId,
        task.title,
        task.status,
        task.plannedFor,
        task.remindOn,
        task.remindTime,
        task.eventOn,
        task.eventTime,
        task.calendarEventId,
        task.recurrenceId,
        task.occurrenceOn,
        task.createdAt,
        task.doneAt,
        task.source,
        plannedWeek,
      ],
    );
    return task;
  },

  /**
   * Частичное обновление. `undefined` в поле = «не трогать», `null` = «очистить»: без этого
   * различения нельзя снять напоминание или выкинуть задачу из спринта.
   */
  async updateTask(id: string, patch: TaskPatch): Promise<Task | null> {
    let normalized = patch;
    if (taskPlanChanges(patch)) {
      const existing = await this.task(id);
      if (!existing) {
        return null;
      }
      normalized = {
        ...patch,
        plannedWeek: await normalizedTaskWeek(existing, patch),
        ...(patch.plannedWeek !== undefined ? { sprintId: null } : {}),
      };
    }
    const sets: string[] = [];
    const values: unknown[] = [id];
    for (const [column, value] of taskPatchColumns(normalized)) {
      values.push(value);
      sets.push(`${column} = $${String(values.length)}`);
    }
    if (sets.length === 0) {
      return this.task(id);
    }
    const { rows } = await pool.query<TaskRow>(
      `UPDATE task SET ${sets.join(", ")} WHERE id = $1 RETURNING *`,
      values,
    );
    const row = rows.at(0);
    return row ? rowToTask(row) : null;
  },

  async deleteTask(id: string): Promise<void> {
    await pool.query("DELETE FROM task WHERE id = $1", [id]);
  },

  /** Задачи, выбранные на день явным кликом. Основа утреннего списка. */
  async plannedFor(day: Day): Promise<Task[]> {
    const { rows } = await pool.query<TaskRow>(
      "SELECT * FROM task WHERE planned_for = $1 ORDER BY created_at",
      [day],
    );
    return rows.map(rowToTask);
  },

  /** События дня — попадают в план автоматически, без клика. */
  async eventsOn(day: Day): Promise<Task[]> {
    const { rows } = await pool.query<TaskRow>(
      `SELECT * FROM task WHERE event_on = $1 AND status NOT IN ('done','killed')
       ORDER BY COALESCE(event_time, '00:00')`,
      [day],
    );
    return rows.map(rowToTask);
  },

  /** Напоминания, наступившие на день. */
  async remindersOn(day: Day): Promise<Task[]> {
    const { rows } = await pool.query<TaskRow>(
      `SELECT * FROM task WHERE remind_on = $1 AND status NOT IN ('done','killed')
       ORDER BY COALESCE(remind_time, '00:00')`,
      [day],
    );
    return rows.map(rowToTask);
  },

  /** Задачи, закрытые (или убитые) в отрезке дней — по московскому дню `done_at`. */
  async closedBetween(from: Instant, to: Instant): Promise<Task[]> {
    const { rows } = await pool.query<TaskRow>(
      `SELECT * FROM task WHERE done_at >= $1 AND done_at < $2 ORDER BY done_at`,
      [from, to],
    );
    return rows.map(rowToTask);
  },

  /** Открытые задачи — то, что модель видит как каталог при разборе речи. */
  async openTasks(): Promise<Task[]> {
    const { rows } = await pool.query<TaskRow>(
      `SELECT * FROM task WHERE status IN ('backlog','doing') ORDER BY created_at`,
    );
    return rows.map(rowToTask);
  },

  // ── Логи задач ───────────────────────────────────────────────────────────────

  async logs(): Promise<TaskLog[]> {
    const { rows } = await pool.query<TaskLogRow>(
      "SELECT * FROM task_log ORDER BY at",
    );
    return rows.map(rowToLog);
  },

  async addLog(taskId: string, text: string, source: Source): Promise<TaskLog> {
    const log: TaskLog = { id: newId(), taskId, at: now(), text, source };
    await pool.query(
      "INSERT INTO task_log (id, task_id, at, text, source) VALUES ($1,$2,$3,$4,$5)",
      [log.id, log.taskId, log.at, log.text, log.source],
    );
    return log;
  },

  /**
   * Правка текста записи. Источник не переписываем: он говорит, каким каналом запись
   * появилась, и после ручной чистки формулировки это по-прежнему правда.
   */
  async updateLog(id: string, text: string): Promise<TaskLog | null> {
    const { rows } = await pool.query<TaskLogRow>(
      "UPDATE task_log SET text = $2 WHERE id = $1 RETURNING *",
      [id, text],
    );
    const row = rows.at(0);
    return row ? rowToLog(row) : null;
  },

  async deleteLog(id: string): Promise<void> {
    await pool.query("DELETE FROM task_log WHERE id = $1", [id]);
  },

  async logsBetween(from: Instant, to: Instant): Promise<TaskLog[]> {
    const { rows } = await pool.query<TaskLogRow>(
      "SELECT * FROM task_log WHERE at >= $1 AND at < $2 ORDER BY at",
      [from, to],
    );
    return rows.map(rowToLog);
  },

  // ── Дневник ──────────────────────────────────────────────────────────────────

  async addJournal(
    day: Day,
    text: string,
    source: Source,
    requestId?: string,
  ): Promise<JournalEntry> {
    const entry: JournalEntry = { id: newId(), day, at: now(), text, source };
    const { rows } = await pool.query<JournalRow>(
      `INSERT INTO journal (id, day, at, text, source, request_id) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (request_id) DO UPDATE SET request_id = EXCLUDED.request_id RETURNING *`,
      [
        entry.id,
        entry.day,
        entry.at,
        entry.text,
        entry.source,
        requestId ?? null,
      ],
    );
    const saved = rows.at(0);
    if (saved === undefined) {
      throw new Error("запись дневника не сохранилась");
    }
    return rowToJournal(saved);
  },

  async updateJournal(
    id: string,
    day: Day,
    text: string,
  ): Promise<JournalEntry | null> {
    const { rows } = await pool.query<JournalRow>(
      "UPDATE journal SET day = $2, text = $3 WHERE id = $1 RETURNING *",
      [id, day, text],
    );
    const saved = rows.at(0);
    return saved === undefined ? null : rowToJournal(saved);
  },

  async deleteJournal(id: string): Promise<boolean> {
    const result = await pool.query("DELETE FROM journal WHERE id = $1", [id]);
    return result.rowCount === 1;
  },

  async journalOn(day: Day): Promise<JournalEntry[]> {
    const { rows } = await pool.query<JournalRow>(
      "SELECT * FROM journal WHERE day = $1 ORDER BY at",
      [day],
    );
    return rows.map(rowToJournal);
  },

  async journalBetween(from: Day, to: Day): Promise<JournalEntry[]> {
    const { rows } = await pool.query<JournalRow>(
      "SELECT * FROM journal WHERE day >= $1 AND day <= $2 ORDER BY at",
      [from, to],
    );
    return rows.map(rowToJournal);
  },

  // ── Роли ментора ─────────────────────────────────────────────────────────────

  async roles(): Promise<MentorRole[]> {
    const { rows } = await pool.query<MentorRoleRow>(
      "SELECT * FROM mentor_role ORDER BY slot",
    );
    return rows.map(rowToRole);
  },

  /** Слот — устойчивый ключ роли: правка в вебе переписывает содержимое, а не плодит записи. */
  async saveRole(
    slot: number,
    patch: Pick<MentorRole, "name" | "persona" | "enabled">,
  ): Promise<MentorRole> {
    const { rows } = await pool.query<MentorRoleRow>(
      `INSERT INTO mentor_role (id, slot, name, persona, enabled)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (slot) DO UPDATE
         SET name = EXCLUDED.name,
             persona = EXCLUDED.persona,
             enabled = EXCLUDED.enabled
       RETURNING *`,
      [newId(), slot, patch.name, patch.persona, patch.enabled],
    );
    const row = rows.at(0);
    if (!row) {
      throw new Error("не удалось сохранить роль ментора");
    }
    return rowToRole(row);
  },

  /**
   * Назначить основную роль. Снятие прежней и установка новой — в одной транзакции: между
   * двумя запросами основной роли не было бы вовсе, и попавший в этот зазор отчёт выбирал бы
   * голос вслепую.
   */
  async setPrimaryRole(slot: number): Promise<MentorRole | null> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "UPDATE mentor_role SET is_primary = FALSE WHERE is_primary AND slot <> $1",
        [slot],
      );
      const { rows } = await client.query<MentorRoleRow>(
        "UPDATE mentor_role SET is_primary = TRUE WHERE slot = $1 RETURNING *",
        [slot],
      );
      await client.query("COMMIT");
      const row = rows.at(0);
      return row ? rowToRole(row) : null;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  },

  // ── Отчёты ───────────────────────────────────────────────────────────────────
  //
  // Ленту читают двумя способами: «последние N» (экран ментора) и отрезок дней (календарь).

  async saveReport(
    kind: ReportKind,
    day: Day,
    roleName: string,
    facts: ReportFacts,
    mentorText: string,
  ): Promise<Report> {
    const report: Report = {
      id: newId(),
      kind,
      day,
      roleName,
      facts,
      mentorText,
      createdAt: now(),
    };
    await pool.query(
      `INSERT INTO report (id, kind, day, role_name, facts, mentor_text, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        report.id,
        report.kind,
        report.day,
        report.roleName,
        JSON.stringify(report.facts),
        report.mentorText,
        report.createdAt,
      ],
    );
    return report;
  },

  async reports(limit = 60): Promise<Report[]> {
    const { rows } = await pool.query<ReportRow>(
      "SELECT * FROM report ORDER BY created_at DESC LIMIT $1",
      [limit],
    );
    return rows.map(rowToReport);
  },

  /**
   * Отчёты за отрезок дней — то, что показывает календарь. Порядок по дню, а не по времени
   * сборки: на экране они стоят по периодам, к которым относятся.
   */
  async reportsBetween(from: Day, to: Day): Promise<Report[]> {
    const { rows } = await pool.query<ReportRow>(
      "SELECT * FROM report WHERE day >= $1 AND day <= $2 ORDER BY day, created_at",
      [from, to],
    );
    return rows.map(rowToReport);
  },

  // ── Недельные снимки целей ──────────────────────────────────────────────────

  async goalWeeklyReport(
    periodStart: Day,
    horizon: GoalPeriod,
  ): Promise<GoalWeeklyReport | null> {
    const { rows } = await pool.query<GoalWeeklyReportRow>(
      "SELECT * FROM goal_weekly_report_v2 WHERE period_start = $1 AND horizon = $2",
      [periodStart, horizon],
    );
    const row = rows.at(0);
    return row === undefined ? null : rowToGoalWeeklyReport(row);
  },

  async goalWeeklyReports(horizon: GoalPeriod): Promise<GoalWeeklyReport[]> {
    const { rows } = await pool.query<GoalWeeklyReportRow>(
      `SELECT * FROM goal_weekly_report_v2
       WHERE horizon = $1 ORDER BY period_start DESC`,
      [horizon],
    );
    return rows.map(rowToGoalWeeklyReport);
  },

  async goalActionBrief(
    sourceReportId: string,
    schemaVersion: string,
  ): Promise<GoalActionBrief | null> {
    const { rows } = await pool.query<GoalActionBriefRow>(
      `SELECT * FROM goal_weekly_report_brief_v1
       WHERE source_report_id = $1 AND schema_version = $2`,
      [sourceReportId, schemaVersion],
    );
    const snapshot = rows.at(0)?.snapshot;
    return snapshot === undefined
      ? null
      : v.parse(GoalActionBriefSchema, snapshot);
  },

  /** Гонка двух сборщиков сохраняет первую проекцию и возвращает её обоим. */
  async saveGoalActionBrief(
    brief: GoalActionBrief,
    schemaVersion: string,
    promptVersion: string,
    generator: unknown = {},
  ): Promise<GoalActionBrief> {
    const checked = v.parse(GoalActionBriefSchema, brief);
    const { rows } = await pool.query<GoalActionBriefRow>(
      `INSERT INTO goal_weekly_report_brief_v1
         (source_report_id, schema_version, generated_at, snapshot, prompt_version, generator)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (source_report_id, schema_version) DO UPDATE
       SET generated_at = EXCLUDED.generated_at,
           snapshot = EXCLUDED.snapshot,
           prompt_version = EXCLUDED.prompt_version,
           generator = EXCLUDED.generator
       WHERE goal_weekly_report_brief_v1.snapshot->>'generation' = 'fallback'
         AND EXCLUDED.snapshot->>'generation' = 'complete'
       RETURNING *`,
      [
        checked.sourceReportId,
        schemaVersion,
        checked.generatedAt,
        JSON.stringify(checked),
        promptVersion,
        JSON.stringify(generator),
      ],
    );
    const inserted = rows.at(0)?.snapshot;
    if (inserted !== undefined) {
      return v.parse(GoalActionBriefSchema, inserted);
    }
    const kept = await this.goalActionBrief(
      checked.sourceReportId,
      schemaVersion,
    );
    if (kept === null) {
      throw new Error("краткий план недели не сохранился");
    }
    return kept;
  },

  /**
   * Состояние изменяемых источников ровно перед срезом. Последняя версия после среза не
   * участвует, а строка с последним действием `deleted` считается уже отсутствующей.
   */
  async goalReportStateAt(cutoffAt: Instant) {
    const [
      projectRows,
      goalRows,
      sprintRows,
      taskRows,
      logRows,
      journalRows,
      projectContextRows,
      ownerContextRows,
      audit,
    ] = await Promise.all([
      entityRowsAt<ProjectRow>("project", cutoffAt),
      entityRowsAt<GoalRow>("goal", cutoffAt),
      entityRowsAt<SprintRow>("sprint", cutoffAt),
      entityRowsAt<TaskRow>("task", cutoffAt),
      entityRowsAt<TaskLogRow>("task_log", cutoffAt),
      entityRowsAt<JournalRow>("journal", cutoffAt),
      entityRowsAt<AuditedProjectContextRow>("project_context", cutoffAt),
      entityRowsAt<AuditedOwnerContextRow>("owner_context", cutoffAt),
      pool.query<{ started_at: string }>(
        "SELECT started_at FROM goal_report_audit_meta WHERE singleton",
      ),
    ]);
    const auditStartedAt = audit.rows.at(0)?.started_at;
    if (auditStartedAt === undefined) {
      throw new Error("не найдена граница версионного журнала отчётов");
    }
    return {
      projects: projectRows.map(rowToProject),
      goals: goalRows.map(rowToGoal),
      sprints: sprintRows.map(rowToSprint),
      tasks: taskRows.map(rowToTask),
      logs: logRows.map(rowToLog),
      journal: journalRows.map(rowToJournal),
      projectContext: projectContextRows.map(function context(row) {
        return {
          projectId: row.project_id,
          name: row.name,
          text: row.text,
          enabled: row.enabled,
          createdAt: row.created_at,
        };
      }),
      ownerContext: ownerContextRows.map(function context(row) {
        return {
          name: row.name,
          text: row.text,
          enabled: row.enabled,
          createdAt: row.created_at,
        };
      }),
      auditStartedAt,
    };
  },

  /**
   * Повторная сборка недели возвращает первый сохранённый снимок и никогда его не обновляет.
   * Уникальность периода в БД держит тот же инвариант при гонке двух процессов.
   */
  async saveGoalWeeklyReport(
    report: GoalWeeklyReport,
    inputSnapshot: unknown,
    promptVersion: string,
    generator: unknown = {},
  ): Promise<GoalWeeklyReport> {
    const { rows } = await pool.query<GoalWeeklyReportRow>(
      `INSERT INTO goal_weekly_report_v2
         (id, period_start, period_end, cutoff_at, generated_at, horizon, snapshot,
          input_snapshot, prompt_version, generator)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [
        report.id,
        report.periodStart,
        report.periodEnd,
        report.cutoffAt,
        report.generatedAt,
        report.horizon,
        JSON.stringify(report),
        JSON.stringify(inputSnapshot),
        promptVersion,
        JSON.stringify(generator),
      ],
    );
    const inserted = rows.at(0);
    if (inserted !== undefined) {
      return rowToGoalWeeklyReport(inserted);
    }
    const kept = await this.goalWeeklyReport(
      report.periodStart,
      report.horizon,
    );
    if (kept === null) {
      throw new Error("недельный снимок не сохранился");
    }
    return kept;
  },

  /** Один capability-ключ открывает архив и разрешает только решения по предложенным связям. */
  async goalReportAccessKey(): Promise<string> {
    const key = "goal-report-access-key";
    const existing = await this.kv(key);
    if (existing !== null) {
      return existing;
    }
    const candidate = randomBytes(32).toString("base64url");
    const { rows } = await pool.query<{ value: string }>(
      `INSERT INTO kv (key, value) VALUES ($1,$2)
       ON CONFLICT (key) DO NOTHING
       RETURNING value`,
      [key, candidate],
    );
    const inserted = rows.at(0)?.value;
    if (inserted !== undefined) {
      return inserted;
    }
    const raced = await this.kv(key);
    if (raced === null) {
      throw new Error("не удалось сохранить ключ архива отчётов");
    }
    return raced;
  },

  async saveGoalLinkProposals(
    proposals: readonly GoalLinkProposal[],
  ): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const proposal of proposals) {
        await client.query(
          `INSERT INTO goal_link
             (id, kind, source_id, target_goal_id, reason, evidence, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (kind, source_id, target_goal_id) DO NOTHING`,
          [
            proposal.id,
            proposal.kind,
            proposal.sourceId,
            proposal.targetGoalId,
            proposal.reason,
            proposal.evidence,
            now(),
          ],
        );
      }
      await client.query("COMMIT");
    } catch (e: unknown) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  },

  async goalLinks(at?: Instant): Promise<GoalLinkState[]> {
    const { rows } = await pool.query<GoalLinkRow>(
      `SELECT l.*, latest.decision, latest.decided_at
       FROM goal_link l
       LEFT JOIN LATERAL (
         SELECT d.decision, d.decided_at
         FROM goal_link_decision d
         WHERE d.link_id = l.id
           AND ($1::text IS NULL OR d.decided_at <= $1)
         ORDER BY d.decided_at DESC, d.sequence DESC
         LIMIT 1
       ) latest ON TRUE
       WHERE $1::text IS NULL OR l.created_at <= $1
       ORDER BY l.created_at, l.id`,
      [at ?? null],
    );
    return rows.map(rowToGoalLink);
  },

  async decideGoalLink(
    id: string,
    decision: Exclude<GoalLinkDecision, "suggested">,
  ): Promise<GoalLinkState | null> {
    const { rowCount } = await pool.query(
      `INSERT INTO goal_link_decision (link_id, decision, decided_at)
       SELECT id, $2, $3 FROM goal_link WHERE id = $1`,
      [id, decision, now()],
    );
    if (rowCount !== 1) {
      return null;
    }
    const links = await this.goalLinks();
    return links.find((link) => link.id === id) ?? null;
  },

  async ensureGoalReportDelivery(
    periodStart: Day,
    reportIds: readonly string[],
  ): Promise<void> {
    await pool.query(
      `INSERT INTO goal_report_delivery_v2 (period_start, report_ids, state)
       VALUES ($1, $2, 'pending') ON CONFLICT (period_start) DO NOTHING`,
      [periodStart, JSON.stringify(reportIds)],
    );
  },

  async claimGoalReportDelivery(
    periodStart: Day,
    leaseUntil: Instant,
  ): Promise<boolean> {
    const at = now();
    const { rowCount } = await pool.query(
      `UPDATE goal_report_delivery_v2
       SET state = 'sending', attempts = attempts + 1, lease_until = $2,
           last_error = ''
       WHERE period_start = $1
         AND (state = 'pending' OR (state = 'sending' AND lease_until < $3))`,
      [periodStart, leaseUntil, at],
    );
    return rowCount === 1;
  },

  async completeGoalReportDelivery(
    periodStart: Day,
    telegramMessageId: number,
  ): Promise<void> {
    await pool.query(
      `UPDATE goal_report_delivery_v2
       SET state = 'sent', lease_until = NULL, telegram_message_id = $2,
           sent_at = $3, last_error = ''
       WHERE period_start = $1`,
      [periodStart, telegramMessageId, now()],
    );
  },

  async failGoalReportDelivery(periodStart: Day, error: string): Promise<void> {
    await pool.query(
      `UPDATE goal_report_delivery_v2
       SET state = 'pending', lease_until = NULL, last_error = $2
       WHERE period_start = $1 AND state = 'sending'`,
      [periodStart, error.slice(0, 1000)],
    );
  },

  // ── Разбор голосовухи ────────────────────────────────────────────────────────

  async createCapture(transcript: string, draft: Draft): Promise<Capture> {
    const capture: Capture = {
      id: newId(),
      at: now(),
      transcript,
      draft,
      status: "pending",
      chatMessageId: null,
    };
    await pool.query(
      `INSERT INTO capture (id, at, transcript, draft, status, chat_message_id)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        capture.id,
        capture.at,
        capture.transcript,
        JSON.stringify(capture.draft),
        capture.status,
        capture.chatMessageId,
      ],
    );
    return capture;
  },

  async capture(id: string): Promise<Capture | null> {
    const { rows } = await pool.query<CaptureRow>(
      "SELECT * FROM capture WHERE id = $1",
      [id],
    );
    const row = rows.at(0);
    return row ? rowToCapture(row) : null;
  },

  /** Последняя неподтверждённая карточка — к ней относится следующая реплика-правка. */
  async pendingCapture(): Promise<Capture | null> {
    const { rows } = await pool.query<CaptureRow>(
      "SELECT * FROM capture WHERE status = 'pending' ORDER BY at DESC LIMIT 1",
    );
    const row = rows.at(0);
    return row ? rowToCapture(row) : null;
  },

  async updateCapture(
    id: string,
    patch: {
      draft?: Draft;
      status?: CaptureStatus;
      chatMessageId?: number | null;
    },
  ): Promise<Capture | null> {
    const { rows } = await pool.query<CaptureRow>(
      `UPDATE capture SET
         draft           = COALESCE($2, draft),
         status          = COALESCE($3, status),
         chat_message_id = COALESCE($4, chat_message_id)
       WHERE id = $1 RETURNING *`,
      [
        id,
        patch.draft ? JSON.stringify(patch.draft) : null,
        patch.status ?? null,
        patch.chatMessageId ?? null,
      ],
    );
    const row = rows.at(0);
    return row ? rowToCapture(row) : null;
  },

  // ── Контекст проекта ─────────────────────────────────────────────────────────
  //
  // Тело (`text`) наружу отдаётся только поштучно: в снапшот оно не едет.

  async projectContexts(): Promise<ProjectContext[]> {
    const { rows } = await pool.query<ProjectContextRow>(
      `SELECT id, project_id, kind, name, source_url, chars, enabled, synced_at, created_at
         FROM project_context ORDER BY created_at`,
    );
    return rows.map(rowToContext);
  },

  async addProjectContext(input: ProjectContextInput): Promise<ProjectContext> {
    const item: ProjectContext = {
      id: newId(),
      projectId: input.projectId,
      kind: input.kind,
      name: input.name,
      sourceUrl: input.sourceUrl ?? "",
      chars: input.text.length,
      enabled: true,
      syncedAt: input.kind === "sheet" ? now() : null,
      createdAt: now(),
    };
    await pool.query(
      `INSERT INTO project_context (id, project_id, kind, name, source_url, text,
                                    chars, enabled, synced_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        item.id,
        item.projectId,
        item.kind,
        item.name,
        item.sourceUrl,
        input.text,
        item.chars,
        item.enabled,
        item.syncedAt,
        item.createdAt,
      ],
    );
    return item;
  },

  async contextBody(
    id: string,
  ): Promise<{ name: string; text: string } | null> {
    const { rows } = await pool.query<{ name: string; text: string }>(
      "SELECT name, text FROM project_context WHERE id = $1",
      [id],
    );
    return rows.at(0) ?? null;
  },

  /** Тела включённых элементов нужных проектов — это и уходит в промпт ментора. */
  async contextBodies(
    projectIds: readonly string[],
  ): Promise<{ projectId: string; name: string; text: string }[]> {
    if (projectIds.length === 0) {
      return [];
    }
    const { rows } = await pool.query<{
      project_id: string;
      name: string;
      text: string;
    }>(
      `SELECT project_id, name, text FROM project_context
        WHERE enabled AND project_id = ANY($1) ORDER BY created_at`,
      [[...projectIds]],
    );
    return rows.map((r) => ({
      projectId: r.project_id,
      name: r.name,
      text: r.text,
    }));
  },

  async setContextEnabled(
    id: string,
    enabled: boolean,
  ): Promise<ProjectContext | null> {
    const { rows } = await pool.query<ProjectContextRow>(
      `UPDATE project_context SET enabled = $2 WHERE id = $1
       RETURNING id, project_id, kind, name, source_url, chars, enabled, synced_at, created_at`,
      [id, enabled],
    );
    const row = rows.at(0);
    return row ? rowToContext(row) : null;
  },

  /** Перечитанная таблица: меняются текст, длина и отметка синхронизации, но не имя и ссылка. */
  async updateContextText(id: string, text: string): Promise<void> {
    await pool.query(
      "UPDATE project_context SET text = $2, chars = $3, synced_at = $4 WHERE id = $1",
      [id, text, text.length, now()],
    );
  },

  /** Что перечитывать на суточной синхронизации: только таблицы, у файлов источника нет. */
  async sheetContexts(): Promise<{ id: string; sourceUrl: string }[]> {
    const { rows } = await pool.query<{ id: string; source_url: string }>(
      "SELECT id, source_url FROM project_context WHERE kind = 'sheet' AND enabled",
    );
    return rows.map((r) => ({ id: r.id, sourceUrl: r.source_url }));
  },

  async deleteProjectContext(id: string): Promise<void> {
    await pool.query("DELETE FROM project_context WHERE id = $1", [id]);
  },

  // ── Контекст про владельца ───────────────────────────────────────────────────
  //
  // То, что подмешивается в каждый промпт. Заметка ездит в снапшоте целиком (она короткая и
  // её правят прямо в поле), тела приложенных файлов — нет, как и у материалов проекта.

  async ownerNote(): Promise<string> {
    const { rows } = await pool.query<{ text: string }>(
      "SELECT text FROM owner_context WHERE kind = 'note'",
    );
    return rows.at(0)?.text ?? "";
  },

  /** Сохраняет заметку. Пустой текст удаляет её: пустая строка в промпте — это шум. */
  async saveOwnerNote(text: string): Promise<string> {
    const clean = text.trim();
    if (clean === "") {
      await pool.query("DELETE FROM owner_context WHERE kind = 'note'");
      return "";
    }
    await pool.query(
      `INSERT INTO owner_context (id, kind, name, text, chars, enabled, created_at)
       VALUES ($1,'note','Про меня',$2,$3,TRUE,$4)
       ON CONFLICT (kind) WHERE kind = 'note' DO UPDATE
         SET text = EXCLUDED.text, chars = EXCLUDED.chars`,
      [newId(), clean, clean.length, now()],
    );
    return clean;
  },

  /** Приложенные материалы про владельца — без тел, для списка в настройках. */
  async ownerFiles(): Promise<OwnerContext[]> {
    const { rows } = await pool.query<OwnerContextRow>(
      `SELECT id, kind, name, chars, enabled, created_at
         FROM owner_context WHERE kind = 'file' ORDER BY created_at`,
    );
    return rows.map(rowToOwnerContext);
  },

  async addOwnerFile(input: {
    name: string;
    text: string;
  }): Promise<OwnerContext> {
    const item: OwnerContext = {
      id: newId(),
      kind: "file",
      name: input.name,
      chars: input.text.length,
      enabled: true,
      createdAt: now(),
    };
    await pool.query(
      `INSERT INTO owner_context (id, kind, name, text, chars, enabled, created_at)
       VALUES ($1,'file',$2,$3,$4,$5,$6)`,
      [
        item.id,
        item.name,
        input.text,
        item.chars,
        item.enabled,
        item.createdAt,
      ],
    );
    return item;
  },

  async ownerFileBody(
    id: string,
  ): Promise<{ name: string; text: string } | null> {
    const { rows } = await pool.query<{ name: string; text: string }>(
      "SELECT name, text FROM owner_context WHERE id = $1 AND kind = 'file'",
      [id],
    );
    return rows.at(0) ?? null;
  },

  async setOwnerFileEnabled(
    id: string,
    enabled: boolean,
  ): Promise<OwnerContext | null> {
    const { rows } = await pool.query<OwnerContextRow>(
      `UPDATE owner_context SET enabled = $2 WHERE id = $1 AND kind = 'file'
       RETURNING id, kind, name, chars, enabled, created_at`,
      [id, enabled],
    );
    const row = rows.at(0);
    return row ? rowToOwnerContext(row) : null;
  },

  async deleteOwnerFile(id: string): Promise<void> {
    await pool.query(
      "DELETE FROM owner_context WHERE id = $1 AND kind = 'file'",
      [id],
    );
  },

  /** Заметка и тела включённых материалов — это и уходит в промпт. */
  async ownerContextBodies(): Promise<{ name: string; text: string }[]> {
    const { rows } = await pool.query<{ name: string; text: string }>(
      `SELECT name, text FROM owner_context
        WHERE enabled AND (kind = 'note' OR kind = 'file')
        ORDER BY kind = 'file', created_at`,
      [],
    );
    return rows;
  },

  // ── Правки промптов ──────────────────────────────────────────────────────────

  /** Только то, что владелец действительно менял. Остального в таблице нет. */
  async promptTexts(): Promise<Record<string, string>> {
    const { rows } = await pool.query<{ key: string; text: string }>(
      "SELECT key, text FROM prompt_text",
    );
    return Object.fromEntries(rows.map((r) => [r.key, r.text]));
  },

  /** Когда какой промпт правили. Нужно окну настроек — отличить правленое от исходного. */
  async promptEdits(): Promise<Record<string, string>> {
    const { rows } = await pool.query<{ key: string; updated_at: string }>(
      "SELECT key, updated_at FROM prompt_text",
    );
    return Object.fromEntries(rows.map((r) => [r.key, r.updated_at]));
  },

  async savePromptText(key: string, text: string): Promise<void> {
    await pool.query(
      `INSERT INTO prompt_text (key, text, updated_at) VALUES ($1,$2,$3)
       ON CONFLICT (key) DO UPDATE SET text = EXCLUDED.text, updated_at = EXCLUDED.updated_at`,
      [key, text, now()],
    );
  },

  /** Возврат к умолчанию — это удаление правки, а не запись исходного текста. */
  async dropPromptText(key: string): Promise<void> {
    await pool.query("DELETE FROM prompt_text WHERE key = $1", [key]);
  },

  // ── Регулярные задачи ────────────────────────────────────────────────────────

  async recurrences(): Promise<Recurrence[]> {
    const { rows } = await pool.query<RecurrenceRow>(
      "SELECT * FROM recurrence ORDER BY created_at",
    );
    return rows.map(rowToRecurrence);
  },

  async createRecurrence(input: RecurrenceInput): Promise<Recurrence> {
    const rule: Recurrence = {
      id: newId(),
      projectId: input.projectId,
      title: input.title,
      freq: input.freq,
      startsOn: input.startsOn,
      endsOn: input.endsOn ?? null,
      landsAs: input.landsAs ?? "remind",
      atTime: input.atTime ?? null,
      origin: input.origin ?? null,
      enabled: true,
      createdAt: now(),
    };
    await pool.query(
      `INSERT INTO recurrence (id, project_id, title, freq, starts_on, ends_on,
                               lands_as, at_time, origin, enabled, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        rule.id,
        rule.projectId,
        rule.title,
        rule.freq,
        rule.startsOn,
        rule.endsOn,
        rule.landsAs,
        rule.atTime,
        rule.origin,
        rule.enabled,
        rule.createdAt,
      ],
    );
    return rule;
  },

  /**
   * Правило внешнего источника: заводим или обновляем по `origin`. Именно это делает суточную
   * сверку с CRM безопасной — повторный прогон не плодит вторых поздравлений.
   */
  async saveRecurrenceByOrigin(
    origin: string,
    input: Omit<RecurrenceInput, "origin">,
  ): Promise<Recurrence> {
    const { rows } = await pool.query<RecurrenceRow>(
      `INSERT INTO recurrence (id, project_id, title, freq, starts_on, ends_on,
                               lands_as, at_time, origin, enabled, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE,$10)
       ON CONFLICT (origin) DO UPDATE
         SET title = EXCLUDED.title,
             starts_on = EXCLUDED.starts_on,
             project_id = EXCLUDED.project_id,
             -- Человек вернулся в таблицу: его правило гасили при исчезновении, и без этой
             -- строки оно осталось бы выключенным навсегда — материализация его пропускает.
             enabled = TRUE
       RETURNING *`,
      [
        newId(),
        input.projectId,
        input.title,
        input.freq,
        input.startsOn,
        input.endsOn ?? null,
        input.landsAs ?? "remind",
        input.atTime ?? null,
        origin,
        now(),
      ],
    );
    const row = rows.at(0);
    if (!row) {
      throw new Error("не удалось сохранить правило повторения");
    }
    return rowToRecurrence(row);
  },

  /**
   * Переносит правило на другой ключ источника. Нужно ровно для одного случая: у человека
   * появился ник, и его устойчивый ключ сменился — правило обязано переехать за ним, иначе
   * следующая сверка заведёт ему второе поздравление на новый ключ.
   *
   * `DO NOTHING` на конфликте: правило с новым `origin` уже есть — переносить некуда, и
   * падать тоже незачем.
   */
  async renameRecurrenceOrigin(from: string, to: string): Promise<boolean> {
    const { rowCount } = await pool.query(
      `UPDATE recurrence SET origin = $2 WHERE origin = $1
        AND NOT EXISTS (SELECT 1 FROM recurrence WHERE origin = $2)`,
      [from, to],
    );
    return rowCount === 1;
  },

  async updateRecurrence(
    id: string,
    patch: RecurrencePatch,
  ): Promise<Recurrence | null> {
    const columns = recurrencePatchColumns(patch);
    if (columns.length === 0) {
      const { rows } = await pool.query<RecurrenceRow>(
        "SELECT * FROM recurrence WHERE id = $1",
        [id],
      );
      const row = rows.at(0);
      return row ? rowToRecurrence(row) : null;
    }
    const sets = columns.map(([name], i) => `${name} = $${String(i + 2)}`);
    const { rows } = await pool.query<RecurrenceRow>(
      `UPDATE recurrence SET ${sets.join(", ")} WHERE id = $1 RETURNING *`,
      [id, ...columns.map(([, value]) => value)],
    );
    const row = rows.at(0);
    return row ? rowToRecurrence(row) : null;
  },

  async deleteRecurrence(id: string): Promise<void> {
    await pool.query("DELETE FROM recurrence WHERE id = $1", [id]);
  },

  /** Уже заведённые вхождения правила — по ним материализация понимает, чего не хватает. */
  async occurrenceDays(recurrenceId: string): Promise<Set<Day>> {
    const { rows } = await pool.query<{ occurrence_on: Day }>(
      "SELECT occurrence_on FROM task WHERE recurrence_id = $1 AND occurrence_on IS NOT NULL",
      [recurrenceId],
    );
    return new Set(rows.map((r) => r.occurrence_on));
  },

  /**
   * Снять будущие незакрытые вхождения — при выключении, правке или удалении правила.
   * Закрытые остаются: это история сделанного, и стирать её правкой расписания нельзя.
   */
  async dropFutureOccurrences(
    recurrenceId: string,
    fromDay: Day,
  ): Promise<number> {
    const { rowCount } = await pool.query(
      `DELETE FROM task
        WHERE recurrence_id = $1 AND occurrence_on >= $2
          AND status IN ('backlog','doing')`,
      [recurrenceId, fromDay],
    );
    return rowCount ?? 0;
  },

  // ── CRM ──────────────────────────────────────────────────────────────────────

  /**
   * Сводит зеркало CRM с таблицей: обновляет известных, добавляет новых, убирает исчезнувших.
   * Целиком не перезаписываем — иначе «появился новый человек» невозможно отличить от
   * «прогон просто прошёл», а на этом различии держится заведение поздравлений.
   */
  async upsertContacts(
    contacts: readonly ContactInput[],
  ): Promise<ContactSync> {
    // Пустое чтение не должно вычищать зеркало: скорее это отказ Google, чем опустевшая CRM.
    if (contacts.length === 0) {
      return { total: 0, added: [], removed: [], rekeyed: [] };
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const before = await client.query<ContactRow>("SELECT * FROM contact");
      const known = new Map(before.rows.map((r) => [r.key, r]));
      const stamp = now();

      const added: Contact[] = [];
      // Ключи, сменившиеся у уже известных людей: они не «исчезли», их нельзя гасить.
      const rekeyed = new Map<string, string>();
      for (const c of contacts) {
        // Перепривязка ключа: у человека появился ник, и предпочтительный ключ сменился —
        // это тот же человек, а не новый. Ищем его по запасному ключу и переписываем ключ.
        if (!known.has(c.key) && c.fallbackKey !== c.key) {
          const previous = known.get(c.fallbackKey);
          if (previous) {
            await client.query("UPDATE contact SET key = $2 WHERE id = $1", [
              previous.id,
              c.key,
            ]);
            known.delete(c.fallbackKey);
            known.set(c.key, { ...previous, key: c.key });
            // Прежний ключ обязан выпасть из «исчезнувших»: человек никуда не делся, у него
            // сменился ключ. Иначе вызывающий погасит его правило-поздравление, а завести
            // новое будет некому — в `added` он уже не попадёт, он ведь известный.
            rekeyed.set(c.fallbackKey, c.key);
          }
        }

        const { rows } = await client.query<ContactRow>(
          `INSERT INTO contact (id, key, name, telegram, birthday, note, first_seen_at, synced_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$7)
           ON CONFLICT (key) DO UPDATE
             SET name = EXCLUDED.name,
                 telegram = EXCLUDED.telegram,
                 birthday = EXCLUDED.birthday,
                 note = EXCLUDED.note,
                 synced_at = EXCLUDED.synced_at
           RETURNING *`,
          [newId(), c.key, c.name, c.telegram, c.birthday, c.note, stamp],
        );
        const row = rows.at(0);
        if (row && !known.has(c.key)) {
          added.push(rowToContact(row));
          // Пополняем сразу: две входные строки с одним ключом иначе дали бы двух «новых»,
          // хотя вторая просто затёрла первую.
          known.set(c.key, row);
        }
      }

      const seen = new Set(contacts.map((c) => c.key));
      const gone = before.rows.filter(
        (r) => !seen.has(r.key) && !rekeyed.has(r.key),
      );
      if (gone.length > 0) {
        await client.query("DELETE FROM contact WHERE key = ANY($1)", [
          gone.map((r) => r.key),
        ]);
      }

      await client.query("COMMIT");
      return {
        total: contacts.length,
        added,
        removed: gone.map((r) => r.key),
        rekeyed: [...rekeyed].map(([from, to]) => ({ from, to })),
      };
    } catch (e: unknown) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  },

  async contacts(): Promise<Contact[]> {
    const { rows } = await pool.query<ContactRow>(
      "SELECT * FROM contact ORDER BY name",
    );
    return rows.map(rowToContact);
  },

  /** Именинники дня: сверяем по `MM-DD`, год рождения в CRM не обязателен. */
  async birthdaysOn(monthDay: string): Promise<Contact[]> {
    const { rows } = await pool.query<ContactRow>(
      "SELECT * FROM contact WHERE birthday = $1 ORDER BY name",
      [monthDay],
    );
    return rows.map(rowToContact);
  },

  // ── Планировщик и служебное состояние ────────────────────────────────────────

  /**
   * Занимает прогон вида `kind` за день `day`. `true` — занял первым (нужно выполнять),
   * `false` — уже выполнен. Идемпотентность на уровне БД, а не памяти процесса: перезапуск
   * сервера в 08:05 не должен слать второй утренний отчёт.
   */
  async claimJob(kind: string, day: Day): Promise<boolean> {
    const { rowCount } = await pool.query(
      `INSERT INTO job_run (kind, day, ran_at) VALUES ($1,$2,$3)
       ON CONFLICT (kind, day) DO NOTHING`,
      [kind, day, now()],
    );
    return rowCount === 1;
  },

  // ── Пинки по напоминаниям ────────────────────────────────────────────────────

  /**
   * Занимает пинок по напоминанию: `true` — этот слот дня по этой задаче ещё не отправляли.
   * Отдельно от `claimJob`, потому что гранулярность другая: там «прогон за день», здесь
   * «сообщение про конкретное дело», и у него есть что запомнить — id самого сообщения.
   */
  async claimRemindPing(
    taskId: string,
    day: Day,
    slot: string,
  ): Promise<boolean> {
    const { rowCount } = await pool.query(
      `INSERT INTO remind_ping (task_id, day, slot, sent_at) VALUES ($1,$2,$3,$4)
       ON CONFLICT (task_id, day, slot) DO NOTHING`,
      [taskId, day, slot, now()],
    );
    return rowCount === 1;
  },

  /** Снимает отметку не доставленного пинка, чтобы слот можно было повторить. */
  async dropRemindPing(taskId: string, day: Day, slot: string): Promise<void> {
    await pool.query(
      "DELETE FROM remind_ping WHERE task_id = $1 AND day = $2 AND slot = $3",
      [taskId, day, slot],
    );
  },

  async setRemindPingMessage(
    taskId: string,
    day: Day,
    slot: string,
    messageId: number,
  ): Promise<void> {
    await pool.query(
      `UPDATE remind_ping SET message_id = $4
       WHERE task_id = $1 AND day = $2 AND slot = $3`,
      [taskId, day, slot, messageId],
    );
  },

  /** Задачи, по которым за этот день кнопку уже нажали. Их следующие слоты пропускаются. */
  async answeredReminders(day: Day): Promise<Set<string>> {
    const { rows } = await pool.query<{ task_id: string }>(
      "SELECT DISTINCT task_id FROM remind_ping WHERE day = $1 AND answered_at IS NOT NULL",
      [day],
    );
    return new Set(
      rows.map(function id(row) {
        return row.task_id;
      }),
    );
  },

  /**
   * Записывает ответ на пинки задачи за день. Возвращает сообщения, которые надо переписать
   * (пинков за день до трёх, и кнопки на предыдущих должны погаснуть), либо `null` — ответ
   * уже был записан раньше: повторное нажатие не должно переигрывать закрытие задачи.
   */
  async answerRemindPings(
    taskId: string,
    day: Day,
    answer: string,
  ): Promise<number[] | null> {
    const { rows, rowCount } = await pool.query<{ message_id: number | null }>(
      // `NOT EXISTS` делает ответ идемпотентным по паре (задача, день), а не построчно: пинок
      // мог уйти в ту же секунду, в которую нажали кнопку на предыдущем, и без этого условия
      // свежая строка с пустым `answered_at` пропустила бы второй ответ как первый.
      `UPDATE remind_ping SET answered_at = $1, answer = $2
       WHERE task_id = $3 AND day = $4 AND answered_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM remind_ping done
           WHERE done.task_id = $3 AND done.day = $4 AND done.answered_at IS NOT NULL
         )
       RETURNING message_id`,
      [now(), answer, taskId, day],
    );
    if (rowCount === 0) {
      return null;
    }
    return rows
      .map(function messageId(row) {
        return row.message_id;
      })
      .filter(function sent(id) {
        return id !== null;
      });
  },

  async kv(key: string): Promise<string | null> {
    const { rows } = await pool.query<{ value: string }>(
      "SELECT value FROM kv WHERE key = $1",
      [key],
    );
    return rows.at(0)?.value ?? null;
  },

  async setKv(key: string, value: string): Promise<void> {
    await pool.query(
      `INSERT INTO kv (key, value) VALUES ($1,$2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [key, value],
    );
  },
};

// ─── Вход обновления задачи ────────────────────────────────────────────────────

export interface TaskInput {
  readonly projectId: string;
  readonly title: string;
  readonly source: Source;
  readonly sprintId?: string | null;
  readonly status?: TaskStatus;
  readonly plannedFor?: Day | null;
  readonly plannedWeek?: Day | null;
  readonly remindOn?: Day | null;
  readonly remindTime?: string | null;
  readonly eventOn?: Day | null;
  readonly eventTime?: string | null;
  readonly calendarEventId?: string | null;
  readonly recurrenceId?: string | null;
  readonly occurrenceOn?: Day | null;
}

export interface GoalInput {
  readonly projectId: string;
  readonly period: GoalPeriod;
  readonly startsOn: Day;
  readonly description: string;
  readonly completionCriterion: string;
  readonly status?: GoalStatus;
}

export interface GoalPatch {
  readonly projectId?: string;
  readonly period?: GoalPeriod;
  readonly startsOn?: Day;
  readonly description?: string;
  readonly completionCriterion?: string;
  readonly status?: GoalStatus;
  readonly doneAt?: Instant | null;
}

const GOAL_COLUMNS: readonly (readonly [keyof GoalPatch, string])[] = [
  ["projectId", "project_id"],
  ["period", "period"],
  ["startsOn", "starts_on"],
  ["description", "description"],
  ["completionCriterion", "completion_criterion"],
  ["status", "status"],
  ["doneAt", "done_at"],
];

function goalPatchColumns(patch: GoalPatch): (readonly [string, unknown])[] {
  const pairs: (readonly [string, unknown])[] = [];
  for (const [field, column] of GOAL_COLUMNS) {
    if (field in patch && patch[field] !== undefined) {
      pairs.push([column, patch[field]]);
    }
  }
  return pairs;
}

export interface ProjectContextInput {
  readonly projectId: string;
  readonly kind: ProjectContextKind;
  readonly name: string;
  readonly text: string;
  readonly sourceUrl?: string;
}

export interface RecurrenceInput {
  readonly projectId: string;
  readonly title: string;
  readonly freq: RecurFreq;
  readonly startsOn: Day;
  readonly endsOn?: Day | null;
  readonly landsAs?: RecurLanding;
  readonly atTime?: string | null;
  readonly origin?: string | null;
}

/** `undefined` — поле не трогаем, `null` — очищаем. Как и у задач. */
export interface RecurrencePatch {
  readonly title?: string;
  readonly freq?: RecurFreq;
  readonly startsOn?: Day;
  readonly endsOn?: Day | null;
  readonly landsAs?: RecurLanding;
  readonly atTime?: string | null;
  readonly enabled?: boolean;
}

/** Контакт, каким его прочитали из таблицы. `id` присваивает репозиторий, ключ — разбор CRM. */
export interface ContactInput {
  /** Предпочтительный ключ: ник, если он есть. */
  readonly key: string;
  /**
   * Запасной ключ — по нормализованному имени. Нужен ровно для одного случая: у человека
   * появился ник, предпочтительный ключ сменился, и без второго ключа он выглядел бы новым.
   */
  readonly fallbackKey: string;
  readonly name: string;
  readonly telegram: string;
  readonly birthday: string | null;
  readonly note: string;
}

/** Что дала сверка с CRM. По `removed` поздравления гасятся, по `rekeyed` — переезжают. */
export interface ContactSync {
  readonly total: number;
  readonly added: readonly Contact[];
  readonly removed: readonly string[];
  /**
   * Люди, у которых сменился ключ: `from` — прежний, `to` — нынешний. Это НЕ новые и НЕ
   * исчезнувшие — это те же самые, у кого появился ник. Их правила-поздравления заведены на
   * прежний ключ, и без переезда за ним человек получил бы ВТОРОЕ поздравление: правила с
   * новым ключом нет, значит по общему условию его надо завести.
   */
  readonly rekeyed: readonly { from: string; to: string }[];
}

/** `undefined` — поле не трогаем, `null` — очищаем. */
export interface TaskPatch {
  readonly projectId?: string;
  readonly sprintId?: string | null;
  readonly title?: string;
  readonly status?: TaskStatus;
  readonly plannedFor?: Day | null;
  readonly plannedWeek?: Day | null;
  readonly remindOn?: Day | null;
  readonly remindTime?: string | null;
  readonly eventOn?: Day | null;
  readonly eventTime?: string | null;
  readonly calendarEventId?: string | null;
  readonly doneAt?: Instant | null;
}

const TASK_COLUMNS: readonly (readonly [keyof TaskPatch, string])[] = [
  ["projectId", "project_id"],
  ["sprintId", "sprint_id"],
  ["title", "title"],
  ["status", "status"],
  ["plannedFor", "planned_for"],
  ["plannedWeek", "planned_week"],
  ["remindOn", "remind_on"],
  ["remindTime", "remind_time"],
  ["eventOn", "event_on"],
  ["eventTime", "event_time"],
  ["calendarEventId", "calendar_event_id"],
  ["doneAt", "done_at"],
];

function taskPlanChanges(patch: TaskPatch): boolean {
  return (
    patch.plannedFor !== undefined ||
    patch.eventOn !== undefined ||
    patch.plannedWeek !== undefined ||
    patch.sprintId != null
  );
}

async function normalizedTaskWeek(
  existing: {
    plannedFor?: Day | null | undefined;
    eventOn?: Day | null | undefined;
    plannedWeek?: Day | null | undefined;
    sprintId?: string | null;
  },
  patch: TaskPatch,
): Promise<Day | null> {
  let requested = patch;
  if (
    patch.sprintId != null &&
    patch.sprintId !== existing.sprintId &&
    patch.plannedWeek === undefined
  ) {
    const sprint = await store.sprint(patch.sprintId);
    if (!sprint) {
      throw new HttpError(404, "спринт не найден");
    }
    if (
      !isDay(sprint.startsOn) ||
      !isDay(sprint.endsOn) ||
      sprint.endsOn < sprint.startsOn ||
      weekStart(sprint.startsOn) !== weekStart(sprint.endsOn)
    ) {
      throw new HttpError(
        400,
        "старый спринт охватывает несколько недель — укажите plannedWeek явно",
      );
    }
    requested = { ...patch, plannedWeek: weekStart(sprint.startsOn) };
  }
  const plan = taskPlan(existing, requested);
  if (!plan.ok) {
    throw new HttpError(400, plan.error);
  }
  return plan.plannedWeek;
}

/** Пары «колонка → значение» только для присутствующих в патче полей. */
export function taskPatchColumns(
  patch: TaskPatch,
): (readonly [string, unknown])[] {
  const pairs: (readonly [string, unknown])[] = [];
  for (const [field, column] of TASK_COLUMNS) {
    if (field in patch && patch[field] !== undefined) {
      pairs.push([column, patch[field]]);
    }
  }
  return pairs;
}

const RECURRENCE_COLUMNS: readonly (readonly [
  keyof RecurrencePatch,
  string,
])[] = [
  ["title", "title"],
  ["freq", "freq"],
  ["startsOn", "starts_on"],
  ["endsOn", "ends_on"],
  ["landsAs", "lands_as"],
  ["atTime", "at_time"],
  ["enabled", "enabled"],
];

function recurrencePatchColumns(
  patch: RecurrencePatch,
): (readonly [string, unknown])[] {
  const pairs: (readonly [string, unknown])[] = [];
  for (const [field, column] of RECURRENCE_COLUMNS) {
    if (field in patch && patch[field] !== undefined) {
      pairs.push([column, patch[field]]);
    }
  }
  return pairs;
}

// ─── Строки таблиц ─────────────────────────────────────────────────────────────
//
// Форма строки — это утверждение о том, что вернёт драйвер (`pool.query<TaskRow>`), и колонки
// с перечислениями объявлены сразу доменными типами: значения в них пишет только этот модуль,
// а другой правды в базе нет. Так утверждение живёт в одном месте — в описании строки — вместо
// россыпи `as` в каждой функции преобразования. `facts` и `draft` (JSONB) объявлены так же.

interface ProjectRow {
  id: string;
  name: string;
  note: string;
  archived: boolean;
  system: boolean;
  created_at: string;
}

interface GoalRow {
  id: string;
  project_id: string;
  period: GoalPeriod;
  starts_on: string;
  description: string;
  completion_criterion: string;
  status: GoalStatus;
  created_at: string;
  done_at: string | null;
}

interface SprintRow {
  id: string;
  project_id: string;
  title: string;
  starts_on: string;
  ends_on: string;
  created_at: string;
}

interface TaskRow {
  routine_id?: string | null;
  id: string;
  project_id: string;
  sprint_id: string | null;
  title: string;
  status: TaskStatus;
  planned_for: string | null;
  planned_week?: string | null;
  remind_on: string | null;
  remind_time: string | null;
  event_on: string | null;
  event_time: string | null;
  calendar_event_id: string | null;
  recurrence_id: string | null;
  occurrence_on: string | null;
  created_at: string;
  done_at: string | null;
  source: Source;
}

interface TaskLogRow {
  id: string;
  task_id: string;
  at: string;
  text: string;
  source: Source;
}

interface JournalRow {
  id: string;
  day: string;
  at: string;
  text: string;
  source: Source;
}

interface MentorRoleRow {
  id: string;
  slot: number;
  name: string;
  persona: string;
  enabled: boolean;
  is_primary: boolean;
}

interface ReportRow {
  id: string;
  kind: ReportKind;
  day: string;
  role_name: string;
  facts: ReportFacts;
  mentor_text: string;
  created_at: string;
}

interface GoalWeeklyReportRow {
  id: string;
  period_start: string;
  period_end: string;
  cutoff_at: string;
  generated_at: string;
  horizon: GoalPeriod;
  snapshot: GoalWeeklyReport;
  input_snapshot: unknown;
  prompt_version: string;
  generator: unknown;
}

interface GoalActionBriefRow {
  source_report_id: string;
  schema_version: string;
  generated_at: string;
  snapshot: GoalActionBrief;
  prompt_version: string;
  generator: unknown;
}

interface GoalLinkRow {
  id: string;
  kind: GoalLinkKind;
  source_id: string;
  target_goal_id: string;
  reason: string;
  evidence: string;
  created_at: string;
  decision: Exclude<GoalLinkDecision, "suggested"> | null;
  decided_at: string | null;
}

interface EntityVersionRow<T> {
  action: "present" | "deleted";
  snapshot: T;
}

interface CaptureRow {
  id: string;
  at: string;
  transcript: string;
  draft: Draft;
  status: CaptureStatus;
  chat_message_id: number | null;
}

interface ProjectContextRow {
  id: string;
  project_id: string;
  kind: ProjectContextKind;
  name: string;
  source_url: string;
  chars: number;
  enabled: boolean;
  synced_at: string | null;
  created_at: string;
}

interface AuditedProjectContextRow extends ProjectContextRow {
  text: string;
}

interface OwnerContextRow {
  id: string;
  kind: OwnerContextKind;
  name: string;
  chars: number;
  enabled: boolean;
  created_at: string;
}

interface AuditedOwnerContextRow extends OwnerContextRow {
  text: string;
}

interface RecurrenceRow {
  id: string;
  project_id: string;
  title: string;
  freq: RecurFreq;
  starts_on: string;
  ends_on: string | null;
  lands_as: RecurLanding;
  at_time: string | null;
  origin: string | null;
  enabled: boolean;
  created_at: string;
}

interface ContactRow {
  id: string;
  key: string;
  name: string;
  telegram: string;
  birthday: string | null;
  note: string;
  first_seen_at: string;
  synced_at: string;
}

function rowToProject(r: ProjectRow): Project {
  return {
    id: r.id,
    name: r.name,
    note: r.note,
    archived: r.archived,
    system: r.system,
    createdAt: r.created_at,
  };
}

function rowToGoal(r: GoalRow): Goal {
  return {
    id: r.id,
    projectId: r.project_id,
    period: r.period,
    startsOn: r.starts_on,
    description: r.description,
    completionCriterion: r.completion_criterion,
    status: r.status,
    createdAt: r.created_at,
    doneAt: r.done_at,
  };
}

function rowToSprint(r: SprintRow): Sprint {
  return {
    id: r.id,
    projectId: r.project_id,
    title: r.title,
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    createdAt: r.created_at,
  };
}

function rowToTask(r: TaskRow): Task {
  return {
    routineId: r.routine_id ?? null,
    id: r.id,
    projectId: r.project_id,
    sprintId: r.sprint_id,
    title: r.title,
    status: r.status,
    plannedFor: r.planned_for,
    plannedWeek: r.planned_week ?? null,
    remindOn: r.remind_on,
    remindTime: r.remind_time,
    eventOn: r.event_on,
    eventTime: r.event_time,
    calendarEventId: r.calendar_event_id,
    recurrenceId: r.recurrence_id,
    occurrenceOn: r.occurrence_on,
    createdAt: r.created_at,
    doneAt: r.done_at,
    source: r.source,
  };
}

function rowToLog(r: TaskLogRow): TaskLog {
  return {
    id: r.id,
    taskId: r.task_id,
    at: r.at,
    text: r.text,
    source: r.source,
  };
}

function rowToJournal(r: JournalRow): JournalEntry {
  return {
    id: r.id,
    day: r.day,
    at: r.at,
    text: r.text,
    source: r.source,
  };
}

function rowToRole(r: MentorRoleRow): MentorRole {
  return {
    id: r.id,
    slot: r.slot,
    name: r.name,
    persona: r.persona,
    enabled: r.enabled,
    primary: r.is_primary,
  };
}

function rowToReport(r: ReportRow): Report {
  return {
    id: r.id,
    kind: r.kind,
    day: r.day,
    roleName: r.role_name,
    facts: r.facts,
    mentorText: r.mentor_text,
    createdAt: r.created_at,
  };
}

function rowToGoalWeeklyReport(r: GoalWeeklyReportRow): GoalWeeklyReport {
  // Метаданные продублированы колонками ради уникальности и сортировки. Наружу возвращаем
  // именно JSON-снимок: он является одной атомарной исторической правдой страницы.
  return r.snapshot;
}

function rowToGoalLink(r: GoalLinkRow): GoalLinkState {
  return {
    id: r.id,
    kind: r.kind,
    sourceId: r.source_id,
    targetGoalId: r.target_goal_id,
    decision: r.decision ?? "suggested",
    reason: r.reason,
    evidence: r.evidence,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
  };
}

function rowToCapture(r: CaptureRow): Capture {
  return {
    id: r.id,
    at: r.at,
    transcript: r.transcript,
    draft: r.draft,
    status: r.status,
    chatMessageId: r.chat_message_id,
  };
}

function rowToContext(r: ProjectContextRow): ProjectContext {
  return {
    id: r.id,
    projectId: r.project_id,
    kind: r.kind,
    name: r.name,
    sourceUrl: r.source_url,
    chars: r.chars,
    enabled: r.enabled,
    syncedAt: r.synced_at,
    createdAt: r.created_at,
  };
}

function rowToOwnerContext(r: OwnerContextRow): OwnerContext {
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    chars: r.chars,
    enabled: r.enabled,
    createdAt: r.created_at,
  };
}

function rowToRecurrence(r: RecurrenceRow): Recurrence {
  return {
    id: r.id,
    projectId: r.project_id,
    title: r.title,
    freq: r.freq,
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    landsAs: r.lands_as,
    atTime: r.at_time,
    origin: r.origin,
    enabled: r.enabled,
    createdAt: r.created_at,
  };
}

function rowToContact(r: ContactRow): Contact {
  return {
    id: r.id,
    key: r.key,
    name: r.name,
    telegram: r.telegram,
    birthday: r.birthday,
    note: r.note,
    firstSeenAt: r.first_seen_at,
    syncedAt: r.synced_at,
  };
}
