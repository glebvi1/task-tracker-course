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
import { ApiError, type GoalInput, type TaskInput } from "#src/api/client.ts";
import type {
  Day,
  Goal,
  OwnerContext,
  Project,
  ProjectContext,
  Recurrence,
  Snapshot,
  Sprint,
  Task,
} from "#src/domain/model.ts";
import { weekStart } from "#src/domain/time.ts";
import { authorized as listenAuthorized } from "#src/listen/sync.ts";

// Стор — единственный слой между экранами и `api/client.ts`. Он держит сессию и снапшот
// (всё состояние трекера одним запросом: система личная, объёмы маленькие) и предоставляет
// действия. Правки применяются оптимистично: галочка на задаче должна срабатывать мгновенно,
// а ответ сервера потом заменяет запись целиком. Если запрос упал — показываем причину и
// перезагружаем снапшот, чтобы оптимистичная правка не разошлась с реальностью молча.
//
// Отчёты, роли, дневник и разбор голосовухи в снапшот не входят: это отдельные ленты, и
// читают их сами экраны напрямую через клиент.
//
// Создающие действия возвращают созданную сущность (или `null`, если запрос не прошёл) —
// вызывающему часто нужен идентификатор сразу: перейти в новый проект, положить задачу в
// только что заведённый спринт.

interface Store {
  /** Завершилась ли первичная проверка сессии. До этого экраны не решают про редирект. */
  ready: boolean;
  authorized: boolean;
  /**
   * Сервер не ответил. Это не «не авторизован»: без сети приложение не просит пароль, а
   * помнит последний известный вход и открывает то, что работает без сети.
   */
  offline: boolean;
  /**
   * На этом устройстве уже входили. Без сети и с истёкшим входом «Слушать» живёт на данных
   * устройства, а у того, кто не входил ни разу, их нет — и спрашивать сервер незачем.
   */
  hadSession: boolean;
  snapshot: Snapshot | null;
  /** Последняя неудача фонового запроса — показывается плашкой и гасится вручную. */
  failure: string | null;

  login: (password: string) => Promise<boolean>;
  logout: () => Promise<void>;
  reload: () => Promise<void>;
  dismissFailure: () => void;

  createProject: (input: {
    name: string;
    note?: string;
  }) => Promise<Project | null>;
  updateProject: (
    id: string,
    patch: { name?: string; note?: string; archived?: boolean },
  ) => Promise<void>;
  deleteProject: (id: string) => Promise<void>;

  createGoal: (input: GoalInput) => Promise<Goal | null>;
  updateGoal: (id: string, patch: Partial<GoalInput>) => Promise<void>;
  deleteGoal: (id: string) => Promise<void>;

  createSprint: (input: {
    projectId: string;
    startsOn: Day;
    endsOn: Day;
    title?: string;
  }) => Promise<Sprint | null>;
  updateSprint: (
    id: string,
    patch: { title?: string; startsOn?: Day; endsOn?: Day },
  ) => Promise<void>;
  deleteSprint: (id: string) => Promise<void>;

  createTask: (input: TaskInput) => Promise<Task | null>;
  updateTask: (id: string, patch: Partial<TaskInput>) => Promise<void>;
  deleteTask: (id: string) => Promise<void>;
  setRoutineCheck: (
    routineId: string,
    day: Day,
    done: boolean,
  ) => Promise<void>;

  addContextFile: (
    projectId: string,
    file: File,
  ) => Promise<ProjectContext | null>;
  addContextSheet: (
    projectId: string,
    url: string,
  ) => Promise<ProjectContext | null>;
  setContextEnabled: (id: string, enabled: boolean) => Promise<void>;
  deleteContext: (id: string) => Promise<void>;

  /** `true` — правка доехала. Отказ уже показан плашкой, но вызывающему нужен и ответ. */
  saveOwnerNote: (text: string) => Promise<boolean>;
  addOwnerFile: (file: File) => Promise<OwnerContext | null>;
  setOwnerFileEnabled: (id: string, enabled: boolean) => Promise<void>;
  deleteOwnerFile: (id: string) => Promise<void>;

