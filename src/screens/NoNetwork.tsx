import type { JSX } from "react";
import { useNavigate } from "react-router-dom";

import { listenReturnPath } from "#src/screens/listen/memory.ts";
import { Button } from "#src/ui/Button.tsx";
import { Empty } from "#src/ui/State.tsx";
import { IconHeadphones } from "#src/ui/icon.tsx";

import styles from "./NoNetwork.module.scss";

// Разделы задач без сети. Не красный `Failure` — «сломалось» здесь неправда, это обычное
// состояние в метро; и не бесконечная загрузка. Данные задач офлайн намеренно не хранятся.
export function NoNetwork(): JSX.Element {
  const navigate = useNavigate();
  return (
    <div className={styles.root}>
      <Empty
        action={
          <Button
            className={styles.go}
            variant="primary"
            onClick={() => {
              void navigate(listenReturnPath());
            }}
          >
            <IconHeadphones />
            Перейти в «Слушать»
          </Button>
        }
        hint="Проекты, календарь и отчёты открываются только с сетью. Выпуски и выводы работают и без неё."
        title="Нет сети"
      />
    </div>
  );
}
