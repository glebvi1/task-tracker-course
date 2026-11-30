import type { JSX, ReactNode } from "react";

import styles from "./State.module.scss";

// Три состояния экрана без содержимого: грузится, пусто, сломалось. Держим их вместе —
// это одна ответственность: экран не должен выглядеть сломанным, пока данных нет.

/** Скелет списка: плоские полосы с пульсацией прозрачности — без градиентов и мерцания. */
export function Loading({ rows = 3 }: { rows?: number }): JSX.Element {
  const bars = Array.from({ length: rows }, (_, i) => i);
  return (
    <div className={styles.loading}>
      {bars.map((i) => (
        <span key={i} className={styles.bar} />
      ))}
    </div>
  );
}

export function Empty({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
}): JSX.Element {
  return (
    <div className={styles.empty}>
      <div className={styles.emptyTitle}>{title}</div>
      {hint !== undefined && <p className={styles.emptyHint}>{hint}</p>}
      {action !== undefined && (
        <div className={styles.emptyAction}>{action}</div>
      )}
    </div>
  );
}

export function Failure({
  text,
  onRetry,
}: {
  text: string;
  onRetry?: () => void;
}): JSX.Element {
  return (
    <div className={styles.failure}>
      <span className={styles.failureText}>{text}</span>
      {onRetry !== undefined && (
        <button className={styles.retry} type="button" onClick={onRetry}>
          Ещё раз
        </button>
      )}
    </div>
  );
}
