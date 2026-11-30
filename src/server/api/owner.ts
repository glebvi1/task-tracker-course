import type { FastifyInstance, FastifyRequest } from "fastify";
import * as v from "valibot";

import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { contextFromFile } from "#src/server/context/ingest.ts";
import { store } from "#src/server/db.ts";

// Общий контекст про владельца: заметка руками и приложенные файлы. То же, что контекст
// проекта, но без проекта — и потому в промпт уходит всегда, а не по затронутым.
//
// Гугл-таблиц здесь нет намеренно: таблица — это данные, которые меняются, и её место рядом
// с проектом, который за ними следит. Про себя человек пишет текстом и прикладывает файлы.

const NoteBody = v.object({
  // Потолок щедрый, но он есть: заметка едет в КАЖДОМ снапшоте, и мегабайт в ней превратил
  // бы открытие любого экрана в загрузку файла.
  text: v.pipe(v.string(), v.maxLength(100_000)),
});

const EnabledBody = v.object({
  enabled: v.boolean(),
});

const Params = v.object({
  id: v.pipe(v.string(), v.trim(), v.minLength(1)),
});

export function registerOwnerRoutes(app: FastifyInstance): void {
  app.put("/api/owner/note", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(NoteBody, req.body);
    const text = await store.saveOwnerNote(body.text);
    return reply.send({ ok: true, result: { text } });
  });

  app.post("/api/owner/context/file", async (req, reply) => {
    await requireAuth(req);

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
    const item = await store.addOwnerFile(parsed.value);
    return reply.send({ ok: true, result: item });
  });

  app.get("/api/owner/context/:id", async (req, reply) => {
    await requireAuth(req);
    const body = await store.ownerFileBody(pathId(req));
    if (!body) {
      throw new HttpError(404, "материал не найден");
    }
    return reply.send({ ok: true, result: body });
  });

  app.patch("/api/owner/context/:id", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(EnabledBody, req.body);
    const item = await store.setOwnerFileEnabled(pathId(req), body.enabled);
    if (!item) {
      throw new HttpError(404, "материал не найден");
    }
    return reply.send({ ok: true, result: item });
  });

  app.delete("/api/owner/context/:id", async (req, reply) => {
    await requireAuth(req);
    const id = pathId(req);
    if (!(await store.ownerFileBody(id))) {
      throw new HttpError(404, "материал не найден");
    }
    await store.deleteOwnerFile(id);
    return reply.send({ ok: true, result: null });
  });
}

function pathId(req: FastifyRequest): string {
  return v.parse(Params, req.params).id;
}
