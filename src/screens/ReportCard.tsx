import { type JSX, useState } from "react";

import * as api from "#src/api/client.ts";
import type { Report, ReportKind } from "#src/domain/model.ts";
import {
  dayLabelFull,
  monthLabel,
  moscowTime,
  weekLabel,
} from "#src/domain/time.ts";
import { Button } from "#src/ui/Button.tsx";
import { PlanFact } from "#src/ui/PlanFact.tsx";

import styles from "./ReportCard.module.scss";

// Разбор ментора в вебе. Отчёт приходит в Телеграм и живёт в базе — здесь он показывается
// на своём месте в календаре: сухой план/факт сверху, текст ниже цитатой.
//
// Цитата ограничена по ширине: разбор — это абзацы, а строка в 120 символов не читается,
// сколько бы места ни было на экране.
export function ReportCard({ report }: { report: Report }): JSX.Element {
  const [full, setFull] = useState(false);
  const { facts } = report;
  // Длина считается по тексту, а не измеряется в разметке: разбор либо в три строки, либо
  // на страницу, и промежуточных случаев, ради которых стоило бы мерить, почти не бывает.
  const long = report.mentorText.length > 260;

  return (
    <article className={styles.root}>
      <header className={styles.head}>
        <span className={styles.kind}>{KINDS[report.kind]}</span>
        <span className={styles.when}>{when(report)}</span>
        {report.roleName !== "" && (
          <span className={styles.role}>{report.roleName}</span>
        )}
        <span className={styles.at}>
          {moscowTime(new Date(report.createdAt))}
        </span>
      </header>

      <PlanFact
        carried={facts.carried}
        done={facts.done}
        killed={facts.killed}
        planned={facts.planned}
      />

      {report.mentorText === "" ? (
        <p className={styles.blank}>
          Разбор не пришёл — в отчёте только план/факт.
        </p>
      ) : (
        <div className={styles.quote}>
          <p
            className={
              long && !full ? `${styles.text} ${styles._cut}` : styles.text
            }
          >
            {report.mentorText}
          </p>
          {long && (
            <button
              className={styles.more}
              type="button"
              onClick={() => {
                setFull(!full);
              }}
            >
              {full ? "свернуть" : "читать"}
            </button>
          )}
        </div>
      )}
    </article>
  );
}

/**
 * Кнопка «собрать отчёт сейчас». Нужна там, где период уже прожит, а разбора нет:
 * расписание могло не сработать, а ждать следующего прогона ради прошлой недели незачем.
 */
export function BuildReport({
  kind,
  label,
  onBuilt,
}: {
  kind: ReportKind;
  label: string;
  onBuilt: () => void;
}): JSX.Element {
  const [busy, setBusy] = useState(false);
  const [broken, setBroken] = useState(false);

  function build(): void {
    setBusy(true);
    setBroken(false);
    void (async () => {
      try {
        await api.buildReport(kind);
        onBuilt();
      } catch {
        setBroken(true);
      } finally {
        setBusy(false);
      }
    })();
  }

  return (
    <span className={styles.build}>
      <Button disabled={busy} variant="primary" onClick={build}>
        {busy ? "Собираем" : label}
      </Button>
      {broken && <span className={styles.broken}>не получилось</span>}
    </span>
  );
}

const KINDS: Record<ReportKind, string> = {
  morning: "Утро",
  evening: "Вечер",
  weekly: "Неделя",
  monthly: "Месяц",
};

// День отчёта значит разное в зависимости от вида: у недельного это понедельник недели,
// у месячного — первое число месяца. Подпись обязана говорить о периоде, а не о дате ключа.
function when(report: Report): string {
  if (report.kind === "weekly") {
    return weekLabel(report.day);
  }
  if (report.kind === "monthly") {
    return monthLabel(report.day);
  }
  return dayLabelFull(report.day);
}
