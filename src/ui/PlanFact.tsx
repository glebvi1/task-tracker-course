import type { JSX } from "react";

import styles from "./PlanFact.module.scss";

// План/факт периода одной полосой. На вопрос «сколько от задуманного закрылось» полоса
// отвечает быстрее любой таблицы, поэтому числа над ней — для второго взгляда: мелкие,
// моноширинные, без выделения.
export function PlanFact({
  planned,
  done,
  killed,
  carried,
}: {
  planned: number;
  done: number;
  killed: number;
  /** Из запланированного осталось незакрытым. */
  carried: number;
}): JSX.Element {
  // Закрыть можно и то, чего в плане не было («сделал по дороге»), — тогда шкалой
  // становится факт, иначе сумма сегментов вылезла бы за ширину полосы.
  const base = Math.max(planned, done + killed);
  const rest = Math.max(0, base - done - killed);

  function share(n: number): string {
    return `${((n / base) * 100).toFixed(2)}%`;
  }

  return (
    <div className={styles.root}>
      <div className={styles.figures}>
        <Figure label="план" value={planned} />
        <Figure label="сделано" value={done} />
        <Figure label="убито" value={killed} />
        <Figure label="осталось" value={carried} />
      </div>
      <div className={styles.bar}>
        {base === 0 ? (
          <span className={styles.empty} />
        ) : (
          <>
            {done > 0 && (
              <span
                className={`${styles.segment} ${styles._done}`}
                style={{ width: share(done) }}
              />
            )}
            {killed > 0 && (
              <span
                className={`${styles.segment} ${styles._killed}`}
                style={{ width: share(killed) }}
              />
            )}
            {rest > 0 && (
              <span
                className={`${styles.segment} ${styles._rest}`}
                style={{ width: share(rest) }}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Figure({
  value,
  label,
}: {
  value: number;
  label: string;
}): JSX.Element {
  return (
    <span className={styles.figure}>
      <span className={styles.value}>{String(value)}</span>
      <span className={styles.label}>{label}</span>
    </span>
  );
}
