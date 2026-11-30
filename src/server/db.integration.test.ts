import type { FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, assert, beforeAll, describe, expect, it } from "vitest";

import type { GoalWeeklyReport } from "#src/domain/model.ts";
import { addDays, moscowDay, weekEnd, weekStart } from "#src/domain/time.ts";
import { SESSION_COOKIE, signSession } from "#src/server/auth/session.ts";
import { closeDb, initDb, store } from "#src/server/db.ts";
import { materializeOne } from "#src/server/schedule/recurrence.ts";
import { MISC_PROJECT, seed } from "#src/server/seed.ts";
import { buildServer } from "#src/server/server.ts";

// Сквозной happy-path на живом Postgres: хранилище и HTTP-контракт вместе. Гейт по
// `DATABASE_URL` — без него (обычный `pnpm test`) набор пропускается, поэтому юнит-прогон
// остаётся быстрым и не требует поднятой БД. Запуск с базой:
//   docker compose -f etc/docker-compose.yml up -d
//   DATABASE_URL=postgres://tracker:tracker@localhost:5437/tracker \
//     node ../../node_modules/vitest/vitest.mjs run --no-file-parallelism db.integration
// eslint-disable-next-line n/no-process-env -- гейт интеграционного теста: без БД пропускаем
const DB_URL = process.env.DATABASE_URL;