  createRecurrence: (input: api.RecurrenceInput) => Promise<Recurrence | null>;
  updateRecurrence: (
    id: string,
    patch: Partial<Omit<api.RecurrenceInput, "projectId">> & {
      enabled?: boolean;
    },
  ) => Promise<void>;
  deleteRecurrence: (id: string) => Promise<void>;

  createLog: (taskId: string, text: string) => Promise<void>;
  updateLog: (id: string, text: string) => Promise<void>;
  deleteLog: (id: string) => Promise<void>;
}

const StoreContext = createContext<Store | null>(null);

export function StoreProvider({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const [ready, setReady] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [offline, setOffline] = useState(false);
  const [hadSession] = useState(rememberedAuthorized);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setSnapshot(await api.snapshot());
  }, []);

  // Восстановление сессии при загрузке вкладки. Флаг живости не нужен: в React 19
  // `setState` после размонтирования безвреден и не предупреждает.
  const restore = useCallback(async () => {
    try {
      const info = await api.session();
      setAuthorized(info.authorized);
      rememberAuthorized(info.authorized);
      setOffline(false);
      if (info.authorized) {
        // Провал снапшота не должен читаться как «не залогинен»: сессия жива, просто
        // данные не пришли — экран покажет причину и кнопку повтора.
        try {
          await reload();
        } catch (e) {
          if (e instanceof ApiError) {
            setFailure(`не удалось загрузить данные: ${reason(e)}`);
          } else {
            setOffline(true);
          }
        }
      }
    } catch {
      // Сервер не ответил вовсе — пароль не спрашиваем: вход помнится с прошлого раза.
      setOffline(true);
      setAuthorized(rememberedAuthorized());
    } finally {
      setReady(true);
    }
  }, [reload]);

  useEffect(() => {
    void restore();
  }, [restore]);

  // Без сети проверка повторяется сама: событие `online` на телефоне приходит не всегда.
  useEffect(() => {
    if (!offline) {
      return;
    }
    function retry(): void {
      void restore();
    }
    window.addEventListener("online", retry);
    const timer = window.setInterval(retry, 15_000);
    return () => {
      window.removeEventListener("online", retry);
      window.clearInterval(timer);
    };
  }, [offline, restore]);

  // Общая обвязка мутаций: неудача не роняет экран и не оставляет оптимистичную правку
  // жить своей жизнью. `null` в ответе — признак того, что действие не состоялось.
  const run = useCallback(async function attempt<T>(
    what: string,
    action: () => Promise<T>,
  ): Promise<T | null> {
    try {
      return await action();
    } catch (e) {
      setFailure(`${what}: ${reason(e)}`);
      // Ресинк ради согласованности: если и он не прошёл — оставляем прежний снапшот,
      // устаревшие данные полезнее пустого экрана.
      const fresh = await api.snapshot().catch(() => null);
      if (fresh !== null) {
        setSnapshot(fresh);
      }
      return null;
    }
  }, []);

  const login = useCallback<Store["login"]>(async (password) => {
    try {
      const next = await loginTransition(password, api);
      // Снапшот ставится раньше авторизации: иначе между двумя `setState` успевает
      // отрисоваться ложная ошибка «Данные не загрузились» после успешного входа.
      setSnapshot(next.snapshot);
      setFailure(next.failure);
      setAuthorized(next.authorized);
      rememberAuthorized(next.authorized);
      if (next.authorized) {
        setOffline(false);
        // Вход мог истечь только для раздела «Слушать»: задачи 401 не видели, и флаг входа здесь
        // не переключится. Синхронизацию раздела будим прямо по успешному паролю.
        listenAuthorized();
      }
      return next.authorized;
    } catch {
      return false;
    }
  }, []);

  const logout = useCallback<Store["logout"]>(async () => {
    await api.logout().catch(() => undefined);
    rememberAuthorized(false);
    setAuthorized(false);
    setSnapshot(null);
  }, []);

  const createProject = useCallback<Store["createProject"]>(
    (input) =>
      run("не удалось создать проект", async () => {
        const created = await api.createProject(input);
        setSnapshot((s) =>
          s === null ? s : { ...s, projects: [...s.projects, created] },
        );
        return created;
      }),
    [run],
  );

  const updateProject = useCallback<Store["updateProject"]>(
    async (id, patch) => {
      await run("не удалось изменить проект", async () => {
        const saved = await api.updateProject(id, patch);
        setSnapshot((s) =>
          s === null ? s : { ...s, projects: replace(s.projects, saved) },
        );
      });
    },
    [run],
  );

  const deleteProject = useCallback<Store["deleteProject"]>(
    async (id) => {
      await run("не удалось удалить проект", async () => {
        await api.deleteProject(id);
        // Проект уносит с собой спринты, задачи и их логи — состав каскада знает сервер,
        // поэтому здесь честнее перечитать снапшот, чем повторять правило на клиенте.
        await reload();
      });
    },
    [run, reload],
  );

  const createGoal = useCallback<Store["createGoal"]>(
    (input) =>
      run("не удалось создать цель", async () => {
        const created = await api.createGoal(input);
        setSnapshot((s) =>
          s === null ? s : { ...s, goals: [...s.goals, created] },
        );
        return created;
      }),
    [run],
  );

  const updateGoal = useCallback<Store["updateGoal"]>(
    async (id, patch) => {
      await run("не удалось сохранить цель", async () => {
        setSnapshot((s) =>
          s === null
            ? s
            : {
                ...s,
                goals: s.goals.map((goal) =>
                  goal.id === id ? patchedGoal(goal, patch) : goal,
                ),
              },
        );
        const saved = await api.updateGoal(id, patch);
        setSnapshot((s) =>
          s === null ? s : { ...s, goals: replace(s.goals, saved) },
        );
      });
    },
    [run],
  );

  const deleteGoal = useCallback<Store["deleteGoal"]>(
    async (id) => {
      await run("не удалось удалить цель", async () => {
        await api.deleteGoal(id);
        setSnapshot((s) =>
          s === null
            ? s
            : { ...s, goals: s.goals.filter((goal) => goal.id !== id) },
        );
      });
    },
    [run],
  );

  const createSprint = useCallback<Store["createSprint"]>(
    (input) =>
      run("не удалось создать спринт", async () => {
        const created = await api.createSprint(input);
        setSnapshot((s) =>
          s === null ? s : { ...s, sprints: [...s.sprints, created] },
        );
        return created;
      }),
    [run],
  );

  const updateSprint = useCallback<Store["updateSprint"]>(
    async (id, patch) => {
      await run("не удалось изменить спринт", async () => {
        const saved = await api.updateSprint(id, patch);
        setSnapshot((s) =>
          s === null ? s : { ...s, sprints: replace(s.sprints, saved) },
        );
      });
    },
    [run],
  );

  const deleteSprint = useCallback<Store["deleteSprint"]>(
    async (id) => {
      await run("не удалось удалить спринт", async () => {
        await api.deleteSprint(id);
        await reload();
      });
    },
    [run, reload],
  );

  const createTask = useCallback<Store["createTask"]>(
    (input) =>
      run("не удалось создать задачу", async () => {
        const created = await api.createTask(input);
        setSnapshot((s) =>
          s === null ? s : { ...s, tasks: [...s.tasks, created] },
        );
        return created;
      }),
    [run],
  );

  const updateTask = useCallback<Store["updateTask"]>(
    async (id, patch) => {
      await run("не удалось сохранить задачу", async () => {
        setSnapshot((s) =>
          s === null
            ? s
            : {
                ...s,
                tasks: s.tasks.map((t) =>
                  t.id === id ? patched(t, patch) : t,
                ),
              },
        );
        const saved = await api.updateTask(id, patch);
        setSnapshot((s) =>
          s === null ? s : { ...s, tasks: replace(s.tasks, saved) },
        );
        if (saved.routineId) {
          await reload();
        }
      });
    },
    [run, reload],
  );

  const setRoutineCheck = useCallback<Store["setRoutineCheck"]>(
    async (routineId, day, done) => {
      await run("не удалось сохранить отметку рутины", async () => {
        setSnapshot((s) =>
          s === null ? s : checkedRoutine(s, routineId, day, done),
        );
        await api.setRoutineCheck(routineId, day, done);
        await reload();
      });
    },
    [run, reload],
  );

  const deleteTask = useCallback<Store["deleteTask"]>(
    async (id) => {
      await run("не удалось удалить задачу", async () => {
        await api.deleteTask(id);
        setSnapshot((s) =>
          s === null
            ? s
            : {
                ...s,
                tasks: s.tasks.filter((t) => t.id !== id),
                logs: s.logs.filter((l) => l.taskId !== id),
              },
        );
      });
    },
    [run],
  );

  const addContextFile = useCallback<Store["addContextFile"]>(
    (projectId, file) =>
      run("не удалось приложить файл", async () => {
        const created = await api.addContextFile(projectId, file);
        setSnapshot((s) =>
          s === null ? s : { ...s, contexts: [...s.contexts, created] },
        );
        return created;
      }),
    [run],
  );

  const addContextSheet = useCallback<Store["addContextSheet"]>(
    (projectId, url) =>
      run("не удалось подключить таблицу", async () => {
        const created = await api.addContextSheet(projectId, url);
        setSnapshot((s) =>
          s === null ? s : { ...s, contexts: [...s.contexts, created] },
        );
        return created;
      }),
    [run],
  );

  const setContextEnabled = useCallback<Store["setContextEnabled"]>(
    async (id, enabled) => {
      await run("не удалось изменить материал", async () => {
        const saved = await api.setContextEnabled(id, enabled);
        setSnapshot((s) =>
          s === null ? s : { ...s, contexts: replace(s.contexts, saved) },
        );
      });
    },
    [run],
  );

  const deleteContext = useCallback<Store["deleteContext"]>(
    async (id) => {
      await run("не удалось убрать материал", async () => {
        await api.deleteContext(id);
        setSnapshot((s) =>
          s === null
            ? s
            : { ...s, contexts: s.contexts.filter((c) => c.id !== id) },
        );
      });
    },
    [run],
  );

  const saveOwnerNote = useCallback<Store["saveOwnerNote"]>(
    async (text) => {
      const done = await run(
        "не удалось сохранить контекст про себя",
        async () => {
          const saved = await api.saveOwnerNote(text);
          setSnapshot((s) =>
            s === null ? s : { ...s, ownerNote: saved.text },
          );
          return true;
        },
      );
      return done === true;
    },
    [run],
  );

  const addOwnerFile = useCallback<Store["addOwnerFile"]>(
    (file) =>
      run("не удалось приложить файл", async () => {
        const created = await api.addOwnerFile(file);
        setSnapshot((s) =>
          s === null ? s : { ...s, ownerFiles: [...s.ownerFiles, created] },
        );
        return created;
      }),
    [run],
  );

  const setOwnerFileEnabled = useCallback<Store["setOwnerFileEnabled"]>(
    async (id, enabled) => {
      await run("не удалось изменить материал", async () => {
        const saved = await api.setOwnerFileEnabled(id, enabled);
        setSnapshot((s) =>
          s === null ? s : { ...s, ownerFiles: replace(s.ownerFiles, saved) },
        );
      });
    },
    [run],
  );

  const deleteOwnerFile = useCallback<Store["deleteOwnerFile"]>(
    async (id) => {
      await run("не удалось убрать материал", async () => {
        await api.deleteOwnerFile(id);
        setSnapshot((s) =>
          s === null
            ? s
            : { ...s, ownerFiles: s.ownerFiles.filter((f) => f.id !== id) },
        );
      });
    },
    [run],
  );

  const createRecurrence = useCallback<Store["createRecurrence"]>(
    (input) =>
      run("не удалось создать правило", async () => {
        const created = await api.createRecurrence(input);
        // Правило материализуется задачами на сервере — состав задач знает он, поэтому
        // здесь честнее перечитать снапшот, чем повторять правило вхождений на клиенте.
        await reload();
        return created;
      }),
    [run, reload],
  );

  const updateRecurrence = useCallback<Store["updateRecurrence"]>(
    async (id, patch) => {
      await run("не удалось изменить правило", async () => {
        await api.updateRecurrence(id, patch);
        await reload();
      });
    },
    [run, reload],
  );

  const deleteRecurrence = useCallback<Store["deleteRecurrence"]>(
    async (id) => {
      await run("не удалось удалить правило", async () => {
        await api.deleteRecurrence(id);
        await reload();
      });
    },
    [run, reload],
  );

  const createLog = useCallback<Store["createLog"]>(
    async (taskId, text) => {
      await run("не удалось дописать в лог", async () => {
        const created = await api.addTaskLog(taskId, text);
        setSnapshot((s) =>
          s === null ? s : { ...s, logs: [...s.logs, created] },
        );
      });
    },
    [run],
  );

  const updateLog = useCallback<Store["updateLog"]>(
    async (id, text) => {
      await run("не удалось изменить запись лога", async () => {
        const saved = await api.updateTaskLog(id, text);
        setSnapshot((s) =>
          s === null ? s : { ...s, logs: replace(s.logs, saved) },
        );
      });
    },
    [run],
  );

  const deleteLog = useCallback<Store["deleteLog"]>(
    async (id) => {
      await run("не удалось удалить запись лога", async () => {
        await api.deleteTaskLog(id);
        setSnapshot((s) =>
          s === null ? s : { ...s, logs: s.logs.filter((l) => l.id !== id) },
        );
      });
    },
    [run],
  );

  const dismissFailure = useCallback(() => {
    setFailure(null);
  }, []);

  const value = useMemo<Store>(
    () => ({
      ready,
      authorized,
      offline,
      hadSession,
      snapshot,
      failure,
      login,
      logout,
      reload,
      dismissFailure,
      createProject,
      updateProject,
      deleteProject,
      createGoal,
      updateGoal,
      deleteGoal,
      createSprint,
      updateSprint,
      deleteSprint,
      createTask,
      updateTask,
      deleteTask,
      setRoutineCheck,
      addContextFile,
      addContextSheet,
      setContextEnabled,
      deleteContext,
      saveOwnerNote,
      addOwnerFile,
      setOwnerFileEnabled,
      deleteOwnerFile,
      createRecurrence,
      updateRecurrence,
      deleteRecurrence,
      createLog,
      updateLog,
      deleteLog,
    }),
    [
      ready,
      authorized,
      offline,
      hadSession,
      snapshot,
      failure,
      login,
      logout,
      reload,
      dismissFailure,
      createProject,
      updateProject,
      deleteProject,
      createGoal,
      updateGoal,
      deleteGoal,
      createSprint,
      updateSprint,
      deleteSprint,
      createTask,
      updateTask,
      deleteTask,
      setRoutineCheck,
      addContextFile,
      addContextSheet,
      setContextEnabled,
      deleteContext,
      saveOwnerNote,
      addOwnerFile,
      setOwnerFileEnabled,
      deleteOwnerFile,
      createRecurrence,
      updateRecurrence,
      deleteRecurrence,
      createLog,
      updateLog,
      deleteLog,
    ],
  );

  return <StoreContext value={value}>{children}</StoreContext>;
}

