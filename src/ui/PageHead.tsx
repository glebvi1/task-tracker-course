import type { JSX, ReactNode } from "react";

import styles from "./PageHead.module.scss";

// Шапка экрана: заголовок, сухая подпись моноширинным (дата, счётчик) и действия справа.
export function PageHead({
  title,
  hint,
  actions,
}: {
  title: ReactNode;
  hint?: ReactNode;
  actions?: ReactNode;
}): JSX.Element {
  return (
    <header className={styles.root}>
      <div className={styles.text}>
        <h1 className={styles.title}>{title}</h1>
        {hint !== undefined && <div className={styles.hint}>{hint}</div>}
      </div>
      {actions !== undefined && <div className={styles.actions}>{actions}</div>}
    </header>
  );
}
