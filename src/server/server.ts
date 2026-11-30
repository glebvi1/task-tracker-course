import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import * as v from "valibot";

import { registerContextRoutes } from "#src/server/api/context.ts";
import { registerGoalRoutes } from "#src/server/api/goals.ts";
import { registerJournalRoutes } from "#src/server/api/journal.ts";
import { registerOwnerRoutes } from "#src/server/api/owner.ts";
import { registerProjectRoutes } from "#src/server/api/projects.ts";
import { registerRecurrenceRoutes } from "#src/server/api/recurrences.ts";
import { registerRoutineRoutes } from "#src/server/api/routines.ts";
import { registerSnapshotRoutes } from "#src/server/api/snapshot.ts";
import { registerSprintRoutes } from "#src/server/api/sprints.ts";
import { registerTaskRoutes } from "#src/server/api/tasks.ts";
import { registerVoiceRoutes } from "#src/server/api/voice.ts";
import {
  registerWikiCommandHook,
  registerWikiRoutes,
} from "#src/server/api/wiki.ts";
import { HttpError, slideSession } from "#src/server/auth/guard.ts";
import { registerAuthRoutes } from "#src/server/auth/routes.ts";
import { config } from "#src/server/config.ts";
import { healthSnapshot, readinessSnapshot } from "#src/server/health.ts";
import { registerListenRoutes } from "#src/server/listen/routes.ts";
import { registerTrackerMcp } from "#src/server/mcp/server.ts";

// HTTP-слой трекера. Ответ всегда в одном конверте: `{ ok: true, result }` либо
// `{ ok: false, detail }` — клиент разворачивает `result` у границы и не разбирает форматы
// по эндпоинтам. Исключение одно, осознанное: `/api/voice/transcribe` отвечает плоско.

/** Голосовое сообщение с микрофона: минута речи в webm — сотни килобайт, 20 МБ с запасом. */
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;

export function buildServer(): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024 });

  app.register(cookie);
  app.register(multipart, {
    limits: { fileSize: MAX_AUDIO_BYTES, files: 1 },
  });
  // После `cookie`: Fastify применяет хуки в порядке регистрации, и к этому моменту
  // `req.cookies` уже разобраны.
  app.addHook("onRequest", slideSession);
  // Старые клиенты и capability-ссылки не должны запускать сохранённый код ИИ.
  app.addHook("onRequest", async (req, reply) => {
    const path = new URL(req.url, "http://tracker.local").pathname;
    const disabled = [
      "/api/capture",
      "/api/roles",
      "/api/prompts",
      "/api/goal-reports",
      "/api/goal-report",
      "/api/goal-links",
      "/api/public/goal-reports",
      "/api/public/goal-links",
    ];
    if (
      disabled.some(
        (prefix) => path === prefix || path.startsWith(prefix + "/"),
      ) ||
      (path === "/api/reports" && req.method !== "GET")
    ) {
      return reply.code(410).send({ ok: false, detail: "ИИ отключён" });
    }
    if (path === "/api/reports" && req.method === "GET") {
      return reply.send({ ok: true, result: [] });
    }
  });

  // Терпимый к пустому телу JSON-парсер: POST без тела (`/api/auth/logout`, `/api/capture/:id/apply`)
  // иначе валится встроенным парсером с «Unsupported Media Type» / «empty JSON body».
  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (_req, body, done) => {
      const raw = typeof body === "string" ? body : "";
      if (raw.trim() === "") {
        done(null, undefined);
        return;
      }
      try {
        done(null, JSON.parse(raw));
      } catch (e: unknown) {
        done(e instanceof Error ? e : new Error(String(e)), undefined);
      }
    },
  );

  app.get("/api/health", async (_req, reply) => {
    const health = await healthSnapshot();
    return reply.code(health.core.ok ? 200 : 503).send(health);
  });
  app.get("/api/ready", async (_req, reply) => {
    const ready = await readinessSnapshot();
    return reply.code(ready.ok ? 200 : 503).send(ready);
  });

  registerWikiCommandHook(app);
  registerAuthRoutes(app);
  registerSnapshotRoutes(app);
  registerProjectRoutes(app);
  registerGoalRoutes(app);
  registerSprintRoutes(app);
  registerTaskRoutes(app);
  registerRecurrenceRoutes(app);
  registerRoutineRoutes(app);
  registerContextRoutes(app);
  registerOwnerRoutes(app);
  registerJournalRoutes(app);
  registerVoiceRoutes(app);
  registerListenRoutes(app);
  registerWikiRoutes(app);
  registerTrackerMcp(app);

  // Единый формат ошибок: валидация входа → 400; ожидаемые `HttpError` → их код; прочее → 500.
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof v.ValiError) {
      // `.message` у ValiError — читаемая сводка первого нарушения; в `issues` не лезем (там `any`).
      return reply.code(400).send({ ok: false, detail: err.message });
    }
    if (err instanceof HttpError) {
      return reply.code(err.status).send({ ok: false, detail: err.message });
    }
    // Логгер Fastify выключен — пишем неожиданное в консоль, иначе оно исчезает бесследно.
    console.error("необработанная ошибка запроса:", err);
    return reply.code(500).send({ ok: false, detail: "внутренняя ошибка" });
  });

  return app;
}

export async function startServer(): Promise<FastifyInstance> {
  const app = buildServer();
  await app.listen({ port: config.port, host: "127.0.0.1" });
  return app;
}
