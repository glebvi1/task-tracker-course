import {
  createContext,
  type JSX,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

import * as api from "#src/api/client.ts";
import type { Day, Task } from "#src/domain/model.ts";
import { weekStart } from "#src/domain/time.ts";

import { useSnapshot, useStore } from "./store.tsx";

// Планирование — это режим поверх обычных списков, а не отдельный экран. Владелец включает
// его одной кнопкой, отмечает задачи прямо там, где они лежат (в том числе группу целиком),
// смотрит итог и подтверждает. До подтверждения на сервер не уходит ничего: выход из режима
// не должен ничего менять, иначе передумать нельзя.
//
// Режим живёт над маршрутами, а не внутри экрана: собрать неделю — значит пройти по
// нескольким проектам, и выбор обязан пережить переход между ними.

/** Неделя — задача получает календарную неделю; день — получает `plannedFor`. */
export type PlanGoal = "week" | "day";

/**
 * Что сделает подтверждение. Планирование недели — не разовый ритуал: неделю собирают в
 * понедельник, а в среду в проекте появляется новая задача, и её надо доложить, не перебирая
 * заново всё уже взятое. Поэтому режим показывает состав недели целиком, а применяет разницу.
 *
 * Для цели «день» разницы нет: там отметка дня ставится заново каждый раз, и `drop` с `keep`
 * всегда пусты.
 */
export interface PlanChanges {
  /** Отмечено, но в неделе ещё не лежит — положить. */
  readonly add: readonly Task[];
  /** Лежит в неделе, но галочку сняли — снять неделю. */
  readonly drop: readonly Task[];
  /** Лежит и остаётся: показать в сводке, но не трогать. */
  readonly keep: readonly Task[];
}

interface Planning {
  goal: PlanGoal | null;
  /** Идентификаторы выбранных задач. */
  picked: ReadonlySet<string>;
  /** День для цели «день». По умолчанию завтра — планируют обычно накануне вечером. */
  day: Day;
  /** Понедельник планируемой недели. По умолчанию текущая. */
  week: Day;
  /** Что уйдёт на сервер по подтверждению. */
  changes: PlanChanges;
  /** Открыта ли итоговая сводка. */
  summary: boolean;
  /** Идёт отправка подтверждённого плана. */
  busy: boolean;
  savedPlan: api.WeekPlan | null;
  failure: string | null;

  start: (goal: PlanGoal) => void;
  stop: () => void;
  toggle: (taskId: string) => void;
  /** Отметить или снять пачку разом — этим работает галочка на заголовке группы. */
  pickMany: (taskIds: readonly string[], on: boolean) => void;
  chooseDay: (day: Day) => void;
  /** Сменить планируемую неделю. Выбор пересобирается под её текущий состав. */
  chooseWeek: (week: Day) => void;
  openSummary: () => void;
  closeSummary: () => void;
  confirm: () => Promise<void>;
}

const PlanningContext = createContext<Planning | null>(null);

export function PlanningProvider({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const { tasks, today, tomorrow } = useSnapshot();
  const { updateTask, reload } = useStore();
  const [goal, setGoal] = useState<PlanGoal | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [day, setDay] = useState<Day>(tomorrow);
  const [week, setWeek] = useState<Day>(() => weekStart(today));
  const [summary, setSummary] = useState(false);
  const [busy, setBusy] = useState(false);
  const [savedPlan, setSavedPlan] = useState<api.WeekPlan | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (goal !== "week") {
      return;
    }
    let active = true;
    void api.weekPlan(week).then(
      (plan) => {
        if (active) {
          setSavedPlan(plan);
          setFailure(null);
        }
      },
      () => {
        if (active) {
          setFailure(
            "Не удалось прочитать первоначальный план. Откройте планирование повторно.",
          );
        }
      },
    );
    return () => {
      active = false;
    };
  }, [goal, week]);

  const stop = useCallback(() => {
    setGoal(null);
    setPicked(new Set());
    setSummary(false);
    setFailure(null);
    setSavedPlan(null);
  }, []);

  const start = useCallback(
    (next: PlanGoal) => {
      const own = weekStart(today);
      setGoal(next);
      // Неделя открывается со своим текущим составом, день — с чистого листа: отметка дня
      // живёт на самой задаче и переставляется каждый раз заново, а неделя накапливается.
      setPicked(next === "week" ? weekPicked(tasks, own) : new Set<string>());
      setSummary(false);
      setDay(tomorrow);
      setWeek(own);
      setSavedPlan(null);
      setFailure(null);
    },
    [tomorrow, today, tasks],
  );

  const chooseWeek = useCallback(
    (next: Day) => {
      const own = planWeek(next);
      setWeek(own);
      setSavedPlan(null);
      setFailure(null);
      // Выбор принадлежит неделе, а не сессии: перенося взгляд на следующую, человек хочет
      // видеть её состав, а не тащить за собой отметки предыдущей.
      setPicked(weekPicked(tasks, own));
    },
    [tasks],
  );

  const toggle = useCallback((taskId: string) => {
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(taskId)) {
        next.add(taskId);
      }
      return next;
    });
  }, []);

  const pickMany = useCallback((taskIds: readonly string[], on: boolean) => {
    setPicked((current) => {
      const next = new Set(current);
      for (const id of taskIds) {
        if (on) {
          next.add(id);
        } else {
          next.delete(id);
        }
      }
      return next;
    });
  }, []);

  const openSummary = useCallback(() => {
    setSummary(true);
  }, []);

  const closeSummary = useCallback(() => {
    setSummary(false);
  }, []);

  const changes = useMemo<PlanChanges>(() => {
    if (goal === "week") {
      return weekChanges(tasks, week, picked);
    }
    if (goal === "day") {
      return { ...NO_CHANGES, add: tasks.filter((t) => picked.has(t.id)) };
    }
    return NO_CHANGES;
  }, [goal, tasks, week, picked]);

  const confirm = useCallback(async () => {
    if (goal === null || (goal === "day" && changes.add.length === 0)) {
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await applyPlan(
        goal === "week" ? { goal, week } : { goal, day },
        goal === "week" ? [...picked] : changes.add.map((task) => task.id),
        { updateTask, confirmWeekPlan: api.confirmWeekPlan },
      );
      await reload();
      stop();
    } catch (error) {
      setFailure(
        error instanceof api.ApiError
          ? error.message
          : "Не удалось подтвердить план. Повторите попытку.",
      );
    } finally {
      setBusy(false);
    }
  }, [goal, changes, day, week, picked, updateTask, reload, stop]);

  const value = useMemo<Planning>(
    () => ({
      goal,
      picked,
      day,
      week,
      changes,
      summary,
      busy,
      savedPlan,
      failure,
      start,
      stop,
      toggle,
      pickMany,
      chooseDay: setDay,
      chooseWeek,
      openSummary,
      closeSummary,
      confirm,
    }),
    [
      goal,
      picked,
      day,
      week,
      changes,
      summary,
      busy,
      savedPlan,
      failure,
      start,
      stop,
      toggle,
      pickMany,
      chooseWeek,
      openSummary,
      closeSummary,
      confirm,
    ],
  );

  return <PlanningContext value={value}>{children}</PlanningContext>;
}

