import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(import("#src/server/routine.ts"), () => ({
  routines: vi.fn<() => Promise<never[]>>(() => Promise.resolve([])),
  routineChecks: vi.fn<() => Promise<never[]>>(() => Promise.resolve([])),
}));

// Роут-тесты: настоящий Fastify и настоящие подписанные cookie, но репозиторий и внешние
// модули (ментор, Deepgram) замоканы — ни Postgres, ни сети. Проверяем контракт: конверт
// ответа, гвард авторизации, различение «поля нет» и `null` в PATCH, метку закрытия и 404.

// `vi.hoisted` поднимает фабрику выше импортов — фейковый стор нужен уже в `vi.mock`.
const { db, fakeStore, mentor, schedule, voice, reset } = vi.hoisted(() => {
  interface Project {
    id: string;
    name: string;
    note: string;
    archived: boolean;
    createdAt: string;
  }
  interface Sprint {
    id: string;
    projectId: string;
    title: string;
    startsOn: string;
    endsOn: string;
    createdAt: string;
  }
  interface Goal {
    id: string;
    projectId: string;
    period: string;
    startsOn: string;
    description: string;
    completionCriterion: string;
    status: string;
    createdAt: string;
    doneAt: string | null;
  }
  interface Task {
    id: string;
    projectId: string;
    sprintId: string | null;
    title: string;
    status: string;
    plannedFor: string | null;
    remindOn: string | null;
    remindTime: string | null;
    eventOn: string | null;
    eventTime: string | null;
    calendarEventId: string | null;
    createdAt: string;
    doneAt: string | null;
    source: string;
  }
  interface TaskInput {
    projectId: string;
    title: string;
    source: string;
    sprintId?: string | null;
    status?: string;
    plannedFor?: string | null;
    remindOn?: string | null;
    remindTime?: string | null;
    eventOn?: string | null;
    eventTime?: string | null;
  }
  interface Log {
    id: string;
    taskId: string;
    at: string;
    text: string;
    source: string;
  }
  interface Journal {
    requestId?: string | undefined;
    id: string;
    day: string;
    at: string;
    text: string;
    source: string;
  }
  interface Role {
    id: string;
    slot: number;
    name: string;
    persona: string;
    enabled: boolean;
  }
  interface Capture {
    id: string;
    at: string;
    transcript: string;
    draft: { intents: unknown[]; note: string };
    status: string;
    chatMessageId: number | null;
  }

  interface Recur {
    id: string;
    projectId: string;
    title: string;
    freq: string;
    startsOn: string;
    endsOn: string | null;
    landsAs: string;
    atTime: string | null;
    origin: string | null;
    enabled: boolean;
    createdAt: string;
  }

  const state = {
    projects: [] as Project[],
    goals: [] as Goal[],
    sprints: [] as Sprint[],
    tasks: [] as Task[],
    logs: [] as Log[],
    journal: [] as Journal[],
    roles: [] as Role[],
    captures: [] as Capture[],
    recurrences: [] as Recur[],
    goalReports: [] as Record<string, unknown>[],
    goalBriefs: [] as Record<string, unknown>[],
    goalLinks: [] as Record<string, unknown>[],
    ownerNote: "",
    seq: 0,
  };

  function id(): string {
    state.seq += 1;
    return `id${String(state.seq)}`;
  }

  function reset(): void {
    state.projects = [];
    state.goals = [];
    state.sprints = [];
    state.tasks = [];
    state.logs = [];
    state.journal = [];
    state.roles = [];
    state.captures = [];
    state.recurrences = [];
    state.goalReports = [];
    state.goalBriefs = [];
    state.goalLinks = [];
    state.seq = 0;
  }

  // Методы намеренно не `async`: значение готово синхронно, а вызывающий код его `await`-ит —
  // этого достаточно, чтобы повторить Promise-контракт настоящего репозитория.
  const fakeStore = {
    projects() {
      return Promise.resolve(state.projects);
    },
    createProject(name: string, note = "") {
      const project: Project = {
        id: id(),
        name,
        note,
        archived: false,
        createdAt: "t0",
      };
      state.projects.push(project);
      return Promise.resolve(project);
    },
    updateProject(projectId: string, patch: Partial<Project>) {
      const project = state.projects.find((p) => p.id === projectId);
      if (!project) {
        return Promise.resolve(null);
      }
      Object.assign(project, patch);
      return Promise.resolve(project);
    },
    deleteProject(projectId: string) {
      state.projects = state.projects.filter((p) => p.id !== projectId);
      return Promise.resolve();
    },

    goals() {
      return Promise.resolve(state.goals);
    },
    goal(goalId: string) {
      return Promise.resolve(state.goals.find((g) => g.id === goalId) ?? null);
    },
    createGoal(
      input: Omit<Goal, "id" | "createdAt" | "doneAt" | "status"> & {
        status?: string;
      },
    ) {
      const status = input.status ?? "active";
      const goal: Goal = {
        ...input,
        id: id(),
        status,
        createdAt: "t0",
        doneAt: status === "done" ? "t0" : null,
      };
      state.goals.push(goal);
      return Promise.resolve(goal);
    },
    updateGoal(goalId: string, patch: Partial<Goal>) {
      const goal = state.goals.find((g) => g.id === goalId);
      if (!goal) {
        return Promise.resolve(null);
      }
      Object.assign(goal, patch);
      return Promise.resolve(goal);
    },
    deleteGoal(goalId: string) {
      state.goals = state.goals.filter((g) => g.id !== goalId);
      return Promise.resolve();
    },

    sprints() {
      return Promise.resolve(state.sprints);
    },
    createSprint(
      projectId: string,
      startsOn: string,
      endsOn: string,
      title = "",
    ) {
      const sprint: Sprint = {
        id: id(),
        projectId,
        title,
        startsOn,
        endsOn,
        createdAt: "t0",
      };
      state.sprints.push(sprint);
      return Promise.resolve(sprint);
    },
    updateSprint(sprintId: string, patch: Partial<Sprint>) {
      const sprint = state.sprints.find((s) => s.id === sprintId);
      if (!sprint) {
        return Promise.resolve(null);
      }
      Object.assign(sprint, patch);
      return Promise.resolve(sprint);
    },
    deleteSprint(sprintId: string) {
      state.sprints = state.sprints.filter((s) => s.id !== sprintId);
      return Promise.resolve();
    },

    tasks() {
      return Promise.resolve(state.tasks);
    },
    task(taskId: string) {
      return Promise.resolve(state.tasks.find((t) => t.id === taskId) ?? null);
    },
    createTask(input: TaskInput) {
      const task: Task = {
        id: id(),
        projectId: input.projectId,
        sprintId: input.sprintId ?? null,
        title: input.title,
        status: input.status ?? "backlog",
        plannedFor: input.plannedFor ?? null,
        remindOn: input.remindOn ?? null,
        remindTime: input.remindTime ?? null,
        eventOn: input.eventOn ?? null,
        eventTime: input.eventTime ?? null,
        calendarEventId: null,
        createdAt: "t0",
        doneAt: null,
        source: input.source,
      };
      state.tasks.push(task);
      return Promise.resolve(task);
    },
    // Ключевая деталь настоящего репозитория: присутствующие ключи пишутся (в том числе
    // `null`), отсутствующие не трогаются вовсе. `Object.assign` даёт ровно это.
    updateTask(taskId: string, patch: Partial<Task>) {
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task) {
        return Promise.resolve(null);
      }
      Object.assign(task, patch);
      return Promise.resolve(task);
    },
    deleteTask(taskId: string) {
      state.tasks = state.tasks.filter((t) => t.id !== taskId);
      return Promise.resolve();
    },

    logs() {
      return Promise.resolve(state.logs);
    },

    recurrences() {
      return Promise.resolve(state.recurrences);
    },
    projectContexts() {
      return Promise.resolve([]);
    },
    ownerNote() {
      return Promise.resolve(state.ownerNote);
    },
    saveOwnerNote(text: string) {
      state.ownerNote = text.trim();
      return Promise.resolve(state.ownerNote);
    },
    ownerFiles() {
      return Promise.resolve([]);
    },
    createRecurrence(
      input: Omit<Recur, "id" | "enabled" | "createdAt" | "origin">,
    ) {
      const rule: Recur = {
        ...input,
        id: id(),
        origin: null,
        enabled: true,
        createdAt: "t0",
      };
      state.recurrences.push(rule);
      return Promise.resolve(rule);
    },
    updateRecurrence(ruleId: string, patch: Partial<Recur>) {
      const rule = state.recurrences.find((r) => r.id === ruleId);
      if (!rule) {
        return Promise.resolve(null);
      }
      Object.assign(rule, patch);
      return Promise.resolve(rule);
    },
    deleteRecurrence(ruleId: string) {
      state.recurrences = state.recurrences.filter((r) => r.id !== ruleId);
      return Promise.resolve();
    },
    occurrenceDays() {
      return Promise.resolve(new Set<string>());
    },
    dropFutureOccurrences() {
      return Promise.resolve(0);
    },
    addLog(taskId: string, text: string, source: string) {
      const log: Log = { id: id(), taskId, at: "t0", text, source };
      state.logs.push(log);
      return Promise.resolve(log);
    },
    updateLog(logId: string, text: string) {
      const log = state.logs.find((l) => l.id === logId);
      if (!log) {
        return Promise.resolve(null);
      }
      log.text = text;
      return Promise.resolve(log);
    },
    deleteLog(logId: string) {
      state.logs = state.logs.filter((l) => l.id !== logId);
      return Promise.resolve();
    },

    addJournal(day: string, text: string, source: string, requestId?: string) {
      const previous =
        requestId === undefined
          ? undefined
          : state.journal.find((entry) => entry.requestId === requestId);
      if (previous !== undefined) {
        return Promise.resolve(previous);
      }
      const entry: Journal = {
        id: id(),
        day,
        at: "t0",
        text,
        source,
        requestId,
      };
      state.journal.push(entry);
      return Promise.resolve(entry);
    },
    updateJournal(entryId: string, day: string, text: string) {
      const entry = state.journal.find((item) => item.id === entryId);
      if (entry === undefined) {
        return Promise.resolve(null);
      }
      Object.assign(entry, { day, text });
      return Promise.resolve(entry);
    },
    deleteJournal(entryId: string) {
      const before = state.journal.length;
      state.journal = state.journal.filter((entry) => entry.id !== entryId);
      return Promise.resolve(before !== state.journal.length);
    },
    journalBetween(from: string, to: string) {
      return Promise.resolve(
        state.journal.filter((e) => e.day >= from && e.day <= to),
      );
    },

    roles() {
      return Promise.resolve(state.roles);
    },
    saveRole(slot: number, patch: Omit<Role, "id" | "slot">) {
      const existing = state.roles.find((r) => r.slot === slot);
      if (existing) {
        Object.assign(existing, patch);
        return Promise.resolve(existing);
      }
      const role: Role = { id: id(), slot, ...patch };
      state.roles.push(role);
      return Promise.resolve(role);
    },

    reports(limit: number) {
      return Promise.resolve(
        Array.from({ length: Math.min(limit, 3) }, (_x, i) => ({
          id: `r${String(i)}`,
        })),
      );
    },
    goalWeeklyReports(horizon: string) {
      return Promise.resolve(
        state.goalReports.filter((report) => report.horizon === horizon),
      );
    },
    goalActionBrief(sourceReportId: string) {
      return Promise.resolve(
        state.goalBriefs.find(
          (brief) => brief.sourceReportId === sourceReportId,
        ) ?? null,
      );
    },
    goalLinks() {
      return Promise.resolve(state.goalLinks);
    },
    decideGoalLink(linkId: string, decision: string) {
      const link = state.goalLinks.find((candidate) => candidate.id === linkId);
      if (link === undefined) {
        return Promise.resolve(null);
      }
      Object.assign(link, { decision, decidedAt: "t1" });
      return Promise.resolve(link);
    },
    goalReportAccessKey() {
      return Promise.resolve("test-goal-report-key");
    },

    pendingCapture() {
      return Promise.resolve(
        state.captures.find((c) => c.status === "pending") ?? null,
      );
    },
    createCapture(transcript: string, draft: Capture["draft"]) {
      const capture: Capture = {
        id: id(),
        at: "t0",
        transcript,
        draft,
        status: "pending",
        chatMessageId: null,
      };
      state.captures.push(capture);
      return Promise.resolve(capture);
    },
    capture(captureId: string) {
      return Promise.resolve(
        state.captures.find((c) => c.id === captureId) ?? null,
      );
    },
    updateCapture(captureId: string, patch: Partial<Capture>) {
      const capture = state.captures.find((c) => c.id === captureId);
      if (!capture) {
        return Promise.resolve(null);
      }
      Object.assign(capture, patch);
      return Promise.resolve(capture);
    },
  };

  // Чужие модули (ментор, Deepgram) подменяем целиком: их поведение проверяется их же
  // тестами, а роутам важен лишь контракт — что вызвано и что сделано с результатом.
  type BuildReport = (
    kind: string,
    day: string,
  ) => Promise<{ id: string; kind: string; day: string; mentorText: string }>;
  type DraftFromText = () => Promise<{
    ok: true;
    value: Capture["draft"];
  }>;
  type ContextCapture = () => Promise<Capture | null>;
  type ApplyDraft = () => Promise<string[]>;
  type Transcribe = () => Promise<
    { ok: true; value: string } | { ok: false; error: string; silent: boolean }
  >;

  const mentor = {
    buildReport: vi.fn<BuildReport>((kind, day) =>
      Promise.resolve({ id: "rep1", kind, day, mentorText: "разбор" }),
    ),
    draftFromText: vi.fn<DraftFromText>(() =>
      Promise.resolve({ ok: true, value: { intents: [], note: "понял" } }),
    ),
    // Контекст-правку роут спрашивает у слоя ментора: свежая неподтверждённая карточка
    // перехватывает следующую реплику, забытая — закрывается. Здесь контекста нет.
    contextCapture: vi.fn<ContextCapture>(() => Promise.resolve(null)),
    applyDraft: vi.fn<ApplyDraft>(() =>
      Promise.resolve(["создана задача «купить щётку»"]),
    ),
  };

  // Вечерний отчёт — прогон планировщика, и роуту важно ровно одно: что он запущен по факту
  // записи о дне. Что внутри — дело `jobs.ts` и его собственных проверок.
  const schedule = {
    runEvening: vi.fn<(day: string) => Promise<void>>(() => Promise.resolve()),
  };

  const voice = {
    voiceConfigured: vi.fn<() => boolean>(() => true),
    transcribe: vi.fn<Transcribe>(() =>
      Promise.resolve({ ok: true, value: "привет" }),
    ),
  };

  return { db: state, fakeStore, mentor, schedule, voice, reset };
});

