import type { JSX } from "react";

import styles from "./Logo.module.scss";

// Монограмма: точка на орбите — «Космос» в одном знаке. Квадрат со скруглением 8px,
// то же значение, что у карточек: логотип не должен выбиваться из системы радиусов.
export function Logo({ withWord = true }: { withWord?: boolean }): JSX.Element {
  return (
    <span className={styles.root}>
      <span className={styles.mark}>
        <svg fill="none" height="20" viewBox="0 0 24 24" width="20">
          <ellipse
            cx="12"
            cy="12"
            rx="9.5"
            ry="5"
            stroke="currentColor"
            strokeWidth="1.5"
            transform="rotate(-28 12 12)"
          />
          <circle cx="12" cy="12" fill="currentColor" r="3" />
        </svg>
      </span>
      {withWord && <span className={styles.word}>Трекер</span>}
    </span>
  );
}
