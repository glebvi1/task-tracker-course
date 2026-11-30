import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { addDays, moscowDay } from "#src/domain/time.ts";
import { closeDb, initDb, store } from "#src/server/db.ts";
import { seed } from "#src/server/seed.ts";

// Сквозной цикл пинков по напоминаниям на живом Postgres: три слота дня, кнопки, ответ и
// молчание следующих слотов. Телеграм подменён — проверяем логику доставки, а не сеть; всё
// остальное здесь настоящее, включая идемпотентность прогонов в базе.
//
// Гейт по `DATABASE_URL`, как и у `db.integration.test.ts`. Запуск с базой:
//   docker compose -f etc/docker-compose.yml up -d
//   DATABASE_URL=postgres://tracker:tracker@localhost:5437/tracker \
//     node ../../node_modules/vitest/vitest.mjs run --no-file-parallelism reminders.integration
// eslint-disable-next-line n/no-process-env -- гейт интеграционного теста: без БД пропускаем
const DB_URL = process.env.DATABASE_URL;

/** Что «ушло в Телеграм»: текст и кнопки под ним. */
const sent: { text: string; data: string[] }[] = [];
let nextMessageId = 0;

// Из `api.ts` прогон пинков берёт ровно одну функцию, поэтому подмена минимальная: всё
// остальное из этого модуля здесь не вызывается, и заглушки ему не нужны.
vi.mock(import("#src/server/telegram/api.ts"), function stub() {
  return {
    sendMessage(
      text: string,
      options?: { keyboard?: readonly (readonly { data: string }[])[] },
    ) {
      nextMessageId += 1;
      sent.push({
        data: (options?.keyboard ?? []).flat().map((button) => button.data),
        text,
      });
      return Promise.resolve({ ok: true as const, value: nextMessageId });
    },
  };
});