describe.skipIf(!DB_URL)("сквозной цикл на Postgres", () => {
  const today = moscowDay();
  const tomorrow = addDays(today, 1);

  let app: FastifyInstance;
  let cookie = "";
  let projectId = "";
  let goalId = "";
  let sprintId = "";
  let taskId = "";

  // Отметки прогонов живут вечно — это и есть их смысл. Поэтому тестовый день расчищаем сами,
  // иначе второй запуск набора на той же базе видел бы день уже занятым и падал.
  const JOB_DAY = "2999-01-01";
  const GOAL_REPORT_DAY = "2998-12-21";

  beforeAll(async () => {
    await initDb();
    await seed();
    const pool = new pg.Pool({ connectionString: DB_URL });
    await pool.query("DELETE FROM job_run WHERE day = $1", [JOB_DAY]);
    await pool.query("DELETE FROM remind_ping WHERE day = $1", [JOB_DAY]);
    await pool.query(
      "DELETE FROM goal_report_delivery_v2 WHERE period_start = $1",
      [GOAL_REPORT_DAY],
    );
    await pool.query(
      `DELETE FROM goal_weekly_report_brief_v1
       WHERE source_report_id IN (
         SELECT id FROM goal_weekly_report_v2 WHERE period_start = $1
       )`,
      [GOAL_REPORT_DAY],
    );
    await pool.query(
      "DELETE FROM goal_weekly_report_v2 WHERE period_start = $1",
      [GOAL_REPORT_DAY],
    );
    await pool.query("DELETE FROM goal_link WHERE id = $1", [
      "integration-goal-link",
    ]);
    await pool.query(
      "DELETE FROM goal_weekly_delivery WHERE report_id IN (SELECT id FROM goal_weekly_report WHERE period_start = $1)",
      [GOAL_REPORT_DAY],
    );
    await pool.query("DELETE FROM goal_weekly_report WHERE period_start = $1", [
      GOAL_REPORT_DAY,
    ]);
    await pool.end();
    app = buildServer();
    cookie = `${SESSION_COOKIE}=${await signSession()}`;
  });

  afterAll(async () => {
    const pool = new pg.Pool({ connectionString: DB_URL });
    await pool.query(
      "DELETE FROM goal_report_delivery_v2 WHERE period_start = $1",
      [GOAL_REPORT_DAY],
    );
    await pool.query(
      `DELETE FROM goal_weekly_report_brief_v1
       WHERE source_report_id IN (
         SELECT id FROM goal_weekly_report_v2 WHERE period_start = $1
       )`,
      [GOAL_REPORT_DAY],
    );
    await pool.query(
      "DELETE FROM goal_weekly_report_v2 WHERE period_start = $1",
      [GOAL_REPORT_DAY],
    );
    await pool.query("DELETE FROM goal_link WHERE id = $1", [
      "integration-goal-link",
    ]);
    await pool.query(
      "DELETE FROM goal_weekly_delivery WHERE report_id IN (SELECT id FROM goal_weekly_report WHERE period_start = $1)",
      [GOAL_REPORT_DAY],
    );
    await pool.query("DELETE FROM goal_weekly_report WHERE period_start = $1", [
      GOAL_REPORT_DAY,
    ]);
    await pool.end();
    await app.close();
    await closeDb();
  });

  it("дневник сохраняет полный текст, повтор создания идемпотентен даже при гонке", async () => {
    const requestId = crypto.randomUUID();
    const text = "  Первая строка\n\nВторая строка  ";
    const attempts = await Promise.all([
      store.addJournal("2997-09-16", text, "web", requestId),
      store.addJournal("2997-09-16", text, "web", requestId),
    ]);
    const first = attempts.at(0);
    const second = attempts.at(1);
    assert(first !== undefined && second !== undefined);
    try {
      expect(first.id).toBe(second.id);
      expect(first.text).toBe(text);
      const separate = await store.addJournal(
        "2997-09-16",
        "Отдельная запись",
        "web",
      );
      try {
        const edited = await store.updateJournal(
          first.id,
          "2997-09-15",
          "Исправленная запись",
        );
        expect(edited?.day).toBe("2997-09-15");
        expect(edited?.text).toBe("Исправленная запись");
        const replay = await store.addJournal(
          "2997-09-16",
          text,
          "web",
          requestId,
        );
        expect(replay.id).toBe(first.id);
        expect(replay.text).toBe("Исправленная запись");
        expect(replay.day).toBe("2997-09-15");
        const previousDay = await store.journalOn("2997-09-16");
        expect(previousDay.some((entry) => entry.id === first.id)).toBe(false);
        expect(previousDay.some((entry) => entry.id === separate.id)).toBe(
          true,
        );
        await expect(store.deleteJournal(first.id)).resolves.toBe(true);
        await expect(
          store.updateJournal(first.id, "2997-09-15", "не воскреснет"),
        ).resolves.toBeNull();
      } finally {
        await store.deleteJournal(separate.id);
      }
    } finally {
      await store.deleteJournal(first.id);
    }
  });

  it("засев создаёт пять ролей ментора и проект-приёмник", async () => {
    const roles = await store.roles();
    expect(roles).toHaveLength(5);
    expect(roles.map((r) => r.slot)).toStrictEqual([1, 2, 3, 4, 5]);

    // Приёмник обязан существовать и быть системным: разбору речи некуда складывать задачу
    // без проекта, а в списке он должен уходить вниз.
    const projects = await store.projects();
    const inbox = projects.find((p) => p.name === MISC_PROJECT);
    expect(inbox?.system).toBe(true);
  });

  it("без cookie сессии API закрыт", async () => {
    const res = await app.inject({ method: "GET", url: "/api/snapshot" });
    expect(res.statusCode).toBe(401);
  });

  it("создаёт проект, спринт и задачу через HTTP", async () => {
    const project = await post("/api/projects", {
      name: `Нетворкинг ${today}`,
      note: "проект из интеграционного теста",
    });
    projectId = asId(project);

    const sprint = await post("/api/sprints", {
      projectId,
      startsOn: weekStart(today),
      endsOn: weekEnd(today),
      title: "Текущая неделя",
    });
    sprintId = asId(sprint);

    const task = await post("/api/tasks", {
      projectId,
      sprintId,
      title: "Написать Ване",
    });
    taskId = asId(task);

    const stored = await store.task(taskId);
    expect(stored?.title).toBe("Написать Ване");
    expect(stored?.sprintId).toBe(sprintId);
    expect(stored?.status).toBe("backlog");
  });

  it("различает «поле не передано» и «поле очищено»", async () => {
    await patch(`/api/tasks/${taskId}`, { plannedFor: tomorrow });
    expect((await store.task(taskId))?.plannedFor).toBe(tomorrow);

    // Патч без `plannedFor` не должен его трогать — иначе любое редактирование заголовка
    // молча сбрасывало бы план на завтра.
    await patch(`/api/tasks/${taskId}`, { title: "Написать Ване про Китай" });
    const kept = await store.task(taskId);
    expect(kept?.plannedFor).toBe(tomorrow);
    expect(kept?.title).toBe("Написать Ване про Китай");

    // Явный `null` — снимает отметку.
    await patch(`/api/tasks/${taskId}`, { plannedFor: null });
    expect((await store.task(taskId))?.plannedFor).toBeNull();
  });

  it("хранит цель проекта и время её достижения", async () => {
    const goal = await post("/api/goals", {
      projectId,
      period: "year",
      startsOn: `${today.slice(0, 4)}-01-01`,
      description: "Вырастить продукт",
      completionCriterion: "Достичь целевой выручки",
    });
    goalId = asId(goal);

    const active = await store.goal(goalId);
    expect(active).toMatchObject({
      projectId,
      period: "year",
      status: "active",
      doneAt: null,
    });

    await patch(`/api/goals/${goalId}`, { status: "done" });
    const done = await store.goal(goalId);
    expect(done?.status).toBe("done");
    expect(done?.doneAt).not.toBeNull();
  });

  it("закрытие задачи проставляет время закрытия, возврат — снимает", async () => {
    await patch(`/api/tasks/${taskId}`, { status: "done" });
    const done = await store.task(taskId);
    expect(done?.status).toBe("done");
    expect(done?.doneAt).not.toBeNull();

    await patch(`/api/tasks/${taskId}`, { status: "doing" });
    const back = await store.task(taskId);
    expect(back?.status).toBe("doing");
    expect(back?.doneAt).toBeNull();
  });

  it("лог задачи пополняется и попадает в снапшот", async () => {
    await post(`/api/tasks/${taskId}/logs`, {
      text: "Написал, ждёт ответа до пятницы",
    });

    const res = await app.inject({
      method: "GET",
      url: "/api/snapshot",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      result: {
        logs: { taskId: string; text: string }[];
        today: string;
        tomorrow: string;
      };
    }>();
    expect(body.result.today).toBe(today);
    expect(body.result.tomorrow).toBe(tomorrow);
    expect(
      body.result.logs.some(
        (log) => log.taskId === taskId && log.text.startsWith("Написал"),
      ),
    ).toBe(true);
  });

  it("старые входы ИИ закрыты и не меняют задачи", async () => {
    const before = await store.tasks();
    for (const url of [
      "/api/roles",
      "/api/prompts",
      "/api/capture",
      "/api/capture/old/apply",
      "/api/goal-reports",
      "/api/public/goal-reports",
      "/api/goal-links/old",
      "/api/public/goal-links/old",
    ]) {
      for (const method of ["GET", "POST", "PATCH"] as const) {
        const response = await app.inject({
          method,
          url,
          headers: { cookie },
          ...(method === "GET"
            ? {}
            : {
                payload: {
                  text: "новая задача",
                  kind: "weekly",
                  decision: "confirmed",
                },
              }),
        });
        expect(response.statusCode).toBe(410);
      }
    }
    const reports = await app.inject({
      method: "GET",
      url: "/api/reports",
      headers: { cookie },
    });
    expect(reports.json()).toStrictEqual({ ok: true, result: [] });
    const build = await app.inject({
      method: "POST",
      url: "/api/reports",
      headers: { cookie },
      payload: { kind: "weekly" },
    });
    expect(build.statusCode).toBe(410);
    await expect(store.tasks()).resolves.toStrictEqual(before);
  });

  it("идущий спринт находится по дате", async () => {
    const current = await store.currentSprint(projectId, today);
    expect(current?.id).toBe(sprintId);
    // Неделей раньше спринта ещё не было.
    await expect(
      store.currentSprint(projectId, addDays(today, -14)),
    ).resolves.toBeNull();
  });

  it("прогон планировщика занимается ровно один раз за день", async () => {
    await expect(store.claimJob("morning", JOB_DAY)).resolves.toBe(true);
    await expect(store.claimJob("morning", JOB_DAY)).resolves.toBe(false);
    // Другой вид прогона за тот же день — независим.
    await expect(store.claimJob("weekly", JOB_DAY)).resolves.toBe(true);
  });

  it("сохраняет первый недельный снимок навсегда и отдельно повторяет доставку", async () => {
    const first = goalReport();
    const saved = await store.saveGoalWeeklyReport(
      first,
      { marker: "first" },
      "test-v1",
    );
    const repeated = await store.saveGoalWeeklyReport(
      { ...first, id: "another", headline: "поздняя пересборка" },
      { marker: "second" },
      "test-v2",
    );
    expect(repeated).toStrictEqual(saved);
    expect(repeated.id).toBe(first.id);
    expect(repeated.headline).toBe(first.headline);
    const monthly = await store.saveGoalWeeklyReport(
      { ...first, id: "monthly", horizon: "month" },
      { marker: "month" },
      "test-v2",
    );
    expect(monthly.id).toBe("monthly");

    const brief = {
      sourceReportId: first.id,
      generatedAt: "2998-12-28T18:01:00.000Z",
      outcome: "Нужно снять одно ограничение.",
      moves: [
        {
          action: "Получить ответ",
          doneWhen: "Ответ зафиксирован",
          why: "Он снимает ограничение",
          goalIds: ["g1"],
          certainty: "inference" as const,
          sourceRefs: ["g1"],
        },
      ],
      risk: null,
      stopDoing: null,
      generation: "complete" as const,
      generationNote: "",
    };
    const savedBrief = await store.saveGoalActionBrief(
      brief,
      "test-brief-v1",
      "test-prompt-v1",
    );
    const repeatedBrief = await store.saveGoalActionBrief(
      { ...brief, outcome: "Поздняя пересборка" },
      "test-brief-v1",
      "test-prompt-v2",
    );
    expect(repeatedBrief).toStrictEqual(savedBrief);
    await expect(
      store.goalActionBrief(first.id, "test-brief-v1"),
    ).resolves.toStrictEqual(savedBrief);

    const fallbackBrief = {
      ...brief,
      outcome: "Временный запасной план",
      generation: "fallback" as const,
    };
    await store.saveGoalActionBrief(
      fallbackBrief,
      "test-upgrade-v1",
      "test-prompt-v1",
    );
    const upgradedBrief = await store.saveGoalActionBrief(
      brief,
      "test-upgrade-v1",
      "test-prompt-v1",
    );
    expect(upgradedBrief.generation).toBe("complete");
    await expect(
      store.saveGoalActionBrief(
        fallbackBrief,
        "test-upgrade-v1",
        "test-prompt-v1",
      ),
    ).resolves.toStrictEqual(upgradedBrief);

    await store.ensureGoalReportDelivery(first.periodStart, [
      first.id,
      monthly.id,
    ]);
    await expect(
      store.claimGoalReportDelivery(
        first.periodStart,
        "2999-01-01T00:10:00.000Z",
      ),
    ).resolves.toBe(true);
    await expect(
      store.claimGoalReportDelivery(
        first.periodStart,
        "2999-01-01T00:11:00.000Z",
      ),
    ).resolves.toBe(false);
    await store.failGoalReportDelivery(first.periodStart, "временный отказ");
    await expect(
      store.claimGoalReportDelivery(
        first.periodStart,
        "2999-01-01T00:12:00.000Z",
      ),
    ).resolves.toBe(true);
    await store.completeGoalReportDelivery(first.periodStart, 42);
    await expect(
      store.claimGoalReportDelivery(
        first.periodStart,
        "2999-01-01T00:13:00.000Z",
      ),
    ).resolves.toBe(false);
  });

  it("хранит предложение связи отдельно от последовательных решений владельца", async () => {
    await store.saveGoalLinkProposals([
      {
        id: "integration-goal-link",
        kind: "task-goal",
        sourceId: taskId,
        sourceLabel: "Интеграционная задача",
        targetGoalId: goalId,
        targetGoalLabel: "Интеграционная цель",
        reason: "задача даёт проверяемое свидетельство по критерию цели",
        evidence: "связь предложена недельным анализом",
        certainty: "hypothesis",
        sourceRefs: [taskId, goalId],
      },
    ]);
    expect(
      (await store.goalLinks()).find(
        (link) => link.id === "integration-goal-link",
      ),
    ).toMatchObject({ decision: "suggested", decidedAt: null });

    await expect(
      store.decideGoalLink("integration-goal-link", "confirmed"),
    ).resolves.toMatchObject({ decision: "confirmed" });
    await expect(
      store.decideGoalLink("integration-goal-link", "rejected"),
    ).resolves.toMatchObject({ decision: "rejected" });
  });

  it("пинок по напоминанию уходит раз на слот, а ответ гасит остальные слоты дня", async () => {
    await expect(
      store.claimRemindPing(taskId, JOB_DAY, "morning"),
    ).resolves.toBe(true);
    // Повторный тик в ту же минуту не должен слать второе сообщение про то же дело.
    await expect(
      store.claimRemindPing(taskId, JOB_DAY, "morning"),
    ).resolves.toBe(false);
    await store.setRemindPingMessage(taskId, JOB_DAY, "morning", 4321);

    await expect(store.answeredReminders(JOB_DAY)).resolves.toStrictEqual(
      new Set(),
    );

    // Ответ возвращает сообщения, с которых надо снять кнопки, — их могло накопиться три.
    await expect(
      store.answerRemindPings(taskId, JOB_DAY, "undone"),
    ).resolves.toStrictEqual([4321]);
    await expect(store.answeredReminders(JOB_DAY)).resolves.toStrictEqual(
      new Set([taskId]),
    );
    // Второе нажатие: `null` — ответ уже записан, переигрывать закрытие задачи нельзя.
    await expect(
      store.answerRemindPings(taskId, JOB_DAY, "done"),
    ).resolves.toBeNull();
  });

  it("правка записи лога меняет текст, но не время и не источник", async () => {
    const log = await store.addLog(taskId, "надиктовал наспех", "telegram");
    const edited = await store.updateLog(log.id, "переписал руками");
    // `at` определяет, в отчёт какого дня попадёт запись, а `source` — каким каналом она
    // пришла. Правка опечатки не должна менять ни то, ни другое.
    expect(edited).toMatchObject({
      text: "переписал руками",
      at: log.at,
      source: "telegram",
    });
    await store.deleteLog(log.id);
  });

  it("основная роль ровно одна: назначение новой снимает флаг с прежней", async () => {
    const first = await store.setPrimaryRole(1);
    expect(first?.primary).toBe(true);

    const second = await store.setPrimaryRole(4);
    expect(second?.primary).toBe(true);
    const primaries = (await store.roles()).filter((r) => r.primary);
    expect(primaries).toHaveLength(1);
    expect(primaries.at(0)?.slot).toBe(4);

    // Возвращаем как было: набор ролей общий для всей базы, и следующий тест не должен
    // получить чужой выбор.
    await store.setPrimaryRole(1);
  });

  it("повторная сверка с CRM не меняет id людей и не считает их новыми", async () => {
    const ivan = {
      key: "tg:vanya",
      fallbackKey: "name:иван петров",
      name: "Иван Петров",
      telegram: "@vanya",
      birthday: "05-13",
      note: "",
    };
    const first = await store.upsertContacts([ivan]);
    expect(first.added).toHaveLength(1);
    const id = first.added.at(0)?.id;

    const second = await store.upsertContacts([ivan]);
    expect(second.added).toStrictEqual([]);
    expect(second.total).toBe(1);
    const stored = (await store.contacts()).find((c) => c.key === ivan.key);
    expect(stored?.id).toBe(id);

    // Появился ник у известного человека — предпочтительный ключ сменился, но это тот же
    // человек: находим его по запасному ключу и перевешиваем ключ, а не заводим второго.
    const third = await store.upsertContacts([
      {
        key: "name:пётр сидоров",
        fallbackKey: "name:пётр сидоров",
        name: "Пётр Сидоров",
        telegram: "",
        birthday: null,
        note: "",
      },
    ]);
    expect(third.added).toHaveLength(1);
    const fourth = await store.upsertContacts([
      {
        key: "tg:petya",
        fallbackKey: "name:пётр сидоров",
        name: "Пётр Сидоров",
        telegram: "@petya",
        birthday: null,
        note: "",
      },
    ]);
    expect(fourth.added).toStrictEqual([]);
    // Прежний ключ НЕ считается исчезнувшим: человек никуда не делся, у него сменился ключ.
    // Иначе вызывающий погасил бы его правило-поздравление, а завести новое было бы некому —
    // в `added` он уже не попадёт. Это молча потерянный день рождения.
    expect(fourth.removed).toStrictEqual([]);
    expect(
      (await store.contacts()).filter((c) => c.name === "Пётр Сидоров"),
    ).toHaveLength(1);

    // Пустое чтение не вычищает зеркало: скорее это отказ Google, чем опустевшая CRM.
    const empty = await store.upsertContacts([]);
    expect(empty.total).toBe(0);
    expect((await store.contacts()).length).toBeGreaterThan(0);
  });

  it("вхождения правила не задваиваются при повторной материализации", async () => {
    const rule = await store.createRecurrence({
      projectId,
      title: "Полить цветы",
      freq: "weekly",
      startsOn: today,
    });
    const first = await materializeOne(rule, today);
    expect(first).toBeGreaterThan(0);
    // Идемпотентность живёт в БД (уникальный индекс), а не в памяти прогона.
    await expect(materializeOne(rule, today)).resolves.toBe(0);

    const days = await store.occurrenceDays(rule.id);
    expect(days.size).toBe(first);

    // Закрытое вхождение — история, а не расписание: снятие будущих его не трогает.
    const [firstDay] = [...days].sort();
    const made = (await store.tasks()).filter(
      (t) => t.recurrenceId === rule.id,
    );
    const closing = made.find((t) => t.occurrenceOn === firstDay);
    // Инвариант уже доказан выше (вхождений завели больше нуля), поэтому здесь `assert`,
    // а не условный no-op: пропустить закрытие молча — значит проверить не то.
    assert(closing !== undefined, "первое вхождение правила не заведено");
    await store.updateTask(closing.id, { status: "done" });
    await store.dropFutureOccurrences(rule.id, today);
    const left = (await store.tasks()).filter(
      (t) => t.recurrenceId === rule.id,
    );
    expect(left).toHaveLength(1);
    expect(left.at(0)?.status).toBe("done");

    await store.deleteRecurrence(rule.id);
  });

  it("контекст проекта хранится с телом, а в список тело не попадает", async () => {
    const item = await store.addProjectContext({
      projectId,
      kind: "file",
      name: "бриф.md",
      text: "всё про продукт",
    });
    expect(item.chars).toBe("всё про продукт".length);

    const listed = (await store.projectContexts()).find(
      (c) => c.id === item.id,
    );
    expect(listed).toBeDefined();
    expect(listed).not.toHaveProperty("text");

    await expect(store.contextBody(item.id)).resolves.toMatchObject({
      text: "всё про продукт",
    });
    // В промпт уходят только включённые.
    await store.setContextEnabled(item.id, false);
    const off = await store.contextBodies([projectId]);
    expect(off.some((b) => b.name === "бриф.md")).toBe(false);

    await store.setContextEnabled(item.id, true);
    const on = await store.contextBodies([projectId]);
    expect(on.some((b) => b.name === "бриф.md")).toBe(true);
  });

  it("восстанавливает правки и удаления строго на момент среза", async () => {
    const beforeEdit = await store.task(taskId);
    assert(beforeEdit !== null);
    const editCutoff = new Date().toISOString();
    await new Promise<void>(function nextMillisecond(resolve) {
      setTimeout(resolve, 5);
    });
    await store.updateTask(taskId, { title: "заголовок после среза" });

    const editedState = await store.goalReportStateAt(editCutoff);
    expect(editedState.tasks.find((task) => task.id === taskId)?.title).toBe(
      beforeEdit.title,
    );

    const disposable = await store.createTask({
      projectId,
      title: "удаляемая задача",
      status: "backlog",
      source: "web",
    });
    await new Promise<void>(function nextMillisecond(resolve) {
      setTimeout(resolve, 5);
    });
    const deleteCutoff = new Date().toISOString();
    await new Promise<void>(function nextMillisecond(resolve) {
      setTimeout(resolve, 5);
    });
    await store.deleteTask(disposable.id);

    const deletedState = await store.goalReportStateAt(deleteCutoff);
    expect(deletedState.tasks.some((task) => task.id === disposable.id)).toBe(
      true,
    );
    await expect(store.task(disposable.id)).resolves.toBeNull();
  });

  it("удаление проекта уносит его спринты и задачи", async () => {
    const res = await app.inject({
      method: "DELETE",
      url: `/api/projects/${projectId}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    await expect(store.task(taskId)).resolves.toBeNull();
    expect((await store.sprints()).some((s) => s.id === sprintId)).toBe(false);
  });

  // ── вспомогательное ──────────────────────────────────────────────────────────

  async function post(
    url: string,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    const res = await app.inject({
      method: "POST",
      url,
      headers: { cookie },
      payload: body,
    });
    expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
    return res.json<{ result: unknown }>().result;
  }

  async function patch(
    url: string,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    const res = await app.inject({
      method: "PATCH",
      url,
      headers: { cookie },
      payload: body,
    });
    expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
    return res.json<{ result: unknown }>().result;
  }

  /** Достаёт `id` из ответа API, не доверяя его форме на веру. */
  function asId(payload: unknown): string {
    if (
      payload !== null &&
      typeof payload === "object" &&
      "id" in payload &&
      typeof payload.id === "string"
    ) {
      return payload.id;
    }
    throw new Error(`ответ без строкового id: ${JSON.stringify(payload)}`);
  }

  function goalReport(): GoalWeeklyReport {
    return {
      id: "integration-goal-report",
      horizon: "year",
      periodStart: GOAL_REPORT_DAY,
      periodEnd: "2998-12-27",
      cutoffAt: "2998-12-27T21:00:00.000Z",
      generatedAt: "2998-12-28T05:00:00.000Z",
      historyFrom: null,
      headline: "первый неизменяемый снимок",
      sources: [],
      generation: "complete",
      generationNote: "",
      overview: {
        weeklyOutcome: "первый неизменяемый снимок",
        nextFocus: "следующий фокус",
        confirmedProgress: [],
        risks: [],
        activityWithoutResult: [],
        conflicts: [],
        dependencies: [],
        changeVsPreviousWeek: "первый отчёт",
      },
      projects: [],
      goals: [],
      suggestedLinks: [],
    };
  }
});