/* eslint-disable vitest/prefer-import-in-mock --
   форма `vi.mock(import(…))` сверяет фабрику с типами настоящего модуля, и фейковый стор
   пришлось бы протаскивать через `as never`; приведения типов в проекте запрещены */
vi.mock("#src/server/db.ts", () => ({ store: fakeStore }));
vi.mock("#src/server/mentor/report.ts", () => ({
  buildReport: mentor.buildReport,
}));
vi.mock("#src/server/health.ts", () => ({
  readinessSnapshot: () =>
    Promise.resolve({
      ok: true,
      ts: "2026-08-29T20:00:00.000Z",
      database: "ok",
    }),
  healthSnapshot: () =>
    Promise.resolve({
      ok: true,
      ts: "2026-08-29T20:00:00.000Z",
      core: { ok: true, database: "ok" },
      llm: {
        ok: false,
        provider: "codex",
        status: "unauthorized",
        checkedAt: "2026-08-29T19:59:00.000Z",
        cached: true,
      },
    }),
}));
vi.mock("#src/server/mentor/capture.ts", () => ({
  draftFromText: mentor.draftFromText,
  contextCapture: mentor.contextCapture,
  applyDraft: mentor.applyDraft,
}));
vi.mock("#src/server/schedule/jobs.ts", () => ({
  runEvening: schedule.runEvening,
}));
vi.mock("#src/server/voice/deepgram.ts", () => ({
  voiceConfigured: voice.voiceConfigured,
  transcribe: voice.transcribe,
}));
/* eslint-enable vitest/prefer-import-in-mock */

