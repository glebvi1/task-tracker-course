import type { CSSProperties, JSX } from "react";

import styles from "./Marks.module.scss";

// Язык меток календаря. Одна метка — одна задача дня, и читается она без легенды: заливка
// значит «закрыта», кольцо — «открыта или запланирована», серое кольцо — «убита». Убитая
// задача теряет цвет проекта намеренно: она никуда его не потратила.
//
// Цвет проекта — единственная цветовая ось раздела. Ради неё метки и заведены: без цвета
// месяц показывал бы только «сколько», а с ним ещё и «куда».

export interface Mark {
  readonly id: string;
  readonly kind: "done" | "open" | "killed";
  /** Цвет проекта. У убитой задачи не используется. */
  readonly color: string;
  /** Подсказка при наведении — заголовок задачи. */
  readonly title: string;
}

export function Marks({
  marks,
  limit = 6,
}: {
  marks: readonly Mark[];
  /** Сколько меток влезает в ячейку; остальные сворачиваются в «+N». */
  limit?: number;
}): JSX.Element {
  const shown = marks.slice(0, limit);
  const hidden = marks.length - shown.length;

  return (
    <span className={styles.root}>
      {shown.map((mark) => (
        <span
          key={mark.id}
          className={`${styles.mark} ${styles[`_${mark.kind}`]}`}
          style={paint(mark)}
          title={mark.title}
        />
      ))}
      {hidden > 0 && <span className={styles.more}>+{String(hidden)}</span>}
    </span>
  );
}

// Цвет проекта известен только во время выполнения (он считается из идентификатора),
// поэтому заливка и кольцо приходят инлайном, а форма и размер остаются в модуле.
function paint(mark: Mark): CSSProperties {
  if (mark.kind === "done") {
    return { background: mark.color };
  }
  if (mark.kind === "open") {
    return { boxShadow: `inset 0 0 0 1.5px ${mark.color}` };
  }
  return {};
}
