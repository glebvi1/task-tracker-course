import {
  type JSX,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useRef,
  useState,
} from "react";

import type { Project, Task } from "#src/domain/model.ts";
import { dayLabel } from "#src/domain/time.ts";
import { planEligible, usePlanning } from "#src/store/planning.tsx";
import { useStore } from "#src/store/store.tsx";
import { Checkbox } from "#src/ui/Checkbox.tsx";
import { Chip } from "#src/ui/Chip.tsx";
import { InlineText } from "#src/ui/InlineText.tsx";
import { Pick } from "#src/ui/Pick.tsx";
import { ProjectTag } from "#src/ui/ProjectTag.tsx";
import { IconBell, IconChevronDown, IconClock } from "#src/ui/icon.tsx";
import { useCoarse } from "#src/ui/pointer.ts";

import styles from "./TaskRow.module.scss";

// Задача — строка, а не карточка: карточка появляется только там, где элемент можно
// перетаскивать. Вся иерархия списка держится на отступах и ступенях фона, разделительных
// линий между строками нет.
//
// Название правится прямо здесь и в один клик: опечатка в заголовке — самая частая правка
// в трекере, и ради неё открывать карточку слишком дорого. Карточку открывает двойной
// клик или шеврон справа.
//
// На тач-экране всё иначе: там название — кнопка, и один тап открывает карточку. Причин две.
// Двойной тап на телефоне ненадёжен (`MouseEvent.detail` в тач-событиях — синтетика с
// разбросом по устройствам), а фокус в поле мельче 16px заставляет iOS Safari увеличить
// вьюпорт и обратно его не вернуть — отсюда и «вёрстка ломается при двойном клике». Поднять
// строку списка до 16px значило бы разредить самый плотный экран, поэтому поля на телефоне в
// строке просто нет: правку названия принимает карточка, где оно и так набрано в 20px.
export function TaskRow({
  task,
  project,
  onOpen,
  action,
  pickable = true,
}: {
  task: Task;
  /** Метка проекта. Не показываем внутри самого проекта — там она была бы шумом. */
  project: Project | undefined;
  onOpen: () => void;
  /** Правое действие, специфичное для экрана: взять в спринт, убрать из спринта. */
  action?: ReactNode;
  /**
   * Участвует ли строка в выборе плана. Список задач недели показывает то, что уже
   * зафиксировано, — второй маркер выбора в такой строке означал бы «положить туда, где
   * задача и так лежит», а два кружка рядом с галочкой просто путают.
   */
  pickable?: boolean;
}): JSX.Element {
  const { updateTask } = useStore();
  const planning = usePlanning();
  const coarse = useCoarse();
  // Черновик живёт только пока строку правят; вне правки показывается сама задача. Иначе
  // название пришлось бы синхронизировать с внешними изменениями — из бота или из
  // карточки, открытой поверх этой же строки.
  const [draft, setDraft] = useState<string | null>(null);
  // Отмена держится флагом, а не состоянием: `blur` приходит сразу за Escape и без флага
  // сохранил бы то, от чего только что отказались.
  const cancelRef = useRef(false);

  const done = task.status === "done";
  const closed = done || task.status === "killed";
  const picking = pickable && planning.goal !== null && planEligible(task);
  const picked = planning.picked.has(task.id);

  // Галочка отвечает ровно за «сделана» — тем же, чем она отмечена. У убитой задачи она
  // снята, и клик по ней означает «всё-таки сделал», а не возврат в бэклог: иначе кнопка
  // с подписью «Закрыть задачу» открывала бы задачу обратно.
  function onToggle(): void {
    void updateTask(task.id, { status: done ? "backlog" : "done" });
  }

  function commitTitle(): void {
    const edited = draft;
    setDraft(null);
    if (cancelRef.current) {
      cancelRef.current = false;
      return;
    }
    if (edited === null) {
      return;
    }
    const next = edited.trim();
    // Пустое название задачу не описывает, а неизменившееся незачем везти на сервер.
    if (next.length === 0 || next === task.title) {
      return;
    }
    void updateTask(task.id, { title: next });
  }

  function onTitleKeys(e: KeyboardEvent<HTMLTextAreaElement>): void {
    // Заголовок однострочный: перевод строки в нём не значит ничего, поэтому до поля не
    // доходит ни один из двух Enter'ов.
    if (e.key === "Enter") {
      e.preventDefault();
      if (!e.shiftKey) {
        e.currentTarget.blur();
      }
      return;
    }
    if (e.key === "Escape") {
      cancelRef.current = true;
      setDraft(null);
      e.currentTarget.blur();
    }
  }

  function onTitlePress(e: MouseEvent<HTMLTextAreaElement>): void {
    if (picking) {
      // В режиме планирования строка целиком — цель выбора: попасть по маленькому
      // маркеру слева на каждой из десятка задач тяжелее, чем по названию.
      e.preventDefault();
      planning.toggle(task.id);
      return;
    }
    // Двойной клик перехватывается до того, как браузер выделит слово: иначе открытие
    // карточки сопровождалось бы вспышкой выделения.
    if (e.detail >= 2) {
      e.preventDefault();
      e.currentTarget.blur();
      onOpen();
    }
  }

  // Тач-версия названия. Строка целиком — одна цель: в режиме планирования она выбирает
  // задачу, вне режима открывает карточку.
  function onTitleTap(): void {
    if (picking) {
      planning.toggle(task.id);
      return;
    }
    onOpen();
  }

  const cls = [
    styles.root,
    task.status === "done" ? styles._done : "",
    task.status === "killed" ? styles._killed : "",
    picking && picked ? styles._picked : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cls}>
      {picking && (
        <Pick
          checked={picked}
          title={picked ? "Убрать из плана" : "Взять в план"}
          onToggle={() => {
            planning.toggle(task.id);
          }}
        />
      )}
      <Checkbox
        checked={done}
        title={done ? "Вернуть в работу" : "Закрыть задачу"}
        onToggle={onToggle}
      />
      {coarse ? (
        <button
          className={styles.titleTap}
          // Шеврон «Открыть карточку» на тач-экране скрыт, поэтому назначение объясняет сама
          // строка: без этого скринридер прочитал бы просто «кнопка: Позвонить Никите».
          aria-label={`${task.title} — открыть карточку`}
          type="button"
          onClick={onTitleTap}
        >
          {task.title}
        </button>
      ) : (
        <InlineText
          className={styles.title}
          label="Название задачи"
          maxLength={400}
          readOnly={picking}
          value={draft ?? task.title}
          onBlur={commitTitle}
          onChange={setDraft}
          onKeyDown={onTitleKeys}
          onMouseDown={onTitlePress}
        />
      )}
      <div className={styles.marks}>
        {task.status === "doing" && <Chip tone="off">в работе</Chip>}
        {task.eventOn !== null && (
          <Chip icon={<IconClock />} mono tone="accent">
            {task.eventTime ?? dayLabel(task.eventOn)}
          </Chip>
        )}
        {task.remindOn !== null && (
          <Chip icon={<IconBell />} tone="warn">
            {dayLabel(task.remindOn)}
          </Chip>
        )}
        {project !== undefined && (
          <ProjectTag
            id={project.id}
            name={project.name}
            muted={closed}
            system={project.system}
          />
        )}
      </div>
      {/* На тач-экране двойного клика нет, поэтому шеврон там виден всегда. */}
      <button
        className={styles.expand}
        aria-label="Открыть карточку"
        title="Открыть карточку"
        type="button"
        onClick={onOpen}
      >
        <IconChevronDown />
      </button>
      {action !== undefined && <div className={styles.action}>{action}</div>}
    </div>
  );
}
