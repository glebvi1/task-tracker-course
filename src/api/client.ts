import type {
  Capture,
  Day,
  Goal,
  GoalLinkDecision,
  GoalLinkState,
  GoalPeriod,
  GoalReportArchive,
  JournalEntry,
  MentorRole,
  OwnerContext,
  Project,
  ProjectContext,
  RecurFreq,
  RecurLanding,
  Recurrence,
  Report,
  ReportKind,
  Routine,
  RoutineCheck,
  SessionInfo,
  Snapshot,
  Sprint,
  Task,
  TaskLog,
  TaskStatus,
} from "#src/domain/model.ts";

// HTTP-клиент фронтенда: единственное место, где живут адреса API. Экраны зовут именованные
// функции и не знают ни про пути, ни про формат конверта. Ответ сервера — всегда
// `{ ok: true, ... }` либо `{ ok: false, detail }`; второй случай превращается в исключение
// у границы (сеть — не бизнес-логика, и обрабатывать её экранам построчно незачем).

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = "ApiError";
  }
}

// ─── Сессия ────────────────────────────────────────────────────────────────────

export function session(): Promise<SessionInfo> {
  return get<SessionInfo>("/api/auth/session");
}

export function login(password: string): Promise<SessionInfo> {
  return send<SessionInfo>("POST", "/api/auth/login", { password });
}

export function logout(): Promise<void> {
  return command("POST", "/api/auth/logout");
}

// ─── Состояние ─────────────────────────────────────────────────────────────────

export function snapshot(): Promise<Snapshot> {
  return get<Snapshot>("/api/snapshot");
}

export function createRoutine(input: {
  projectId: string;
  name: string;
}): Promise<Routine> {
  return send<Routine>("POST", "/api/routines", input);
}

export function updateRoutine(
  id: string,
  patch: { name?: string; archived?: boolean },
): Promise<Routine> {
  return send<Routine>("PATCH", `/api/routines/${id}`, patch);
}

export function setRoutineCheck(
  routineId: string,
  day: Day,
  done: boolean,
): Promise<RoutineCheck> {
  return send<RoutineCheck>("PUT", `/api/routine-checks/${routineId}:${day}`, {
    routineId,
    day,
    done,
  });
}

export interface WeekPlan {
  week: Day;
  confirmedAt: string | null;
  initial: readonly Task[] | null;
  current: readonly Task[];
}

export function weekPlan(week: Day): Promise<WeekPlan> {
  return get<WeekPlan>(`/api/plans/week/${week}`);
}

export function confirmWeekPlan(
  week: Day,
  taskIds: readonly string[],
): Promise<WeekPlan> {
  return send<WeekPlan>("POST", "/api/plans/week/confirm", { week, taskIds });
}

// ─── Проекты ───────────────────────────────────────────────────────────────────

export function createProject(input: {
  name: string;
  note?: string;
}): Promise<Project> {
  return send<Project>("POST", "/api/projects", input);
}

export function updateProject(
  id: string,
  patch: { name?: string; note?: string; archived?: boolean },
): Promise<Project> {
  return send<Project>("PATCH", `/api/projects/${id}`, patch);
}

export function deleteProject(id: string): Promise<void> {
  return command("DELETE", `/api/projects/${id}`);
}

// ─── Цели ─────────────────────────────────────────────────────────────────────

export interface GoalInput {
  projectId: string;
  period: GoalPeriod;
  startsOn: Day;
  description: string;
  completionCriterion: string;
  status?: Goal["status"];
}

export function createGoal(input: GoalInput): Promise<Goal> {
  return send<Goal>("POST", "/api/goals", input);
}

export function updateGoal(
  id: string,
  patch: Partial<GoalInput>,
): Promise<Goal> {
  return send<Goal>("PATCH", `/api/goals/${id}`, patch);
}

export function deleteGoal(id: string): Promise<void> {
  return command("DELETE", `/api/goals/${id}`);
}

// ─── Контекст проекта ──────────────────────────────────────────────────────────

/** Файл уходит multipart'ом: тело может быть в сотни килобайт, JSON тут не к месту. */
export function addContextFile(
  projectId: string,
  file: File,
): Promise<ProjectContext> {
  return upload<ProjectContext>(
    `/api/projects/${projectId}/context/file`,
    file,
  );
}

export function addContextSheet(
  projectId: string,
  url: string,
): Promise<ProjectContext> {
  return send<ProjectContext>(
    "POST",
    `/api/projects/${projectId}/context/sheet`,
    { url },
  );
}

