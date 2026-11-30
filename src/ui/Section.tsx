import type { JSX, ReactNode } from "react";

import styles from "./Section.module.scss";

// Группа списка. Заголовок и отступ — единственные разделители: линий между строками
// в этом языке нет, иерархию держит ритм пустоты.
export function Section({
  title,
  note,
  actions,
  children,
}: {
  title: ReactNode;
  /** Короткая приписка справа от заголовка — счётчик, дата, статус. */
  note?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}): JSX.Element {
  return (
    <section className={styles.root}>
      <div className={styles.head}>
        <span className={styles.title}>{title}</span>
        {note !== undefined && <span className={styles.note}>{note}</span>}
        {actions !== undefined && (
          <span className={styles.actions}>{actions}</span>
        )}
      </div>
      <div className={styles.body}>{children}</div>
    </section>
  );
}
