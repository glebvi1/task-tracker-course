import type { JSX, ReactNode } from "react";

import styles from "./Chip.module.scss";

type Tone = "accent" | "ok" | "warn" | "danger" | "off";

// Бейдж рядом со строкой: время события, дата напоминания, статус. Всегда контурный —
// заливка на 20% плюс граница на 40% от того же цвета, без отрыва от плоскости.
export function Chip({
  tone = "accent",
  icon,
  mono = false,
  children,
}: {
  tone?: Tone;
  icon?: ReactNode;
  mono?: boolean;
  children: ReactNode;
}): JSX.Element {
  const cls = [styles.root, styles[tone], mono ? styles._mono : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <span className={cls}>
      {icon !== undefined && <span className={styles.icon}>{icon}</span>}
      {children}
    </span>
  );
}