/** Тело материала — отдельным запросом: в снапшоте его нет намеренно. */
export function contextBody(id: string): Promise<{
  name: string;
  text: string;
}> {
  return get<{ name: string; text: string }>(`/api/context/${id}`);
}

export function setContextEnabled(
  id: string,
  enabled: boolean,
): Promise<ProjectContext> {
  return send<ProjectContext>("PATCH", `/api/context/${id}`, { enabled });
}

export function deleteContext(id: string): Promise<void> {
  return command("DELETE", `/api/context/${id}`);
}

// ─── Контекст про владельца ────────────────────────────────────────────────────
//
// То же, что контекст проекта, но без проекта: подмешивается в каждый промпт. Заметка едет
// в снапшоте целиком, поэтому отдельного чтения у неё нет — только запись.

export function saveOwnerNote(text: string): Promise<{ text: string }> {
  return send<{ text: string }>("PUT", "/api/owner/note", { text });
}

export async function addOwnerFile(file: File): Promise<OwnerContext> {
  return upload<OwnerContext>("/api/owner/context/file", file);
}

export function ownerFileBody(id: string): Promise<{
  name: string;
  text: string;
}> {
  return get<{ name: string; text: string }>(`/api/owner/context/${id}`);
}

export function setOwnerFileEnabled(
  id: string,
  enabled: boolean,
): Promise<OwnerContext> {
  return send<OwnerContext>("PATCH", `/api/owner/context/${id}`, { enabled });
}

export function deleteOwnerFile(id: string): Promise<void> {
  return command("DELETE", `/api/owner/context/${id}`);
}

// ─── Справочник промптов ───────────────────────────────────────────────────────

export interface ContextRow {
  block: string;
  from: string;
}

export interface PromptBlock {
  title: string;
  text: string;
  /** Есть — блок правится владельцем; нет — он собран кодом из состояния трекера. */
  key?: string;
  about?: string;
  edited?: boolean;
}

export interface PromptScenario {
  id: string;
  name: string;
  when: string;
  entry: string;
  transport: string;
  settings: string[];
  context: ContextRow[];
  blocks: PromptBlock[];
  note: string;
}

export interface PromptCatalog {
  common: ContextRow[];
  scenarios: PromptScenario[];
}

export function prompts(): Promise<PromptCatalog> {
  return get<PromptCatalog>("/api/prompts");
}

/**
 * Правка промпта. Возвращает весь справочник целиком: правка одного блока меняет и собранный
 * из него пример запроса, и метки «правлено» — перечитывать по кусочкам было бы дороже.
 */
export function savePrompt(key: string, text: string): Promise<PromptCatalog> {
  return send<PromptCatalog>("PUT", `/api/prompts/${key}`, { text });
}

/** Вернуть исходный текст — это удаление правки, а не запись умолчания поверх. */
export function resetPrompt(key: string): Promise<PromptCatalog> {
  return send<PromptCatalog>("DELETE", `/api/prompts/${key}`);
}

// ─── Регулярные задачи ─────────────────────────────────────────────────────────

export interface RecurrenceInput {
  projectId: string;
  title: string;
  freq: RecurFreq;
  startsOn: Day;
  endsOn?: Day | null;
  landsAs?: RecurLanding;
  atTime?: string | null;
}

export function createRecurrence(input: RecurrenceInput): Promise<Recurrence> {
  return send<Recurrence>("POST", "/api/recurrences", input);
}

export function updateRecurrence(
  id: string,
  patch: Partial<Omit<RecurrenceInput, "projectId">> & { enabled?: boolean },
): Promise<Recurrence> {
  return send<Recurrence>("PATCH", `/api/recurrences/${id}`, patch);
}

export function deleteRecurrence(id: string): Promise<void> {
  return command("DELETE", `/api/recurrences/${id}`);
}

// ─── Спринты ───────────────────────────────────────────────────────────────────

export function createSprint(input: {
  projectId: string;
  startsOn: Day;
  endsOn: Day;
  title?: string;
}): Promise<Sprint> {
  return send<Sprint>("POST", "/api/sprints", input);
}

export function updateSprint(
  id: string,
  patch: { title?: string; startsOn?: Day; endsOn?: Day },
): Promise<Sprint> {
  return send<Sprint>("PATCH", `/api/sprints/${id}`, patch);
}

export function deleteSprint(id: string): Promise<void> {
  return command("DELETE", `/api/sprints/${id}`);
}

