import multipart from "@fastify/multipart";
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireAuth, wikiAuthorized } from "#src/server/auth/guard.ts";

import { registerWikiCommandHook } from "./wiki.ts";

const state = vi.hoisted(() => ({
  commands: new Map<string, { fingerprint: string; response: unknown }>(),
  writes: 0,
  revision: "7",
}));
vi.mock(import("#src/server/config.ts"), () => ({
  config: {
    wikiApiToken: "test-wiki-token-with-at-least-32-characters",
    authSecret: "test-secret-with-at-least-32-characters",
  } as never,
}));
vi.mock(import("#src/server/wiki-db.ts"), () => ({
  wikiTransaction: <T>(action: () => Promise<T>) => action(),
  wikiQuery: vi.fn<
    (sql: string, args: unknown[]) => Promise<{ rows: unknown[] }>
  >(async (sql: string, args: unknown[]) => {
    await Promise.resolve();
    if (sql.startsWith("SELECT * FROM wiki_command")) {
      return {
        rows: state.commands.has(String(args[0]))
          ? [state.commands.get(String(args[0]))]
          : [],
      };
    }
    if (sql.startsWith("INSERT INTO wiki_command")) {
      state.commands.set(String(args[0]), {
        fingerprint: String(args[1]),
        response: JSON.parse(String(args[2])),
      });
      return { rows: [] };
    }
    if (sql.startsWith("SELECT COALESCE(MAX")) {
      return { rows: [{ revision: state.revision }] };
    }
    throw new Error(`неожиданный запрос ${sql}`);
  }) as never,
}));

describe(registerWikiCommandHook, () => {
  beforeEach(() => {
    state.commands.clear();
    state.writes = 0;
    state.revision = "7";
  });

  it("повтор создания возвращает сохранённый ответ без повторной записи", async () => {
    const app = harness();
    const request = {
      method: "POST" as const,
      url: "/api/tasks",
      headers: headers(),
      payload: { title: "задача" },
    };
    const first = await app.inject(request);
    const second = await app.inject(request);
    expect(first.statusCode).toBe(200);
    expect(second.json()).toStrictEqual(first.json());
    expect(state.writes).toBe(1);
    await app.close();
  });

  it("повторный ключ с другим телом получает конфликт", async () => {
    const app = harness();
    await app.inject({
      method: "POST",
      url: "/api/tasks",
      headers: headers(),
      payload: { title: "первая" },
    });
    const second = await app.inject({
      method: "POST",
      url: "/api/tasks",
      headers: headers(),
      payload: { title: "вторая" },
    });
    expect(second.statusCode).toBe(409);
    expect(state.writes).toBe(1);
    await app.close();
  });

  it("устаревшая правка и правка без версии не вызывают обработчик", async () => {
    const app = harness();
    const missing = await app.inject({
      method: "PATCH",
      url: "/api/tasks/t1",
      headers: headers(),
      payload: { title: "правка" },
    });
    const stale = await app.inject({
      method: "PATCH",
      url: "/api/tasks/t1",
      headers: { ...headers(), "if-match": '"6"' },
      payload: { title: "правка" },
    });
    expect(missing.statusCode).toBe(428);
    expect(stale.statusCode).toBe(412);
    expect(state.writes).toBe(0);
    await app.close();
  });

  it("повтор успешной правки проверяет receipt до новой версии", async () => {
    const app = harness();
    const request = {
      method: "PATCH" as const,
      url: "/api/tasks/t1",
      headers: { ...headers(), "if-match": '"7"' },
      payload: { title: "правка" },
    };
    expect((await app.inject(request)).statusCode).toBe(200);
    state.revision = "8";
    expect((await app.inject(request)).statusCode).toBe(200);
    expect(state.writes).toBe(1);
    await app.close();
  });

  it("токен обязателен и сравнивается целиком", () => {
    expect(wikiAuthorized(undefined)).toBe(false);
    expect(wikiAuthorized("Bearer wrong")).toBe(false);
    expect(wikiAuthorized(headers().authorization)).toBe(true);
    expect(wikiAuthorized(headers().authorization + "x")).toBe(false);
  });

  it("query string не обходит защиту задачи и подтверждения плана", async () => {
    const app = harness();
    const task = await app.inject({
      method: "PATCH",
      url: "/api/tasks/t1?x=1",
      headers: headers(),
      payload: { title: "правка" },
    });
    expect(task.statusCode).toBe(428);
    const plan = await app.inject({
      method: "POST",
      url: "/api/plans/week/confirm?x=1",
      headers: headers(),
      payload: { week: "2026-10-26", taskIds: [] },
    });
    expect(plan.statusCode).toBe(428);
    expect(state.writes).toBe(0);
    await app.close();
  });

  it("мутация без ключа идемпотентности не вызывает обработчик", async () => {
    const app = harness();
    const response = await app.inject({
      method: "POST",
      url: "/api/tasks",
      headers: { authorization: headers().authorization },
      payload: { title: "задача" },
    });
    expect(response.statusCode).toBe(400);
    expect(state.writes).toBe(0);
    await app.close();
  });
});

function headers() {
  return {
    authorization: "Bearer test-wiki-token-with-at-least-32-characters",
    "idempotency-key": "stable-key-1",
  };
}

function harness() {
  const app = Fastify();
  app.register(multipart);
  registerWikiCommandHook(app);
  for (const [method, url] of [
    ["POST", "/api/tasks"],
    ["PATCH", "/api/tasks/:id"],
    ["POST", "/api/plans/week/confirm"],
  ] as const) {
    app.route({
      method,
      url,
      handler: async function write(req, reply) {
        await requireAuth(req);
        state.writes++;
        return reply.send({
          ok: true,
          result: { id: "t1", writes: state.writes },
        });
      },
    });
  }
  app.setErrorHandler((error, _req, reply) => {
    const status =
      error instanceof Error &&
      "status" in error &&
      typeof error.status === "number"
        ? error.status
        : 500;
    return reply.code(status).send({ ok: false });
  });
  return app;
}
