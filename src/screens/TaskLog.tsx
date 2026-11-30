import {
  type JSX,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";

import type { TaskLog as LogRecord } from "#src/domain/model.ts";
import { dayLabel, moscowDay, moscowTime } from "#src/domain/time.ts";
import { useSnapshot, useStore } from "#src/store/store.tsx";
import { Button } from "#src/ui/Button.tsx";
import { Chip } from "#src/ui/Chip.tsx";
import { InlineText } from "#src/ui/InlineText.tsx";
import { Empty } from "#src/ui/State.tsx";
import { IconTrash } from "#src/ui/icon.tsx";

import styles from "./TaskLog.module.scss";

// Лента записей по задаче: что сделал, где застрял, чем закрыл. Её читает ментор, когда
// собирает разбор, — поэтому запись должна правиться руками: строка, надиктованная боту,
// приходит в лог как расслышалась, и жить с опечаткой в материале для разбора незачем.
//
// Новые записи сверху: свежая часть истории нужна чаще старой, а лог со временем длинный.
export function TaskLog({ taskId }: { taskId: string }): JSX.Element {
  const { logs } = useSnapshot();
  const { createLog } = useStore();
  const [entry, setEntry] = useState("");

  const feed = logs
    .filter((l) => l.taskId === taskId)
    .slice()
    .sort((a, b) => b.at.localeCompare(a.at));

  function onAdd(): void {
    const text = entry.trim();
    if (text.length === 0) {
      return;
    }
    void createLog(taskId, text);
    setEntry("");
  }

  return (
    <section className={styles.root}>
      <div className={styles.head}>Лог задачи</div>

      <div className={styles.composer}>
        <textarea
          className={styles.entry}
          placeholder="Что сделал, где застрял, чем закрыл"
          value={entry}
          onChange={(e) => {
            setEntry(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              onAdd();
            }
          }}
        />
        {/* Кнопка появляется только когда есть что дописывать: в покое лог — лента, а не форма. */}
        {entry.trim().length > 0 && (
          <div className={styles.send}>
            <Button variant="primary" onClick={onAdd}>
              Дописать
            </Button>
          </div>
        )}
      </div>

      {feed.length === 0 ? (
        <Empty
          hint="Заметки о ходе работы и результате задачи."
          title="Лог пока пуст"
        />
      ) : (
        <ol className={styles.feed}>
          {feed.map((l) => (
            <Entry key={l.id} log={l} />
          ))}
        </ol>
      )}
    </section>
  );
}

/**
 * Одна запись. Текст всегда лежит в поле — клик ставит каретку туда, куда пришёлся, и
 * запись не «превращается» в форму.
 *
 * Источник правка не меняет: запись остаётся историей своего канала, а не переезжает в
 * веб оттого, что в ней исправили букву.
 */
function Entry({ log }: { log: LogRecord }): JSX.Element {
  const { updateLog, deleteLog } = useStore();
  // Черновик живёт только пока запись правят; вне правки показывается сама запись —
  // так её не нужно синхронизировать с тем, что пришло в лог из бота.
  const [draft, setDraft] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  // Отмена держится флагом, а не состоянием: `blur` приходит сразу за Escape и без флага
  // сохранил бы то, от чего только что отказались.
  const cancelRef = useRef(false);
  const recordRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (window.location.hash === `#log-${encodeURIComponent(log.id)}`) {
      recordRef.current?.scrollIntoView({ block: "center" });
    }
  }, [log.id]);

  function commit(): void {
    const edited = draft;
    setEditing(false);
    setDraft(null);
    if (cancelRef.current) {
      cancelRef.current = false;
      return;
    }
    if (edited === null) {
      return;
    }
    const next = edited.trim();
    // Пустая запись ничего не рассказывает, а неизменившуюся незачем везти на сервер.
    if (next.length === 0 || next === log.text) {
      return;
    }
    void updateLog(log.id, next);
  }

  function onKeys(e: KeyboardEvent<HTMLTextAreaElement>): void {
    // Запись — абзац, а не заголовок: `Enter` здесь переносит строку, а сохраняет
    // отдельное сочетание. Иначе лог нельзя было бы вести списком.
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      e.currentTarget.blur();
      return;
    }
    if (e.key === "Escape") {
      cancelRef.current = true;
      setDraft(null);
      e.currentTarget.blur();
    }
  }

  const at = new Date(log.at);
  const own = log.source === "web";

  return (
    <li
      ref={recordRef}
      className={own ? `${styles.record} ${styles._own}` : styles.record}
      id={`log-${log.id}`}
    >
      <div className={styles.recordHead}>
        <span className={styles.stamp}>
          {dayLabel(moscowDay(at))}, {moscowTime(at)}
        </span>
        {/* Своя запись подписи не требует: веб — место, где на неё и смотрят. */}
        {!own && <Chip tone="off">{sourceLabel(log.source)}</Chip>}
        <button
          className={styles.drop}
          aria-label="Удалить запись"
          type="button"
          onClick={() => {
            void deleteLog(log.id);
          }}
        >
          <IconTrash />
        </button>
      </div>

      <InlineText
        className={styles.text}
        label="Текст записи"
        value={draft ?? log.text}
        onBlur={commit}
        onChange={setDraft}
        onFocus={() => {
          setEditing(true);
        }}
        onKeyDown={onKeys}
      />
      {editing && (
        <div className={styles.hint}>⌘↵ сохранить · Esc отменить</div>
      )}
    </li>
  );
}

/**
 * Исчерпывающий `switch` без `default`: новый источник должен ломать сборку, а не молча
 * показываться как «веб». Цепочка `if` с общим возвратом именно это и делала.
 */
function sourceLabel(source: LogRecord["source"]): string {
  switch (source) {
    case "telegram": {
      return "телеграм";
    }
    case "calendar": {
      return "календарь";
    }
    case "rule": {
      return "правило";
    }
    case "web": {
      return "веб";
    }
  }
}
