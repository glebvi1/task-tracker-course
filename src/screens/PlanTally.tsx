import type { JSX } from "react";

import type { PlanChanges } from "#src/store/planning.tsx";

import styles from "./PlanTally.module.scss";

// Счётчик режима планирования недели: состав и дельта. После того как вход в неделю стал
// предзаполняться её текущим составом, «выбрано 12» превратилось в прямую ложь — человек не
// нажимал двенадцать раз. Поэтому чисел два: «в неделе 12» отвечает на вопрос «сколько я на
// себя беру», «+3 −1» — на вопрос «что я сейчас натворил».
//
// Компонент общий для панели и окна настроек: числа обязаны быть буквально одними и теми же,
// а не двумя независимыми подсчётами.
export function PlanTally({ changes }: { changes: PlanChanges }): JSX.Element {
  const total = changes.keep.length + changes.add.length;
  const quiet = changes.add.length + changes.drop.length === 0;

  return (
    <span className={styles.root}>
      <span className={styles.total}>в неделе {total}</span>
      {changes.add.length > 0 && (
        <span className={styles.add}>+{changes.add.length}</span>
      )}
      {/* Минус типографский (U+2212), а не дефис: рядом с плюсом дефис проседает. */}
      {changes.drop.length > 0 && (
        <span className={styles.drop}>−{changes.drop.length}</span>
      )}
      {/* Причина, по которой главная кнопка справа выключена. Стоит на месте дельты:
          у `disabled`-кнопки браузер не показывает `title`, а тултип требовал бы наведения —
          вопрос «почему серая» возникает раньше. */}
      {quiet && <span className={styles.quiet}>без изменений</span>}
    </span>
  );
}