export function useStore(): Store {
  const store = use(StoreContext);
  if (store === null) {
    throw new Error("useStore вне StoreProvider");
  }
  return store;
}

/**
 * Снапшот, когда он уже точно загружен. Экраны под навигацией рендерятся только после
 * авторизации и загрузки, поэтому им незачем разбирать `null` в каждой строке.
 */
export function useSnapshot(): Snapshot {
  const { snapshot } = useStore();
  if (snapshot === null) {
    throw new Error("снапшот ещё не загружен");
  }
  return snapshot;
}

// ─── Слияние ───────────────────────────────────────────────────────────────────

function replace<T extends { id: string }>(list: readonly T[], next: T): T[] {
  return list.map((x) => (x.id === next.id ? next : x));
}

function checkedRoutine(
  snapshot: Snapshot,
  routineId: string,
  day: Day,
  done: boolean,
): Snapshot {
  const checks = snapshot.routineChecks ?? [];
  const check = { id: `${routineId}:${day}`, routineId, day, done };
  return {
    ...snapshot,
    routineChecks: [
      ...checks.filter((c) => c.routineId !== routineId || c.day !== day),
      check,
    ],
  };
}

function patchedGoal(goal: Goal, patch: Partial<GoalInput>): Goal {
  return {
    ...goal,
    ...(patch.projectId === undefined ? {} : { projectId: patch.projectId }),
    ...(patch.period === undefined ? {} : { period: patch.period }),
    ...(patch.startsOn === undefined ? {} : { startsOn: patch.startsOn }),
    ...(patch.description === undefined
      ? {}
      : { description: patch.description }),
    ...(patch.completionCriterion === undefined
      ? {}
      : { completionCriterion: patch.completionCriterion }),
    ...(patch.status === undefined
      ? {}
      : {
          status: patch.status,
          doneAt: patch.status === "done" ? new Date().toISOString() : null,
        }),
  };
}