// ─── Задачи ────────────────────────────────────────────────────────────────────

export interface TaskInput {
  projectId: string;
  title: string;
  sprintId?: string | null;
  plannedWeek?: Day | null;
  status?: TaskStatus;
  plannedFor?: Day | null;
  remindOn?: Day | null;
  remindTime?: string | null;
  eventOn?: Day | null;
  eventTime?: string | null;
}

export function createTask(input: TaskInput): Promise<Task> {
  return send<Task>("POST", "/api/tasks", input);
}

/** `null` в поле очищает его, отсутствие поля — оставляет как есть. */
export function updateTask(
  id: string,
  patch: Partial<TaskInput>,
): Promise<Task> {
  return send<Task>("PATCH", `/api/tasks/${id}`, patch);
}

export function deleteTask(id: string): Promise<void> {
  return command("DELETE", `/api/tasks/${id}`);
}

export function addTaskLog(taskId: string, text: string): Promise<TaskLog> {
  return send<TaskLog>("POST", `/api/tasks/${taskId}/logs`, { text });
}

/** Лог правится руками, а не только пополняется агентом: это поле для своих комментариев. */
export function updateTaskLog(id: string, text: string): Promise<TaskLog> {
  return send<TaskLog>("PATCH", `/api/logs/${id}`, { text });
}

export function deleteTaskLog(id: string): Promise<void> {
  return command("DELETE", `/api/logs/${id}`);
}

// ─── Ментор ────────────────────────────────────────────────────────────────────

export function roles(): Promise<MentorRole[]> {
  return get<MentorRole[]>("/api/roles");
}

export function saveRole(
  slot: number,
  patch: { name: string; persona: string; enabled: boolean },
): Promise<MentorRole> {
  return send<MentorRole>("PUT", `/api/roles/${String(slot)}`, patch);
}

/** Основная роль — свойство набора, а не роли: назначение одной снимает флаг с прежней. */
export function makeRolePrimary(slot: number): Promise<MentorRole> {
  return send<MentorRole>("PUT", `/api/roles/${String(slot)}/primary`);
}

export function reports(limit = 40): Promise<Report[]> {
  return get<Report[]>(`/api/reports?limit=${String(limit)}`);
}

/** Отчёты за отрезок дней — этим живёт календарь: «последние N» ему не подходят. */
export function reportsBetween(from: Day, to: Day): Promise<Report[]> {
  return get<Report[]>(`/api/reports?from=${from}&to=${to}`);
}

/** Собрать отчёт прямо сейчас — кнопка в вебе, чтобы не ждать расписания. */
export function buildReport(kind: ReportKind): Promise<Report> {
  return send<Report>("POST", "/api/reports", { kind });
}

// ─── Недельные отчёты по целям ────────────────────────────────────────────────

export function goalReports(
  horizon: GoalPeriod,
  week?: Day,
): Promise<GoalReportArchive> {
  const query = new URLSearchParams({ horizon });
  if (week !== undefined) {
    query.set("week", week);
  }
  return get<GoalReportArchive>(`/api/goal-reports?${query.toString()}`);
}

/** Capability приходит из URL fragment и передаётся только в заголовке, не в access log. */
export async function publicGoalReports(
  accessKey: string,
  horizon: GoalPeriod,
  week?: Day,
): Promise<GoalReportArchive> {
  const query = new URLSearchParams({ horizon });
  if (week !== undefined) {
    query.set("week", week);
  }
  const res = await fetch(`/api/public/goal-reports?${query.toString()}`, {
    headers: { authorization: `Bearer ${accessKey}` },
    cache: "no-store",
  });
  const payload = (await res.json().catch(() => null)) as
    | { ok: true; result: GoalReportArchive }
    | { ok: false; detail: string }
    | null;
  if (!res.ok || payload === null || !payload.ok) {
    throw new ApiError(
      res.status,
      payload?.ok === false ? payload.detail : "отчёт не загрузился",
    );
  }
  return payload.result;
}

export function decideGoalLink(
  id: string,
  decision: Exclude<GoalLinkDecision, "suggested">,
): Promise<GoalLinkState> {
  return send<GoalLinkState>("PATCH", `/api/goal-links/${id}`, { decision });
}

