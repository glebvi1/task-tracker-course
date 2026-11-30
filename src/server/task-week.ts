import type pg from "pg";

import type { Day } from "#src/domain/model.ts";
import { isDay, weekStart } from "#src/domain/time.ts";

interface LegacyPlan {
  planned_for: string | null;
  event_on: string | null;
  starts_on: string | null;
  ends_on: string | null;
}

export async function migrateTaskWeek(client: pg.PoolClient): Promise<void> {
  await client.query(
    "ALTER TABLE task ADD COLUMN IF NOT EXISTS planned_week TEXT",
  );
  const migrated = await client.query(
    "SELECT 1 FROM kv WHERE key='calendar-week-v1'",
  );
  if (migrated.rowCount === 0) {
    const { rows } = await client.query<LegacyPlan & { id: string }>(
      `SELECT t.id,t.planned_for,t.event_on,s.starts_on,s.ends_on
       FROM task t LEFT JOIN sprint s ON s.id=t.sprint_id`,
    );
    for (const row of rows) {
      const week = legacyWeek(row);
      if (week !== null) {
        await client.query("UPDATE task SET planned_week=$2 WHERE id=$1", [
          row.id,
          week,
        ]);
      }
    }
    await client.query(
      "INSERT INTO kv(key,value) VALUES('calendar-week-v1','applied')",
    );
  }
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_task_week ON task(planned_week);
    CREATE OR REPLACE VIEW task_week_review AS
      SELECT t.id,t.title,t.project_id,t.sprint_id,s.title AS sprint_title,s.starts_on,s.ends_on
      FROM task t JOIN sprint s ON s.id=t.sprint_id
      WHERE t.planned_week IS NULL AND t.planned_for IS NULL AND t.event_on IS NULL;
    CREATE OR REPLACE FUNCTION normalize_task_week() RETURNS TRIGGER AS $week$
    BEGIN
      -- Прямые записи повторений и старого кода соблюдают тот же инвариант, что HTTP и MCP.
      IF COALESCE(NEW.planned_for,NEW.event_on) IS NOT NULL THEN
        NEW.planned_week := to_char(date_trunc('week',COALESCE(NEW.planned_for,NEW.event_on)::date),'YYYY-MM-DD');
      ELSIF TG_OP='UPDATE' AND NEW.planned_week IS NOT DISTINCT FROM OLD.planned_week THEN
        NEW.planned_week := COALESCE(OLD.planned_week,
          to_char(date_trunc('week',COALESCE(OLD.planned_for,OLD.event_on)::date),'YYYY-MM-DD'));
      END IF;
      IF NEW.planned_week IS NOT NULL AND
         (NEW.planned_week::date IS DISTINCT FROM date_trunc('week',NEW.planned_week::date)::date) THEN
        RAISE EXCEPTION 'неделя должна начинаться в понедельник';
      END IF;
      RETURN NEW;
    END
    $week$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS normalize_task_week ON task;
    CREATE TRIGGER normalize_task_week BEFORE INSERT OR UPDATE ON task
      FOR EACH ROW EXECUTE FUNCTION normalize_task_week();
  `);
}

function legacyWeek(plan: LegacyPlan): Day | null {
  const day = plan.planned_for ?? plan.event_on;
  if (day !== null) {
    return isDay(day) ? weekStart(day) : null;
  }
  const { starts_on: start, ends_on: end } = plan;
  if (
    start === null ||
    end === null ||
    !isDay(start) ||
    !isDay(end) ||
    end < start
  ) {
    return null;
  }
  return weekStart(start) === weekStart(end) ? weekStart(start) : null;
}

export const onlyForTesting = { legacyWeek };