// Оптимистичное применение патча к задаче. Разложено по полям, а не одним spread'ом:
// в патче поля опциональны (`undefined` = «не трогать»), а в задаче обязательны и
// нулевое значение выражается через `null`.
function patched(task: Task, patch: Partial<TaskInput>): Task {
  const day =
    (patch.plannedFor === undefined ? task.plannedFor : patch.plannedFor) ??
    (patch.eventOn === undefined ? task.eventOn : patch.eventOn);
  const plannedWeek =
    day === null
      ? (patch.plannedWeek ?? task.plannedWeek ?? null)
      : weekStart(day);
  return {
    ...task,
    ...(patch.projectId === undefined ? {} : { projectId: patch.projectId }),
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.sprintId === undefined ? {} : { sprintId: patch.sprintId }),
    plannedWeek:
      patch.plannedWeek === null && day === null ? null : plannedWeek,
    ...(patch.status === undefined
      ? {}
      : {
          status: patch.status,
          // Отметку закрытия проставляет сервер; локально держим её согласованной со
          // статусом, иначе «сделана» на миг покажется без времени закрытия.
          doneAt: patch.status === "done" ? new Date().toISOString() : null,
        }),
    ...(patch.plannedFor === undefined ? {} : { plannedFor: patch.plannedFor }),
    ...(patch.remindOn === undefined ? {} : { remindOn: patch.remindOn }),
    ...(patch.remindTime === undefined ? {} : { remindTime: patch.remindTime }),
    ...(patch.eventOn === undefined ? {} : { eventOn: patch.eventOn }),
    ...(patch.eventTime === undefined ? {} : { eventTime: patch.eventTime }),
  };
}