const { buildServer } = await import("#src/server/server.ts");
const { config } = await import("#src/server/config.ts");
const { SESSION_COOKIE, signSession } =
  await import("#src/server/auth/session.ts");

describe("роуты API", () => {
  let app: FastifyInstance;
  let auth: string;

  beforeEach(async () => {
    reset();
    vi.clearAllMocks();
    app = buildServer();
    auth = `${SESSION_COOKIE}=${await signSession()}`;
  });

  afterEach(async () => {
    await app.close();
  });

  describe("авторизация", () => {
    it("здоровье доступно без входа", async () => {
      const res = await app.inject({ method: "GET", url: "/api/health" });
      expect(res.statusCode).toBe(200);
      expect(
        res.json<{ core: { ok: boolean }; llm: { status: string } }>(),
      ).toMatchObject({
        core: { ok: true },
        llm: { status: "unauthorized" },
      });
    });

    it("readiness доступна без входа и не зависит от LLM", async () => {
      const res = await app.inject({ method: "GET", url: "/api/ready" });
      expect(res.statusCode).toBe(200);
      expect(res.json<{ ok: boolean; database: string }>()).toMatchObject({
        ok: true,
        database: "ok",
      });
    });

    it("сводка без сессии — 401 с текстом ошибки", async () => {
      const res = await app.inject({ method: "GET", url: "/api/snapshot" });
      expect(res.statusCode).toBe(401);
      expect(res.json<{ ok: boolean; detail: string }>()).toMatchObject({
        ok: false,
        detail: "нужен вход",
      });
    });

    it("подделанная cookie не пускает", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/api/snapshot",
        headers: { cookie: `${SESSION_COOKIE}=не.токен.вовсе` },
      });
      expect(res.statusCode).toBe(401);
    });

    it("верный пароль ставит cookie и отдаёт признак входа", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { password: config.appPassword },
      });
      expect(res.statusCode).toBe(200);
      expect(
        res.json<{ result: { authorized: boolean } }>().result,
      ).toStrictEqual({
        authorized: true,
      });
      expect(res.headers["set-cookie"]?.toString()).toContain(SESSION_COOKIE);
    });

    it("неверный пароль — 401 без cookie", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { password: `${config.appPassword}-мимо` },
      });
      expect(res.statusCode).toBe(401);
      expect(res.headers["set-cookie"]).toBeUndefined();
    });

    it("состояние сессии без cookie — не авторизован, с cookie — авторизован", async () => {
      const guest = await app.inject({
        method: "GET",
        url: "/api/auth/session",
      });
      expect(
        guest.json<{ result: { authorized: boolean } }>().result,
      ).toStrictEqual({
        authorized: false,
      });

      const owner = await app.inject({
        method: "GET",
        url: "/api/auth/session",
        headers: { cookie: auth },
      });
      expect(
        owner.json<{ result: { authorized: boolean } }>().result,
      ).toStrictEqual({
        authorized: true,
      });
    });

    it("выход снимает cookie", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/logout",
        headers: { cookie: auth },
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers["set-cookie"]?.toString()).toContain(
        `${SESSION_COOKIE}=;`,
      );
    });

    describe("скользящий вход", () => {
      it("cookie старше 12 часов перевыпускается на любом запросе к API", async () => {
        const old = `${SESSION_COOKIE}=${await sessionIssued(13 * 3600)}`;
        const res = await app.inject({
          method: "GET",
          url: "/api/snapshot",
          headers: { cookie: old },
        });
        expect(res.statusCode).toBe(200);
        const set = res.headers["set-cookie"]?.toString() ?? "";
        expect(set).toContain(`${SESSION_COOKIE}=`);
        expect(set).toContain("Max-Age=7776000");
        expect(set).not.toContain(old);
      });

      it("свежая cookie и запрос без входа не получают новую", async () => {
        const fresh = await app.inject({
          method: "GET",
          url: "/api/snapshot",
          headers: { cookie: auth },
        });
        expect(fresh.headers["set-cookie"]).toBeUndefined();

        const forged = await app.inject({
          method: "GET",
          url: "/api/snapshot",
          headers: { cookie: `${SESSION_COOKIE}=не.токен.вовсе` },
        });
        expect(forged.statusCode).toBe(401);
        expect(forged.headers["set-cookie"]).toBeUndefined();
      });

      it("выход старой cookie не продлевает, а только снимает", async () => {
        const old = `${SESSION_COOKIE}=${await sessionIssued(13 * 3600)}`;
        const res = await app.inject({
          method: "POST",
          url: "/api/auth/logout",
          headers: { cookie: old },
        });
        const set = [res.headers["set-cookie"] ?? []].flat();
        expect(set).toHaveLength(1);
        expect(set[0]).toContain(`${SESSION_COOKIE}=;`);
      });

      it("вход и проверка сессии работают как раньше", async () => {
        const old = `${SESSION_COOKIE}=${await sessionIssued(13 * 3600)}`;
        const session = await app.inject({
          method: "GET",
          url: "/api/auth/session",
          headers: { cookie: old },
        });
        expect(
          session.json<{ result: { authorized: boolean } }>().result,
        ).toStrictEqual({ authorized: true });
      });
    });
  });

  describe("проекты и сводка", () => {
    it("создаёт проект и отдаёт его в конверте `result`", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/projects",
        headers: { cookie: auth },
        payload: { name: "Нетворкинг" },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json<{ ok: boolean; result: { name: string } }>();
      expect(body.ok).toBe(true);
      expect(body.result.name).toBe("Нетворкинг");
      expect(db.projects).toHaveLength(1);
    });

    it("отклоняет пустое имя проекта (400)", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/projects",
        headers: { cookie: auth },
        payload: { name: "   " },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json<{ ok: boolean }>().ok).toBe(false);
    });

    it("правит проект и 404 на несуществующем", async () => {
      const project = await createProject();
      const patched = await app.inject({
        method: "PATCH",
        url: `/api/projects/${project}`,
        headers: { cookie: auth },
        payload: { archived: true },
      });
      expect(
        patched.json<{ result: { archived: boolean } }>().result.archived,
      ).toBe(true);

      const missing = await app.inject({
        method: "PATCH",
        url: "/api/projects/нет-такого",
        headers: { cookie: auth },
        payload: { name: "Другое" },
      });
      expect(missing.statusCode).toBe(404);
    });

    it("сводка отдаёт состояние и московские дни подряд", async () => {
      await createProject();
      const res = await app.inject({
        method: "GET",
        url: "/api/snapshot",
        headers: { cookie: auth },
      });
      const { result } = res.json<{
        result: {
          projects: unknown[];
          goals: unknown[];
          sprints: unknown[];
          tasks: unknown[];
          logs: unknown[];
          recurrences: unknown[];
          contexts: unknown[];
          today: string;
          tomorrow: string;
        };
      }>();
      expect(result.projects).toHaveLength(1);
      expect(result.goals).toStrictEqual([]);
      expect(result.sprints).toStrictEqual([]);
      expect(result.recurrences).toStrictEqual([]);
      expect(result.contexts).toStrictEqual([]);
      expect(Date.parse(result.tomorrow) - Date.parse(result.today)).toBe(
        24 * 60 * 60 * 1000,
      );
    });
  });

  describe("цели", () => {
    it("создаёт месячную цель в существующем проекте", async () => {
      const projectId = await createProject();
      const res = await app.inject({
        method: "POST",
        url: "/api/goals",
        headers: { cookie: auth },
        payload: {
          projectId,
          period: "month",
          startsOn: "2026-08-01",
          description: "Запустить новый продукт",
          completionCriterion: "Первые 10 платящих клиентов",
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json<{ result: unknown }>().result).toMatchObject({
        projectId,
        period: "month",
        startsOn: "2026-08-01",
        description: "Запустить новый продукт",
        completionCriterion: "Первые 10 платящих клиентов",
        status: "active",
        doneAt: null,
      });
      expect(db.goals).toHaveLength(1);
    });

    it("отклоняет начало, не совпадающее с границей периода", async () => {
      const projectId = await createProject();
      const month = await app.inject({
        method: "POST",
        url: "/api/goals",
        headers: { cookie: auth },
        payload: {
          projectId,
          period: "month",
          startsOn: "2026-08-02",
          description: "Цель месяца",
          completionCriterion: "Критерий",
        },
      });
      expect(month.statusCode).toBe(400);

      const year = await app.inject({
        method: "POST",
        url: "/api/goals",
        headers: { cookie: auth },
        payload: {
          projectId,
          period: "year",
          startsOn: "2026-08-01",
          description: "Цель года",
          completionCriterion: "Критерий",
        },
      });
      expect(year.statusCode).toBe(400);
    });

    it("не создаёт цель без проекта", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/goals",
        headers: { cookie: auth },
        payload: {
          projectId: "нет-такого",
          period: "year",
          startsOn: "2026-01-01",
          description: "Цель года",
          completionCriterion: "Критерий",
        },
      });
      expect(res.statusCode).toBe(404);
    });

    it("завершает цель, возвращает её в работу и удаляет", async () => {
      const projectId = await createProject();
      const created = await app.inject({
        method: "POST",
        url: "/api/goals",
        headers: { cookie: auth },
        payload: {
          projectId,
          period: "year",
          startsOn: "2026-01-01",
          description: "Цель года",
          completionCriterion: "Критерий",
        },
      });
      const goalId = created.json<{ result: { id: string } }>().result.id;

      const done = await app.inject({
        method: "PATCH",
        url: `/api/goals/${goalId}`,
        headers: { cookie: auth },
        payload: { status: "done" },
      });
      expect(
        done.json<{ result: { doneAt: string | null } }>().result.doneAt,
      ).toBeTypeOf("string");

      const active = await app.inject({
        method: "PATCH",
        url: `/api/goals/${goalId}`,
        headers: { cookie: auth },
        payload: { status: "active" },
      });
      expect(
        active.json<{ result: { doneAt: string | null } }>().result.doneAt,
      ).toBeNull();

      const removed = await app.inject({
        method: "DELETE",
        url: `/api/goals/${goalId}`,
        headers: { cookie: auth },
      });
      expect(removed.statusCode).toBe(200);
      expect(db.goals).toStrictEqual([]);

      const missing = await app.inject({
        method: "PATCH",
        url: `/api/goals/${goalId}`,
        headers: { cookie: auth },
        payload: { description: "Уже удалена" },
      });
      expect(missing.statusCode).toBe(404);
    });

    it("отклоняет пустой критерий и неизвестный статус", async () => {
      const projectId = await createProject();
      const emptyCriterion = await app.inject({
        method: "POST",
        url: "/api/goals",
        headers: { cookie: auth },
        payload: {
          projectId,
          period: "month",
          startsOn: "2026-08-01",
          description: "Цель месяца",
          completionCriterion: "   ",
        },
      });
      expect(emptyCriterion.statusCode).toBe(400);

      const created = await app.inject({
        method: "POST",
        url: "/api/goals",
        headers: { cookie: auth },
        payload: {
          projectId,
          period: "month",
          startsOn: "2026-08-01",
          description: "Цель месяца",
          completionCriterion: "Критерий",
        },
      });
      const goalId = created.json<{ result: { id: string } }>().result.id;
      const unknownStatus = await app.inject({
        method: "PATCH",
        url: `/api/goals/${goalId}`,
        headers: { cookie: auth },
        payload: { status: "later" },
      });
      expect(unknownStatus.statusCode).toBe(400);
    });
  });

  describe("спринты", () => {
    it("создаёт спринт в существующем проекте", async () => {
      const projectId = await createProject();
      const res = await app.inject({
        method: "POST",
        url: "/api/sprints",
        headers: { cookie: auth },
        payload: { projectId, startsOn: "2026-07-20", endsOn: "2026-07-26" },
      });
      expect(res.statusCode).toBe(200);
      expect(
        res.json<{ result: { projectId: string } }>().result.projectId,
      ).toBe(projectId);
    });

    it("не создаёт спринт в несуществующем проекте (404)", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/sprints",
        headers: { cookie: auth },
        payload: {
          projectId: "нет-такого",
          startsOn: "2026-07-20",
          endsOn: "2026-07-26",
        },
      });
      expect(res.statusCode).toBe(404);
    });

    it("отклоняет день не в формате `YYYY-MM-DD` (400)", async () => {
      const projectId = await createProject();
      const res = await app.inject({
        method: "POST",
        url: "/api/sprints",
        headers: { cookie: auth },
        payload: { projectId, startsOn: "20.07.2026", endsOn: "2026-07-26" },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  describe("задачи", () => {
    it("при переносе в другой проект снимает старый спринт и отклоняет чужой", async () => {
      const firstProject = await createProject();
      const secondProject = await createProject();
      const sprintResponse = await app.inject({
        method: "POST",
        url: "/api/sprints",
        headers: { cookie: auth },
        payload: {
          projectId: firstProject,
          startsOn: "2026-07-20",
          endsOn: "2026-07-26",
        },
      });
      const sprintId = sprintResponse.json<{ result: { id: string } }>().result
        .id;
      const created = await app.inject({
        method: "POST",
        url: "/api/tasks",
        headers: { cookie: auth },
        payload: { projectId: firstProject, sprintId, title: "Перенос" },
      });
      expect(created.statusCode).toBe(200);
      const taskId = created.json<{ result: { id: string } }>().result.id;
      const moved = await app.inject({
        method: "PATCH",
        url: `/api/tasks/${taskId}`,
        headers: { cookie: auth },
        payload: { projectId: secondProject },
      });
      expect(moved.statusCode).toBe(200);
      expect(
        moved.json<{ result: { sprintId: string | null } }>().result.sprintId,
      ).toBeNull();
      const invalid = await app.inject({
        method: "PATCH",
        url: `/api/tasks/${taskId}`,
        headers: { cookie: auth },
        payload: { sprintId },
      });
      expect(invalid.statusCode).toBe(400);
      const invalidCreate = await app.inject({
        method: "POST",
        url: "/api/tasks",
        headers: { cookie: auth },
        payload: { projectId: secondProject, sprintId, title: "Чужой спринт" },
      });
      expect(invalidCreate.statusCode).toBe(400);
    });

    it("создаёт задачу с полями по умолчанию", async () => {
      const projectId = await createProject();
      const res = await app.inject({
        method: "POST",
        url: "/api/tasks",
        headers: { cookie: auth },
        payload: { projectId, title: "Написать Ване" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json<{ result: unknown }>().result).toMatchObject({
        title: "Написать Ване",
        status: "backlog",
        sprintId: null,
        doneAt: null,
        source: "web",
      });
    });

    it("отсутствующее поле не трогает, `null` очищает", async () => {
      const taskId = await createTask({ plannedFor: "2026-07-25" });

      const renamed = await app.inject({
        method: "PATCH",
        url: `/api/tasks/${taskId}`,
        headers: { cookie: auth },
        payload: { title: "Написать Ване завтра" },
      });
      expect(
        renamed.json<{ result: { plannedFor: string | null } }>().result
          .plannedFor,
      ).toBe("2026-07-25");

      const cleared = await app.inject({
        method: "PATCH",
        url: `/api/tasks/${taskId}`,
        headers: { cookie: auth },
        payload: { plannedFor: null },
      });
      const task = cleared.json<{
        result: { plannedFor: string | null; title: string };
      }>().result;
      expect(task.plannedFor).toBeNull();
      expect(task.title).toBe("Написать Ване завтра");
    });

    it("закрытие проставляет `doneAt`, возврат в работу — снимает", async () => {
      const taskId = await createTask({});

      const done = await app.inject({
        method: "PATCH",
        url: `/api/tasks/${taskId}`,
        headers: { cookie: auth },
        payload: { status: "done" },
      });
      const closed = done.json<{ result: { doneAt: string | null } }>().result;
      expect(closed.doneAt).toBeTypeOf("string");

      const back = await app.inject({
        method: "PATCH",
        url: `/api/tasks/${taskId}`,
        headers: { cookie: auth },
        payload: { status: "doing" },
      });
      expect(
        back.json<{ result: { doneAt: string | null } }>().result.doneAt,
      ).toBeNull();
    });

    it("убитая задача тоже получает `doneAt`", async () => {
      const taskId = await createTask({});
      const res = await app.inject({
        method: "PATCH",
        url: `/api/tasks/${taskId}`,
        headers: { cookie: auth },
        payload: { status: "killed" },
      });
      expect(
        res.json<{ result: { doneAt: string | null } }>().result.doneAt,
      ).toBeTypeOf("string");
    });

    it("отклоняет неизвестный статус (400)", async () => {
      const taskId = await createTask({});
      const res = await app.inject({
        method: "PATCH",
        url: `/api/tasks/${taskId}`,
        headers: { cookie: auth },
        payload: { status: "потом" },
      });
      expect(res.statusCode).toBe(400);
    });

    it("правка несуществующей задачи — 404", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: "/api/tasks/нет-такой",
        headers: { cookie: auth },
        payload: { title: "Неважно" },
      });
      expect(res.statusCode).toBe(404);
    });

    it("удаляет задачу и второй раз отвечает 404", async () => {
      const taskId = await createTask({});
      const first = await app.inject({
        method: "DELETE",
        url: `/api/tasks/${taskId}`,
        headers: { cookie: auth },
      });
      expect(first.statusCode).toBe(200);
      expect(db.tasks).toHaveLength(0);

      const second = await app.inject({
        method: "DELETE",
        url: `/api/tasks/${taskId}`,
        headers: { cookie: auth },
      });
      expect(second.statusCode).toBe(404);
    });

    it("пишет в лог задачи и удаляет запись", async () => {
      const taskId = await createTask({});
      const added = await app.inject({
        method: "POST",
        url: `/api/tasks/${taskId}/logs`,
        headers: { cookie: auth },
        payload: { text: "написал, ждёт ответа" },
      });
      const logId = added.json<{ result: { id: string } }>().result.id;
      expect(db.logs).toHaveLength(1);

      const removed = await app.inject({
        method: "DELETE",
        url: `/api/logs/${logId}`,
        headers: { cookie: auth },
      });
      expect(removed.statusCode).toBe(200);
      expect(db.logs).toHaveLength(0);
    });

    it("правит текст записи лога, не трогая источник", async () => {
      const taskId = await createTask({});
      const added = await app.inject({
        method: "POST",
        url: `/api/tasks/${taskId}/logs`,
        headers: { cookie: auth },
        payload: { text: "надиктовал наспех" },
      });
      const logId = added.json<{ result: { id: string } }>().result.id;

      const edited = await app.inject({
        method: "PATCH",
        url: `/api/logs/${logId}`,
        headers: { cookie: auth },
        payload: { text: "переписал руками" },
      });
      expect(edited.statusCode).toBe(200);
      expect(
        edited.json<{ result: { text: string; source: string } }>().result,
      ).toMatchObject({ text: "переписал руками", source: "web" });
      expect(db.logs.at(0)?.text).toBe("переписал руками");
    });

    it("правка несуществующей записи лога — 404", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: "/api/logs/нет-такой",
        headers: { cookie: auth },
        payload: { text: "что-то" },
      });
      expect(res.statusCode).toBe(404);
    });

    it("пустой текст записи лога не принимается", async () => {
      const taskId = await createTask({});
      const added = await app.inject({
        method: "POST",
        url: `/api/tasks/${taskId}/logs`,
        headers: { cookie: auth },
        payload: { text: "было" },
      });
      const logId = added.json<{ result: { id: string } }>().result.id;

      const res = await app.inject({
        method: "PATCH",
        url: `/api/logs/${logId}`,
        headers: { cookie: auth },
        payload: { text: "   " },
      });
      expect(res.statusCode).toBe(400);
      expect(db.logs.at(0)?.text).toBe("было");
    });

    it("лог несуществующей задачи — 404", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/tasks/нет-такой/logs",
        headers: { cookie: auth },
        payload: { text: "что-то" },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("регулярные задачи", () => {
    it("заводит правило и отдаёт его в сводке", async () => {
      const projectId = await createProject();
      const made = await app.inject({
        method: "POST",
        url: "/api/recurrences",
        headers: { cookie: auth },
        payload: {
          projectId,
          title: "Поздравить Ивана",
          freq: "yearly",
          startsOn: "2026-08-13",
        },
      });
      expect(made.statusCode).toBe(200);
      expect(made.json<{ result: { landsAs: string } }>().result.landsAs).toBe(
        "remind",
      );
      expect(db.recurrences).toHaveLength(1);
    });

    it("правило в несуществующем проекте — 404", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/recurrences",
        headers: { cookie: auth },
        payload: {
          projectId: "нет-такого",
          title: "Что-то",
          freq: "daily",
          startsOn: "2026-08-13",
        },
      });
      expect(res.statusCode).toBe(404);
    });

    it("конец правила раньше начала — 400", async () => {
      const projectId = await createProject();
      const res = await app.inject({
        method: "POST",
        url: "/api/recurrences",
        headers: { cookie: auth },
        payload: {
          projectId,
          title: "Что-то",
          freq: "weekly",
          startsOn: "2026-08-13",
          endsOn: "2026-08-01",
        },
      });
      expect(res.statusCode).toBe(400);
    });

    it("выключение правила сохраняется, удаление убирает его", async () => {
      const projectId = await createProject();
      const made = await app.inject({
        method: "POST",
        url: "/api/recurrences",
        headers: { cookie: auth },
        payload: {
          projectId,
          title: "Полить цветы",
          freq: "weekly",
          startsOn: "2026-08-13",
        },
      });
      const ruleId = made.json<{ result: { id: string } }>().result.id;

      const off = await app.inject({
        method: "PATCH",
        url: `/api/recurrences/${ruleId}`,
        headers: { cookie: auth },
        payload: { enabled: false },
      });
      expect(off.json<{ result: { enabled: boolean } }>().result.enabled).toBe(
        false,
      );

      const gone = await app.inject({
        method: "DELETE",
        url: `/api/recurrences/${ruleId}`,
        headers: { cookie: auth },
      });
      expect(gone.statusCode).toBe(200);
      expect(db.recurrences).toHaveLength(0);
    });

    it("правка несуществующего правила — 404", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: "/api/recurrences/нет-такого",
        headers: { cookie: auth },
        payload: { title: "Другое" },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("роли, отчёты, дневник", () => {
    it.each([
      "/api/roles",
      "/api/capture",
      "/api/prompts",
      "/api/goal-reports",
      "/api/public/goal-reports?week=2026-08-24",
    ])("старый ИИ вход %s отключён", async (url) => {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { cookie: auth },
      });
      expect(res.statusCode).toBe(410);
      expect(mentor.buildReport).not.toHaveBeenCalled();
    });
    it.each(["/api/capture", "/api/capture/old/apply", "/api/reports"])(
      "старый POST %s не запускает ИИ",
      async (url) => {
        const res = await app.inject({
          method: "POST",
          url,
          headers: { cookie: auth },
          payload: { text: "задача", kind: "weekly" },
        });
        expect(res.statusCode).toBe(410);
        expect(mentor.applyDraft).not.toHaveBeenCalled();
        expect(mentor.draftFromText).not.toHaveBeenCalled();
        expect(mentor.buildReport).not.toHaveBeenCalled();
      },
    );
    it.each([
      "/api/%63apture",
      "/api/capture%2Fold%2Fapply",
      "/api/%72oles",
      "/api/%70rompts",
      "/api/%67oal-reports",
      "/api/public/%67oal-reports",
      "/api/%72eports",
    ])("кодированный старый путь %s не имеет обработчика", async (url) => {
      for (const method of ["GET", "POST", "PATCH"] as const) {
        const res = await app.inject({
          method,
          url,
          headers: { cookie: auth },
          ...(method === "GET"
            ? {}
            : {
                payload: {
                  text: "купить чай",
                  kind: "weekly",
                  decision: "confirmed",
                },
              }),
        });
        expect(res.statusCode).toBe(404);
      }
      expect(mentor.buildReport).not.toHaveBeenCalled();
      expect(mentor.draftFromText).not.toHaveBeenCalled();
      expect(mentor.applyDraft).not.toHaveBeenCalled();
      expect(db.tasks).toHaveLength(0);
      expect(db.journal).toHaveLength(0);
    });

    it("старые отчёты недоступны", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/api/reports?from=2026-01-01&to=2026-12-31",
        headers: { cookie: auth },
      });
      expect(res.json()).toStrictEqual({ ok: true, result: [] });
    });

    it("пишет запись дневника и читает её за период", async () => {
      const added = await app.inject({
        method: "POST",
        url: "/api/journal",
        headers: { cookie: auth },
        payload: { text: "день был плотный", day: "2026-07-24" },
      });
      expect(added.json<{ result: { day: string } }>().result.day).toBe(
        "2026-07-24",
      );

      const list = await app.inject({
        method: "GET",
        url: "/api/journal?from=2026-07-20&to=2026-07-26",
        headers: { cookie: auth },
      });
      expect(list.json<{ result: unknown[] }>().result).toHaveLength(1);
    });

    it("сохраняет текст целиком, создаёт несколько записей, меняет дату и удаляет", async () => {
      const text = "  Первая строка\n\nВторая строка  ";
      const first = await app.inject({
        method: "POST",
        url: "/api/journal",
        headers: { cookie: auth },
        payload: { text, day: "2026-09-16" },
      });
      const entry = first.json<{ result: { id: string; text: string } }>()
        .result;
      expect(entry.text).toBe(text);
      await app.inject({
        method: "POST",
        url: "/api/journal",
        headers: { cookie: auth },
        payload: { text: "Вторая запись", day: "2026-09-16" },
      });
      const moved = await app.inject({
        method: "PATCH",
        url: `/api/journal/${entry.id}`,
        headers: { cookie: auth },
        payload: { text: "Исправленный текст", day: "2026-09-15" },
      });
      expect(moved.json<{ result: { day: string } }>().result.day).toBe(
        "2026-09-15",
      );
      const originalDay = await app.inject({
        method: "GET",
        url: "/api/journal?from=2026-09-16&to=2026-09-16",
        headers: { cookie: auth },
      });
      expect(originalDay.json<{ result: unknown[] }>().result).toHaveLength(1);
      const removed = await app.inject({
        method: "DELETE",
        url: `/api/journal/${entry.id}`,
        headers: { cookie: auth },
      });
      expect(removed.statusCode).toBe(200);
      const all = await app.inject({
        method: "GET",
        url: "/api/journal",
        headers: { cookie: auth },
      });
      expect(all.json<{ result: unknown[] }>().result).toHaveLength(1);
    });

    it("повтор запроса с тем же ключом не создаёт копии", async () => {
      const payload = {
        text: "Мой день",
        day: "2026-09-16",
        requestId: "123e4567-e89b-42d3-a456-426614174000",
      };
      const first = await app.inject({
        method: "POST",
        url: "/api/journal",
        headers: { cookie: auth },
        payload,
      });
      const retry = await app.inject({
        method: "POST",
        url: "/api/journal",
        headers: { cookie: auth },
        payload,
      });
      expect(first.json<{ result: unknown }>().result).toStrictEqual(
        retry.json<{ result: unknown }>().result,
      );
      expect(db.journal).toHaveLength(1);
    });

    it("запоздалый повтор создания не откатывает последующую правку", async () => {
      const payload = {
        text: "Исходный текст",
        day: "2026-09-16",
        requestId: "123e4567-e89b-42d3-a456-426614174000",
      };
      const created = await app.inject({
        method: "POST",
        url: "/api/journal",
        headers: { cookie: auth },
        payload,
      });
      const id = created.json<{ result: { id: string } }>().result.id;
      await app.inject({
        method: "PATCH",
        url: `/api/journal/${id}`,
        headers: { cookie: auth },
        payload: { text: "Исправленная запись", day: "2026-09-15" },
      });
      const replay = await app.inject({
        method: "POST",
        url: "/api/journal",
        headers: { cookie: auth },
        payload,
      });
      expect(replay.statusCode).toBe(409);
      expect(db.journal).toHaveLength(1);
      expect(db.journal.at(0)?.text).toBe("Исправленная запись");
      expect(db.journal.at(0)?.day).toBe("2026-09-15");
    });

    it("отклоняет пустой текст, невозможную дату и правку отсутствующей записи", async () => {
      const empty = await app.inject({
        method: "POST",
        url: "/api/journal",
        headers: { cookie: auth },
        payload: { text: " \n " },
      });
      const invalid = await app.inject({
        method: "POST",
        url: "/api/journal",
        headers: { cookie: auth },
        payload: { text: "день", day: "2026-02-30" },
      });
      const missing = await app.inject({
        method: "PATCH",
        url: "/api/journal/missing",
        headers: { cookie: auth },
        payload: { text: "день", day: "2026-09-16" },
      });
      expect(empty.statusCode).toBe(400);
      expect(invalid.statusCode).toBe(400);
      expect(missing.statusCode).toBe(404);
    });

    it("запись о дне не запускает отчёты и сообщения", async () => {
      await app.inject({
        method: "POST",
        url: "/api/journal",
        headers: { cookie: auth },
        payload: { text: "день был плотный", day: "2026-07-24" },
      });
      expect(schedule.runEvening).not.toHaveBeenCalled();
    });
  });

  describe("голос и разбор", () => {
    it("отдаёт доступность голоса в конверте", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/api/voice/config",
        headers: { cookie: auth },
      });
      expect(res.json<{ result: { enabled: boolean } }>().result).toStrictEqual(
        {
          enabled: true,
        },
      );
    });

    it("расшифровка отвечает плоско, без конверта `result`", async () => {
      const res = await app.inject(voiceUpload(auth));
      expect(res.statusCode).toBe(200);
      expect(res.json<{ ok: boolean; text: string }>()).toStrictEqual({
        ok: true,
        text: "привет",
      });
    });

    it("тишина в записи — 422 «Речь не распознана», прочий отказ — 502", async () => {
      voice.transcribe.mockResolvedValueOnce({
        ok: false,
        error: "Deepgram вернул пустую расшифровку",
        silent: true,
      });
      const silent = await app.inject(voiceUpload(auth));
      expect(silent.statusCode).toBe(422);
      expect(silent.json<{ detail: string }>().detail).toBe(
        "Речь не распознана",
      );

      voice.transcribe.mockResolvedValueOnce({
        ok: false,
        error: "Deepgram HTTP 500",
        silent: false,
      });
      const failed = await app.inject(voiceUpload(auth));
      expect(failed.statusCode).toBe(502);
    });
  });

  // ── Помощники ──────────────────────────────────────────────────────────────

  async function createProject(name = "Нетворкинг"): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: { cookie: auth },
      payload: { name },
    });
    return res.json<{ result: { id: string } }>().result.id;
  }

  async function createTask(fields: Record<string, unknown>): Promise<string> {
    const projectId = await createProject();
    const res = await app.inject({
      method: "POST",
      url: "/api/tasks",
      headers: { cookie: auth },
      payload: { projectId, title: "Написать Ване", ...fields },
    });
    return res.json<{ result: { id: string } }>().result.id;
  }
});

/** Настоящий токен сессии, выпущенный `ageSec` секунд назад. */
async function sessionIssued(ageSec: number): Promise<string> {
  const issuedAt = Math.floor(Date.now() / 1000) - ageSec;
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject("owner")
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + 90 * 24 * 3600)
    .sign(new TextEncoder().encode(config.authSecret));
}

/** Запись с микрофона тем же multipart-телом, каким её шлёт веб. */
function voiceUpload(cookie: string) {
  const boundary = "----tracker-test-boundary";
  const payload = [
    `--${boundary}`,
    'Content-Disposition: form-data; name="audio"; filename="voice.webm"',
    "Content-Type: audio/webm",
    "",
    "звук",
    `--${boundary}--`,
    "",
  ].join("\r\n");
  return {
    method: "POST" as const,
    url: "/api/voice/transcribe",
    headers: {
      cookie,
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload,
  };
}