export async function decidePublicGoalLink(
  accessKey: string,
  id: string,
  decision: Exclude<GoalLinkDecision, "suggested">,
): Promise<GoalLinkState> {
  const res = await fetch(`/api/public/goal-links/${id}`, {
    method: "PATCH",
    headers: {
      authorization: `Bearer ${accessKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ decision }),
  });
  const payload = (await res.json().catch(() => null)) as
    | { ok: true; result: GoalLinkState }
    | { ok: false; detail: string }
    | null;
  if (!res.ok || payload === null || !payload.ok) {
    throw new ApiError(
      res.status,
      payload !== null && !payload.ok ? payload.detail : "ошибка API",
    );
  }
  return payload.result;
}

// ─── Дневник ───────────────────────────────────────────────────────────────────

export function journalEntry(id: string): Promise<JournalEntry> {
  return get<JournalEntry>(`/api/journal/${encodeURIComponent(id)}`);
}

export function journal(from: Day, to: Day): Promise<JournalEntry[]> {
  return get<JournalEntry[]>(`/api/journal?from=${from}&to=${to}`);
}

export function addJournal(
  text: string,
  day?: Day,
  requestId?: string,
): Promise<JournalEntry> {
  return send<JournalEntry>("POST", "/api/journal", { text, day, requestId });
}

export function updateJournal(
  id: string,
  text: string,
  day: Day,
): Promise<JournalEntry> {
  return send<JournalEntry>("PATCH", `/api/journal/${id}`, { text, day });
}

export function deleteJournal(id: string): Promise<void> {
  return command("DELETE", `/api/journal/${id}`);
}

// ─── Голос и разбор ────────────────────────────────────────────────────────────

export function voiceEnabled(): Promise<{ enabled: boolean }> {
  return get<{ enabled: boolean }>("/api/voice/config");
}

/** Аудио с микрофона → текст. Отдельно от разбора: расшифровку можно поправить руками. */
export async function transcribe(audio: Blob): Promise<string> {
  const form = new FormData();
  form.append("audio", audio, "voice.webm");
  const res = await fetch("/api/voice/transcribe", {
    method: "POST",
    body: form,
  });
  const payload = (await res.json().catch(() => null)) as
    | { ok: true; text: string }
    | { ok: false; detail: string }
    | null;
  if (!res.ok || !payload || !payload.ok) {
    throw new ApiError(
      res.status,
      payload?.ok === false ? payload.detail : "не удалось распознать речь",
    );
  }
  return payload.text;
}

/** Текст (надиктованный или напечатанный) → карточка «вот что я понял». */
export function draftCapture(text: string): Promise<Capture> {
  return send<Capture>("POST", "/api/capture", { text });
}

export function applyCapture(id: string): Promise<{ applied: string[] }> {
  return send<{ applied: string[] }>("POST", `/api/capture/${id}/apply`);
}

export function cancelCapture(id: string): Promise<void> {
  return command("POST", `/api/capture/${id}/cancel`);
}

// ─── Транспорт ─────────────────────────────────────────────────────────────────

function get<T>(path: string): Promise<T> {
  return send<T>("GET", path);
}

/**
 * Отправка файла. Мимо `request` намеренно: `FormData` нельзя обернуть в JSON, а заголовок
 * `content-type` с границей мультипарта проставляет сам браузер — задать его руками значит
 * сломать разбор на сервере.
 */
async function upload<T>(path: string, file: File): Promise<T> {
  const form = new FormData();
  form.append("file", file, file.name);
  const res = await fetch(path, { method: "POST", body: form });
  const payload = (await res.json().catch(() => null)) as
    | { ok: true; result: T }
    | { ok: false; detail: string }
    | null;
  if (!res.ok || !payload || !payload.ok) {
    throw new ApiError(
      res.status,
      payload?.ok === false ? payload.detail : "не удалось приложить файл",
    );
  }
  return payload.result;
}

/** Запрос, у которого полезного груза нет: удаление, отмена, выход. */
async function command(
  method: string,
  path: string,
  body?: unknown,
): Promise<void> {
  await request(method, path, body);
}

/** Запрос, из ответа которого нужен `result`. */
async function send<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const payload = await request(method, path, body);
  // Конверт `{ ok, result }` разворачиваем: экранам нужен полезный груз, а не обёртка.
  return payload.result as T;
}

async function request(
  method: string,
  path: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const res = await fetch(path, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });

  const payload = (await res.json().catch(() => null)) as
    | (Record<string, unknown> & { ok?: boolean; detail?: string })
    | null;

  if (!res.ok || payload === null || payload.ok !== true) {
    throw new ApiError(
      res.status,
      typeof payload?.detail === "string" ? payload.detail : "ошибка запроса",
    );
  }
  return payload;
}