const AUTHORIZED_KEY = "tracker.authorized";

function rememberAuthorized(value: boolean): void {
  try {
    window.localStorage.setItem(AUTHORIZED_KEY, value ? "1" : "0");
  } catch {
    // Хранилище недоступно (приватный режим) — без сети просто придётся войти заново.
  }
}

function rememberedAuthorized(): boolean {
  try {
    return window.localStorage.getItem(AUTHORIZED_KEY) === "1";
  } catch {
    return false;
  }
}

function reason(e: unknown): string {
  if (e instanceof ApiError) {
    return e.message;
  }
  return "нет связи с сервером";
}

interface LoginClient {
  login: typeof api.login;
  snapshot: typeof api.snapshot;
}

/** Собирает следующее состояние входа целиком, чтобы React применил его одним переходом. */
async function loginTransition(
  password: string,
  client: LoginClient,
): Promise<{
  authorized: boolean;
  snapshot: Snapshot | null;
  failure: string | null;
}> {
  const info = await client.login(password);
  if (!info.authorized) {
    return { authorized: false, snapshot: null, failure: null };
  }
  try {
    const snapshot = await client.snapshot();
    return { authorized: true, snapshot, failure: null };
  } catch (e) {
    return {
      authorized: true,
      snapshot: null,
      failure: `не удалось загрузить данные: ${reason(e)}`,
    };
  }
}

export const onlyForTesting = { checkedRoutine, loginTransition };
