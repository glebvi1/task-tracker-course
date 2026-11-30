import type { FastifyInstance, FastifyRequest } from "fastify";
import * as v from "valibot";

import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { config } from "#src/server/config.ts";
import { store } from "#src/server/db.ts";
import { promptCatalog } from "#src/server/mentor/scenario.ts";
import { knownKey, type PromptKey } from "#src/server/mentor/text.ts";

// Справочник промптов и правка их текстов — админка владельца.
//
// Правится ровно то, что является ИНСТРУКЦИЕЙ: как писать разбор, что считать задачей жанра,
// как разбирать речь. Данные — счёт, списки задач, календарь, каталог проектов — собирает код,
// и «править» их означало бы врать модели о состоянии системы. Поэтому ключей ровно шесть,
// они перечислены в `mentor/text.ts`, и чужой ключ отвергается, а не заводится молча.

const TextBody = v.object({
  // Потолок щедрый, но он есть: промпт уходит в каждый запрос, и мегабайт в нём — это
  // выжженное окно лимитов на ровном месте.
  text: v.pipe(v.string(), v.maxLength(50_000)),
});

const Params = v.object({
  key: v.pipe(v.string(), v.trim(), v.minLength(1)),
});

export function registerPromptRoutes(app: FastifyInstance): void {
  app.get("/api/prompts", async (req, reply) => {
    await requireAuth(req);
    const catalog = await promptCatalog(config.llm.model);
    return reply.send({ ok: true, result: catalog });
  });

  app.put("/api/prompts/:key", async (req, reply) => {
    await requireAuth(req);
    const key = promptKey(req);
    const body = v.parse(TextBody, req.body);

    // Пустой текст — это «вернуть исходный», а не «промпт без инструкции». Второе сделало бы
    // разбор бессмысленным, а очищают поле обычно как раз чтобы откатиться.
    const text = body.text.trim();
    if (text === "") {
      await store.dropPromptText(key);
    } else {
      await store.savePromptText(key, text);
    }
    return reply.send({
      ok: true,
      result: await promptCatalog(config.llm.model),
    });
  });

  app.delete("/api/prompts/:key", async (req, reply) => {
    await requireAuth(req);
    await store.dropPromptText(promptKey(req));
    return reply.send({
      ok: true,
      result: await promptCatalog(config.llm.model),
    });
  });
}

/** Ключ из адреса. Проверяется предикатом, а не приводится: он приходит снаружи. */
function promptKey(req: FastifyRequest): PromptKey {
  const { key } = v.parse(Params, req.params);
  if (!knownKey(key)) {
    throw new HttpError(404, `нет промпта «${key}»`);
  }
  return key;
}
