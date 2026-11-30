import { type JSX, useRef, useState } from "react";

import type { Day } from "#src/domain/model.ts";
import { dayLabelFull } from "#src/domain/time.ts";
import { useSnapshot, useStore } from "#src/store/store.tsx";
import { IconCheck } from "#src/ui/icon.tsx";

import styles from "./RoutineDay.module.scss";

export function RoutineDay({
  day,
  projectId = null,
}: {
  day: Day;
  projectId?: string | null;
}): JSX.Element | null {
  const { routines = [], routineChecks = [] } = useSnapshot();
  const { setRoutineCheck } = useStore();
  const pendingRef = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const visible = routines.filter(
    (routine) =>
      !routine.archived &&
      (projectId === null || routine.projectId === projectId),
  );

  async function toggle(id: string, done: boolean): Promise<void> {
    if (pendingRef.current.has(id)) {
      return;
    }
    pendingRef.current.add(id);
    setPending(new Set(pendingRef.current));
    try {
      await setRoutineCheck(id, day, !done);
    } finally {
      pendingRef.current.delete(id);
      setPending(new Set(pendingRef.current));
    }
  }

  if (visible.length === 0) {
    return null;
  }

  return (
    <div className={styles.root} aria-label={`Рутины · ${dayLabelFull(day)}`}>
      {visible.map((routine) => {
        const done = routineChecks.some(
          (check) =>
            check.routineId === routine.id && check.day === day && check.done,
        );
        return (
          <button
            key={routine.id}
            className={`${styles.routine} ${done ? styles._done : ""}`}
            aria-label={`${routine.name} · ${dayLabelFull(day)}`}
            aria-pressed={done}
            disabled={pending.has(routine.id)}
            title={routine.name}
            type="button"
            onClick={() => {
              void toggle(routine.id, done);
            }}
          >
            <span className={styles.check}>{done && <IconCheck />}</span>
            <span>{routine.name}</span>
          </button>
        );
      })}
    </div>
  );
}
