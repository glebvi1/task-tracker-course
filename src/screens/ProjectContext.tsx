import {
  type ChangeEvent,
  type DragEvent,
  type JSX,
  type KeyboardEvent,
  type ReactNode,
  useRef,
  useState,
} from "react";

import type { ProjectContext } from "#src/domain/model.ts";
import { useSnapshot, useStore } from "#src/store/store.tsx";
import { Button } from "#src/ui/Button.tsx";
import { Chip } from "#src/ui/Chip.tsx";
import { IconChevronDown, IconTrash } from "#src/ui/icon.tsx";

import styles from "./ProjectContext.module.scss";
import { ago, plural, textFiles, wordsLabel } from "./material.ts";

// Контекст проекта — файлы и зеркала гугл-таблиц, которые ментор читает, когда разбирает
// проект. В покое блок свёрнут в одну строку: контекст настраивают раз в месяц, а задачи
// смотрят каждый день, и отжимать список задач вниз ради редкой настройки нельзя.

export function ProjectContextBlock({
  projectId,
  expanded = false,
}: {
  projectId: string;
  expanded?: boolean;
}): JSX.Element {
  const { contexts } = useSnapshot();
  const [open, setOpen] = useState(() => expanded || storedOpen(projectId));
  // Отсчёт «обновлена 3 часа назад» берётся один раз, при создании блока: подпись про
  // суточную синхронизацию не обязана тикать, а вычисление времени в рендере — примесь.
  const [now] = useState(() => new Date());

  const own = contexts.filter((c) => c.projectId === projectId);

  function toggle(): void {
    const next = !open;
    setOpen(next);
    // Раскрытие переживает перезагрузку так же, как дерево проектов в сайдбаре: если
    // человек развернул контекст, он с ним сейчас и работает.
    window.localStorage.setItem(openKey(projectId), next ? "1" : "0");
  }

  return (
    <section className={styles.root}>
      <button
        className={open ? `${styles.head} ${styles._open}` : styles.head}
        aria-expanded={open}
        type="button"
        onClick={toggle}
      >
        <span className={styles.caret}>
          <IconChevronDown />
        </span>
        <span className={styles.title}>Материалы</span>
        <span className={styles.summary}>{contextSummary(own)}</span>
      </button>

      {open && (
        <div className={styles.body}>
          {/* Первый из трёх сигналов, что материалы читает агент: подзаголовок, мера
              в подвале и предупреждение при переполнении. Всё словами и цифрами. */}
          <p className={styles.about}>Справочные материалы проекта</p>

          {own.length === 0 ? (
            <p className={styles.blank}>
              пока пусто — перетащите файл сюда или дайте ссылку на таблицу
            </p>
          ) : (
            <div className={styles.list}>
              {own.map((c) => (
                <Row key={c.id} item={c} now={now} />
              ))}
            </div>
          )}

          <Adder projectId={projectId} />
        </div>
      )}
    </section>
  );
}

/**
 * Экран проекта как зона перетаскивания. Оверлей поднимается только когда тащат файлы:
 * на выделенный текст или ссылку он был бы ложной тревогой.
 */
export function ContextDrop({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}): JSX.Element {
  const { addContextFile } = useStore();
  const [over, setOver] = useState(false);
  // Счётчик, а не флаг: `dragenter` и `dragleave` приходят от каждого вложенного элемента,
  // и по флагу оверлей мигал бы на каждой внутренней границе экрана.
  const depthRef = useRef(0);

  function onEnter(e: DragEvent<HTMLDivElement>): void {
    if (!dragsFiles(e)) {
      return;
    }
    depthRef.current += 1;
    setOver(true);
  }

  function onLeave(e: DragEvent<HTMLDivElement>): void {
    if (!dragsFiles(e)) {
      return;
    }
    depthRef.current -= 1;
    if (depthRef.current <= 0) {
      depthRef.current = 0;
      setOver(false);
    }
  }

  function onOver(e: DragEvent<HTMLDivElement>): void {
    // Без отмены умолчания браузер откроет файл вкладкой вместо того, чтобы отдать его нам.
    if (dragsFiles(e)) {
      e.preventDefault();
    }
  }

  function onDrop(e: DragEvent<HTMLDivElement>): void {
    if (!dragsFiles(e)) {
      return;
    }
    e.preventDefault();
    depthRef.current = 0;
    setOver(false);
    const dropped = textFiles(e.dataTransfer.files);
    if (dropped.length > 0) {
      void put(dropped, projectId, addContextFile);
    }
  }

  return (
    <div
      className={styles.zone}
      onDragEnter={onEnter}
      onDragLeave={onLeave}
      onDragOver={onOver}
      onDrop={onDrop}
    >
      {children}
      {over && (
        <div className={styles.overlay}>
          <span className={styles.overlayCard}>
            <span className={styles.overlayText}>
              Отпустите — положим в контекст проекта
            </span>
            {/* Формат назван прямо в оверлее: иначе брошенный pdf исчезал бы молча. */}
            <span className={styles.overlayHint}>принимаем .txt и .md</span>
          </span>
        </div>
      )}
    </div>
  );
}