describe.skipIf(!DB_URL)("пинки по напоминаниям", () => {
  // День в будущем: прогоны отмечаются навсегда, и повторный запуск набора на той же базе
  // видел бы день уже занятым.
  const DAY = "2999-03-03";
  let projectId = "";

  /** Общее начало заголовков тестовых задач: по нему их находят и по нему же убирают. */
  const MARK = "ночная проверка пинков — ";

  async function sweep(): Promise<void> {
    const pool = new pg.Pool({ connectionString: DB_URL });
    await pool.query("DELETE FROM job_run WHERE day = $1", [DAY]);
    await pool.query("DELETE FROM remind_ping WHERE day = $1", [DAY]);
    // Задачи — по метке в заголовке, а не по `remind_on = DAY`: набор специально уводит
    // напоминания на завтра и снимает их вовсе, и такая задача чистку по дню пережила бы.
    await pool.query("DELETE FROM task WHERE title LIKE $1", [`${MARK}%`]);
    await pool.end();
  }

  beforeAll(async () => {
    await initDb();
    await seed();
    await sweep();
    // Проект-приёмник создаёт засев — напоминания складываются именно в него.
    const projects = await store.projects();
    projectId = projects.at(0)?.id ?? "";
  });

  afterAll(async () => {
    await sweep();
    await closeDb();
  });

  it("утром шлёт по сообщению на каждое напоминание, с кнопками", async () => {
    const jobs = await import("#src/server/schedule/jobs.ts");
    const first = await store.createTask({
      projectId,
      remindOn: DAY,
      source: "web",
      title: `${MARK}Продлить домен`,
    });
    const second = await store.createTask({
      projectId,
      remindOn: DAY,
      source: "web",
      title: `${MARK}Позвонить Никите`,
    });
    // Напоминание с явным временем: в 08:00 про звонок в 14:30 пинать бессмысленно.
    const later = await store.createTask({
      projectId,
      remindOn: DAY,
      remindTime: "14:30",
      source: "web",
      title: `${MARK}Забрать посылку`,
    });

    sent.length = 0;
    await jobs.runReminders(DAY, "morning");

    expect(sent).toHaveLength(2);
    expect(sent.map((m) => m.text).join("\n")).toContain("Продлить домен");
    expect(sent.map((m) => m.text).join("\n")).toContain("Позвонить Никите");
    expect(sent.map((m) => m.text).join("\n")).not.toContain("Забрать посылку");
    // У каждого сообщения свои две кнопки со ссылкой на своё дело.
    for (const message of sent) {
      expect(message.data).toHaveLength(2);
    }
    expect(sent.some((m) => m.data.includes(`rd:${DAY}:${first.id}`))).toBe(
      true,
    );
    expect(sent.some((m) => m.data.includes(`ru:${DAY}:${second.id}`))).toBe(
      true,
    );
    expect(later.remindTime).toBe("14:30");
  });

  it("повторный утренний прогон не шлёт ничего второй раз", async () => {
    const jobs = await import("#src/server/schedule/jobs.ts");
    sent.length = 0;
    await jobs.runReminders(DAY, "morning");
    expect(sent).toStrictEqual([]);
  });

  it("«не сделано» переносит напоминание на завтра и гасит кнопки", async () => {
    const remind = await import("#src/server/telegram/remind.ts");
    const open = await store.remindersOn(DAY);
    const domain = open.find((t) => t.title === `${MARK}Продлить домен`);
    expect(domain).toBeDefined();

    const applied = await remind.applyRemindAnswer({
      answer: "undone",
      day: DAY,
      taskId: domain?.id ?? "",
    });

    expect(applied?.text).toContain("Не сделано");
    // Сообщение утреннего пинка — то, с которого надо снять кнопки.
    expect(applied?.messages).toHaveLength(1);
    const moved = await store.task(domain?.id ?? "");
    expect(moved?.remindOn).toBe(addDays(moscowDay(), 1));
  });

  it("повторное нажатие не переигрывает ответ", async () => {
    const remind = await import("#src/server/telegram/remind.ts");
    const answered = await store.answeredReminders(DAY);
    const domain = (await store.tasks()).find(
      (t) => t.title === `${MARK}Продлить домен`,
    );
    expect(domain).toBeDefined();
    expect(answered.has(domain?.id ?? "")).toBe(true);

    // Кнопки на старом сообщении могли остаться живыми — «сделано» после «не сделано» не
    // должно закрыть задачу задним числом.
    const again = await remind.applyRemindAnswer({
      answer: "done",
      day: DAY,
      taskId: domain?.id ?? "",
    });

    expect(again?.messages).toStrictEqual([]);
    const untouched = await store.task(domain?.id ?? "");
    expect(untouched?.status).toBe("backlog");
  });

  it("дневной слот молчит по отвеченному и добирает дозревшее по времени", async () => {
    const jobs = await import("#src/server/schedule/jobs.ts");
    sent.length = 0;
    await jobs.runReminders(DAY, "day");

    const texts = sent.map((m) => m.text).join("\n");
    // «Продлить домен» отвечено утром и уехало на завтра — молчим по обеим причинам.
    expect(texts).not.toContain("Продлить домен");
    // «Позвонить Никите» осталось без ответа — пинаем второй раз.
    expect(texts).toContain("Позвонить Никите");
    // «Забрать посылку» назначено на 14:30 и к 15:00 дозрело.
    expect(texts).toContain("Забрать посылку");
  });

  it("«сделано» закрывает задачу", async () => {
    const remind = await import("#src/server/telegram/remind.ts");
    const open = await store.remindersOn(DAY);
    const call = open.find((t) => t.title === `${MARK}Позвонить Никите`);
    expect(call).toBeDefined();

    const applied = await remind.applyRemindAnswer({
      answer: "done",
      day: DAY,
      taskId: call?.id ?? "",
    });

    expect(applied?.text).toContain("Сделано");
    // Пинков по нему было два — гасим кнопки на обоих.
    expect(applied?.messages).toHaveLength(2);
    const closed = await store.task(call?.id ?? "");
    expect(closed?.status).toBe("done");
    expect(closed?.doneAt).not.toBeNull();
  });

  it("вечерний слот дёргает только то, что осталось без ответа", async () => {
    const jobs = await import("#src/server/schedule/jobs.ts");
    sent.length = 0;
    await jobs.runReminders(DAY, "evening");

    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain("Забрать посылку");
  });

  // Сообщение висит в чате с живыми кнопками, а судьбу дела тем временем решают в вебе. Веб —
  // источник правды: кнопка вчерашнего пинка не должна переписывать `doneAt` (задача уехала бы
  // в чужой день отчёта), воскрешать убитую или возвращать снятое напоминание.
  it("не переписывает состояние, решённое в вебе", async () => {
    const remind = await import("#src/server/telegram/remind.ts");

    const closed = await store.createTask({
      projectId,
      remindOn: DAY,
      source: "web",
      title: `${MARK}Закрыто из веба`,
    });
    await store.updateTask(closed.id, {
      doneAt: "2026-01-01T00:00:00.000Z",
      status: "done",
    });
    await store.claimRemindPing(closed.id, DAY, "morning");
    const onClosed = await remind.applyRemindAnswer({
      answer: "done",
      day: DAY,
      taskId: closed.id,
    });
    expect(onClosed?.text).toContain("Сделано");
    // Метка закрытия осталась прежней — иначе задача переехала бы в сегодняшний отчёт.
    await expect(store.task(closed.id)).resolves.toMatchObject({
      doneAt: "2026-01-01T00:00:00.000Z",
    });

    const killed = await store.createTask({
      projectId,
      remindOn: DAY,
      source: "web",
      title: `${MARK}Убито из веба`,
    });
    await store.updateTask(killed.id, { status: "killed" });
    await store.claimRemindPing(killed.id, DAY, "morning");
    const onKilled = await remind.applyRemindAnswer({
      answer: "done",
      day: DAY,
      taskId: killed.id,
    });
    expect(onKilled?.text).toContain("Убрано");
    await expect(store.task(killed.id)).resolves.toMatchObject({
      status: "killed",
    });

    const dropped = await store.createTask({
      projectId,
      remindOn: DAY,
      source: "web",
      title: `${MARK}Напоминание снято из веба`,
    });
    await store.updateTask(dropped.id, { remindOn: null });
    await store.claimRemindPing(dropped.id, DAY, "morning");
    const onDropped = await remind.applyRemindAnswer({
      answer: "undone",
      day: DAY,
      taskId: dropped.id,
    });
    expect(onDropped?.text).toContain("Напоминание снято");
    await expect(store.task(dropped.id)).resolves.toMatchObject({
      remindOn: null,
    });
  });
});
