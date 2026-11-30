import assert from "node:assert/strict";

import type { Day, Routine, RoutineCheck } from "#src/domain/model.ts";
import { HttpError } from "#src/server/auth/guard.ts";
import { newId } from "#src/server/db.ts";
import { wikiQuery, wikiTransaction } from "#src/server/wiki-db.ts";

export async function routines(): Promise<Routine[]> {
  const { rows } = await wikiQuery<Routine>(
    'SELECT id,project_id "projectId",name,archived,created_at "createdAt" FROM routine ORDER BY created_at,id',
  );
  return rows;
}

export async function routineChecks(): Promise<RoutineCheck[]> {
  const { rows } = await wikiQuery<RoutineCheck>(
    'SELECT id,routine_id "routineId",day,done FROM routine_check ORDER BY day,id',
  );
  return rows;
}

export async function createRoutine(
  projectId: string,
  name: string,
): Promise<Routine> {
  const result: Routine = {
    id: newId(),
    projectId,
    name,
    archived: false,
    createdAt: new Date().toISOString(),
  };
  await wikiQuery(
    "INSERT INTO routine(id,project_id,name,archived,created_at) VALUES($1,$2,$3,$4,$5)",
    [result.id, projectId, name, false, result.createdAt],
  );
  return result;
}

export async function updateRoutine(
  id: string,
  patch: { name?: string; archived?: boolean },
): Promise<Routine> {
  const { rows } = await wikiQuery<Routine>(
    `UPDATE routine SET name=COALESCE($2,name),archived=COALESCE($3,archived) WHERE id=$1
      RETURNING id,project_id "projectId",name,archived,created_at "createdAt"`,
    [id, patch.name ?? null, patch.archived ?? null],
  );
  const result = rows.at(0);
  if (!result) {
    throw new HttpError(404, "рутина не найдена");
  }
  return result;
}

export async function routineCheck(
  routineId: string,
  day: Day,
): Promise<RoutineCheck> {
  const { rows } = await wikiQuery<RoutineCheck>(
    'SELECT id,routine_id "routineId",day,done FROM routine_check WHERE routine_id=$1 AND day=$2',
    [routineId, day],
  );
  return (
    rows.at(0) ?? { id: `${routineId}:${day}`, routineId, day, done: false }
  );
}

export async function setRoutineCheck(
  routineId: string,
  day: Day,
  done: boolean,
): Promise<RoutineCheck> {
  return wikiTransaction(async function mark() {
    const current = (await routines()).find((r) => r.id === routineId);
    if (!current) {
      throw new HttpError(404, "рутина не найдена");
    }
    if (current.archived) {
      throw new HttpError(409, "рутина в архиве");
    }
    const id = `${routineId}:${day}`;
    const { rows } = await wikiQuery<RoutineCheck>(
      `INSERT INTO routine_check(id,routine_id,day,done) VALUES($1,$2,$3,$4)
        ON CONFLICT(routine_id,day) DO UPDATE SET done=EXCLUDED.done
        RETURNING id,routine_id "routineId",day,done`,
      [id, routineId, day, done],
    );
    // Связанные карточки сохраняются в истории и отчётах вместе с исходным спринтом.
    await wikiQuery(
      `UPDATE task SET status=$3,done_at=$4 WHERE routine_id=$1 AND planned_for=$2
      AND status<>'killed' AND status<>$3`,
      [
        routineId,
        day,
        done ? "done" : "backlog",
        done ? new Date().toISOString() : null,
      ],
    );
    const result = rows.at(0);
    assert(result);
    return result;
  });
}

export async function routineCheckRevision(id: string): Promise<string> {
  const { rows } = await wikiQuery<{ revision: string }>(
    `SELECT COALESCE(MAX(sequence),0)::text revision FROM goal_report_entity_version
      WHERE entity='routine_check' AND entity_id=$1`,
    [id],
  );
  return `"${rows.at(0)?.revision ?? "0"}"`;
}
