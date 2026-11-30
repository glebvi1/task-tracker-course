import type { FastifyInstance, FastifyRequest } from "fastify";
import * as v from "valibot";

import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import {
  contextFromFile,
  contextFromSheet,
} from "#src/server/context/ingest.ts";
import { store } from "#src/server/db.ts";

// Контекст проекта: приложенные файлы и подключённые гугл-таблицы.
//
// Список едет в снапшоте (без тел), поэтому GET здесь только на одно тело — для просмотра.
// Таблица материализуется в текст при подключении, а не читается в момент сборки отчёта:
// отказ Google не должен молча обрезать разбор ментора.

const SheetBody = v.object({
  url: v.pipe(v.string(), v.trim(), v.minLength(1)),
});

const EnabledBody = v.object({
  enabled: v.boolean(),
});

const Params = v.object({
  id: v.pipe(v.string(), v.trim(), v.minLength(1)),
});

export function registerContextRoutes(app: FastifyInstance): void {
  app.post("/api/projects/:id/context/file", async (req, reply) => {
    await requireAuth(req);
    const projectId = pathId(req);
    await assertProject(projectId);

    // Своего потолка на размер здесь нет: материал должен доезжать до модели целиком.
    // Остаётся только общий предел мультипарта из `server.ts` — он про то, чтобы запрос не
    // съел память процесса, а не про то, сколько текста человеку можно приложить.
    const part = await req.file();
    if (part === undefined) {
      throw new HttpError(400, "файл не приложен");
    }
    const bytes = await part.toBuffer();
    // `truncated` взводится, когда файл упёрся в предел мультипарта: молча положить огрызок
    // хуже отказа — человек считал бы, что материал приложен целиком.
    if (part.file.truncated) {
      throw new HttpError(
        413,
        "файл слишком большой — процесс его не поднимет",
      );
    }

    const parsed = contextFromFile(bytes, part.filename);
    if (!parsed.ok) {
      throw new HttpError(400, parsed.error);
    }
    const item = await store.addProjectContext({
      projectId,
      kind: "file",
      name: parsed.value.name,
      text: parsed.value.text,
    });
    return reply.send({ ok: true, result: item });
  });

  app.post("/api/projects/:id/context/sheet", async (req, reply) => {
    await requireAuth(req);
    const projectId = pathId(req);
    await assertProject(projectId);
    const body = v.parse(SheetBody, req.body);

    const parsed = await contextFromSheet(body.url);
    if (!parsed.ok) {
      throw new HttpError(400, parsed.error);
    }
    const item = await store.addProjectContext({
      projectId,
      kind: "sheet",
      name: parsed.value.name,
      text: parsed.value.text,
      sourceUrl: parsed.value.sourceUrl,
    });
    return reply.send({ ok: true, result: item });
  });

  app.get("/api/context/:id", async (req, reply) => {
    await requireAuth(req);
    const body = await store.contextBody(pathId(req));
    if (!body) {
      throw new HttpError(404, "материал не найден");
    }
    return reply.send({ ok: true, result: body });
  });

  app.patch("/api/context/:id", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(EnabledBody, req.body);
    const item = await store.setContextEnabled(pathId(req), body.enabled);
    if (!item) {
      throw new HttpError(404, "материал не найден");
    }
    return reply.send({ ok: true, result: item });
  });

  app.delete("/api/context/:id", async (req, reply) => {
    await requireAuth(req);
    const id = pathId(req);
    if (!(await store.contextBody(id))) {
      throw new HttpError(404, "материал не найден");
    }
    await store.deleteProjectContext(id);
    return reply.send({ ok: true, result: null });
  });
}

async function assertProject(id: string): Promise<void> {
  const projects = await store.projects();
  if (!projects.some((p) => p.id === id)) {
    throw new HttpError(404, "проект не найден");
  }
}

function pathId(req: FastifyRequest): string {
  return v.parse(Params, req.params).id;
}