function Row({
  item,
  now,
}: {
  item: ProjectContext;
  /** Точка отсчёта давности. Приходит сверху, чтобы у всех строк она была одна. */
  now: Date;
}): JSX.Element {
  const { deleteContext } = useStore();
  const sheet = item.kind === "sheet";

  return (
    <div className={item.enabled ? styles.row : `${styles.row} ${styles._off}`}>
      {/* Выключить дешевле, чем удалить: пока агент не управляет контекстом сам, лишнее
          убирают из промпта, не теряя сам материал. */}
      <span className={styles.name} title={item.name}>
        {item.name}
      </span>
      <span className={styles.size}>{wordsLabel(item.chars)}</span>
      {/* Чип только у таблицы: файл — умолчание, и метка на нём была бы шумом. */}
      {sheet && <Chip tone="off">таблица</Chip>}
      {/* Таблица перечитывается раз в сутки сама, поэтому важно не «когда подключили», а
          насколько свежо зеркало. */}
      {item.syncedAt !== null && (
        <span className={styles.synced}>
          обновлена {ago(item.syncedAt, now)}
        </span>
      )}
      <span className={styles.actions}>
        {sheet && item.sourceUrl !== "" && (
          <a
            className={styles.action}
            href={item.sourceUrl}
            rel="noreferrer"
            target="_blank"
            title="Открыть таблицу"
          >
            открыть
          </a>
        )}
        <button
          className={styles.remove}
          aria-label="Убрать из контекста"
          title="Убрать из контекста"
          type="button"
          onClick={() => {
            void deleteContext(item.id);
          }}
        >
          <IconTrash />
        </button>
      </span>
    </div>
  );
}

function Adder({ projectId }: { projectId: string }): JSX.Element {
  const { addContextFile, addContextSheet } = useStore();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const pickerRef = useRef<HTMLInputElement>(null);

  function onPicked(e: ChangeEvent<HTMLInputElement>): void {
    const chosen = textFiles(e.target.files);
    // Значение сбрасываем сразу: иначе повторный выбор того же файла не даст `change`.
    e.target.value = "";
    if (chosen.length === 0) {
      return;
    }
    setBusy(true);
    void (async () => {
      await put(chosen, projectId, addContextFile);
      setBusy(false);
    })();
  }

  function onUrlKeys(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key !== "Enter") {
      return;
    }
    const link = url.trim();
    if (link.length === 0) {
      return;
    }
    setBusy(true);
    void (async () => {
      const added = await addContextSheet(projectId, link);
      // При отказе ссылка остаётся в поле: чаще всего таблица просто не открыта роботу, и
      // после выдачи доступа отправляют тот же адрес повторно.
      if (added !== null) {
        setUrl("");
      }
      setBusy(false);
    })();
  }

  return (
    <div className={styles.add}>
      <input
        ref={pickerRef}
        className={styles.picker}
        accept=".txt,.md,text/plain,text/markdown"
        multiple
        type="file"
        onChange={onPicked}
      />
      <Button
        disabled={busy}
        onClick={() => {
          pickerRef.current?.click();
        }}
      >
        Файл
      </Button>
      <input
        className={styles.url}
        disabled={busy}
        placeholder="Ссылка на таблицу Google"
        value={url}
        onChange={(e) => {
          setUrl(e.target.value);
        }}
        onKeyDown={onUrlKeys}
      />
    </div>
  );
}

/**
 * Мера того, сколько контекста реально доедет до ментора. Видна всегда, а не только при
 * переполнении: молча потерянный хвост — худший из отказов, и будущую проблему лучше
 * показать заранее. Цифра приблизительная сверху: бюджет сервер делит между всеми
 * проектами разбора, поэтому одному проекту достаётся не больше показанного.
 */

export function contextSummary(items: readonly ProjectContext[]): string {
  if (items.length === 0) {
    return "пусто";
  }

  const files = items.filter((c) => c.kind === "file").length;
  const sheets = items.length - files;
  const chars = items.reduce((sum, c) => sum + c.chars, 0);

  const parts: string[] = [];
  if (files > 0) {
    parts.push(`${String(files)} ${plural(files, "файл", "файла", "файлов")}`);
  }
  if (sheets > 0) {
    parts.push(
      `${String(sheets)} ${plural(sheets, "таблица", "таблицы", "таблиц")}`,
    );
  }
  parts.push(wordsLabel(chars));
  return parts.join(" · ");
}

// ─── Файлы ─────────────────────────────────────────────────────────────────────

async function put(
  files: readonly File[],
  projectId: string,
  add: (projectId: string, file: File) => Promise<ProjectContext | null>,
): Promise<void> {
  // Последовательно, а не пачкой: отказ по одному файлу должен назвать себя, а не утонуть
  // среди одновременных ответов — плашка ошибок показывает последнюю причину.
  for (const file of files) {
    await add(projectId, file);
  }
}

function dragsFiles(e: DragEvent<HTMLDivElement>): boolean {
  return e.dataTransfer.types.includes("Files");
}

// ─── Память раскрытия ──────────────────────────────────────────────────────────

function openKey(projectId: string): string {
  return `tracker.project.context.${projectId}`;
}

function storedOpen(projectId: string): boolean {
  // По умолчанию свёрнуто: в покое контекст — одна строка над задачами.
  return window.localStorage.getItem(openKey(projectId)) === "1";
}