export function usePlanning(): Planning {
  const planning = use(PlanningContext);
  if (planning === null) {
    throw new Error("usePlanning вне PlanningProvider");
  }
  return planning;
}

/**
 * Выбираема ли задача в плане. Закрытую и убитую планировать бессмысленно, поэтому в режиме
 * планирования у них не появляется даже маркер: пустой клик хуже отсутствующего элемента.
 */
export function planEligible(task: Task): boolean {
  return task.status === "backlog" || task.status === "doing";
}

/** Переключение недели не требует создания отдельной сущности или запуска спринта. */
export function planWeek(week: Day): Day {
  return weekStart(week);
}

function taskWeek(task: Task): Day | null {
  const day = task.plannedFor ?? task.eventOn;
  return day === null ? (task.plannedWeek ?? null) : weekStart(day);
}

/**
 * Задачи, уже лежащие в неделе и доступные для планирования. Ими предзаполняется выбор при
 * входе в режим: без этого повторный заход выглядел бы как «неделя пустая», и доложить одну
 * задачу значило бы перещёлкать заново все прежние.
 *
 * Закрытые и убитые сюда не попадают намеренно: маркера выбора у них нет, снять галочку
 * нельзя — а значит и снимать их неделю режим не вправе.
 */
export function weekPicked(tasks: readonly Task[], week: Day): Set<string> {
  const own = weekStart(week);
  return new Set(
    tasks
      .filter((t) => taskWeek(t) === own && planEligible(t))
      .map((t) => t.id),
  );
}

/**
 * Разница между отмеченным и тем, что в неделе уже лежит. Считается здесь, а не в момент
 * записи, потому что её показывают до подтверждения: человек должен видеть, что именно
 * изменится, — особенно изъятия, которых он мог не хотеть.
 */
export function weekChanges(
  tasks: readonly Task[],
  week: Day,
  picked: ReadonlySet<string>,
): PlanChanges {
  const own = weekStart(week);
  const add: Task[] = [];
  const drop: Task[] = [];
  const keep: Task[] = [];

  for (const task of tasks) {
    const inWeek = taskWeek(task) === own;
    if (picked.has(task.id)) {
      (inWeek ? keep : add).push(task);
      continue;
    }
    // Снять можно только то, у чего есть маркер: закрытая задача недели остаётся на месте.
    if (inWeek && planEligible(task)) {
      drop.push(task);
    }
  }
  return { add, drop, keep };
}

/** Пустой набор — для цели «день», где разницы не бывает. */
const NO_CHANGES: PlanChanges = { add: [], drop: [], keep: [] };

// ─── Применение плана ──────────────────────────────────────────────────────────

/** Куда именно кладём выбранное: в день или в неделю, которой принадлежит `week`. */
export type PlanTarget =
  | { goal: "day"; day: Day }
  | { goal: "week"; week: Day };

/** Неделю подтверждает сервер атомарно: тот же путь сохраняет первоначальный план для вики. */
export async function applyPlan(
  target: PlanTarget,
  taskIds: readonly string[],
  client: {
    updateTask: (id: string, patch: { plannedFor: Day }) => Promise<void>;
    confirmWeekPlan: (
      week: Day,
      taskIds: readonly string[],
    ) => Promise<unknown>;
  },
): Promise<void> {
  if (target.goal === "week") {
    await client.confirmWeekPlan(weekStart(target.week), taskIds);
    return;
  }
  const writes = taskIds.map((id) =>
    client.updateTask(id, { plannedFor: target.day }),
  );
  await Promise.all(writes);
}
