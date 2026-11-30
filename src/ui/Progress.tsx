import type { JSX } from "react";

import styles from "./Progress.module.scss";

// «Сделано из взятого» — счёт закрытых задач отрезка. Полосы здесь нет намеренно: полоса
// живёт в календаре (`PlanFact`), а рядом со списком она превратила бы каждый спринт в
// диаграмму. Знаменатель — все задачи отрезка, включая убитые: задачу брали в неделю и не
// сделали, а вычесть её значило бы улучшить неделю задним числом.
export function Progress({
  done,
  total,
}: {
  done: number;
  total: number;
}): JSX.Element | null {
  // Делить нечего — счётчика нет вовсе: «0 / 0» не отвечает ни на один вопрос.
  if (total === 0) {
    return null;
  }
  const cls = done === total ? `${styles.root} ${styles._full}` : styles.root;
  return (
    <span
      className={cls}
      aria-label={`сделано ${String(done)} из ${String(total)}`}
    >
      {done} / {total}
    </span>
  );
}
