import type { FastifyInstance, FastifyRequest } from "fastify";
import * as v from "valibot";

import type { Capture } from "#src/domain/model.ts";
import { moscowDay } from "#src/domain/time.ts";
import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { store } from "#src/server/db.ts";
import {
  applyDraft,
  contextCapture,
  draftFromText,
} from "#src/server/mentor/capture.ts";
import { errorText } from "#src/server/result.ts";
import { runEvening } from "#src/server/schedule/jobs.ts";

// Разбор надиктованного (или напечатанного) потока: текст → карточка «вот что я понял» →
// подтверждение. Ничего не применяется молча — модель может ошибиться в проекте или разбить
// поток не там, поэтому между разбором и записью всегда стоит явный шаг пользователя.

const CreateBody = v.object({
  text: v.pipe(v.string(), v.trim(), v.minLength(1)),
});

const Params = v.object({
  id: v.pipe(v.string(), v.trim(), v.minLength(1)),
});

export function registerCaptureRoutes(app: FastifyInstance): void {
  app.post("/api/capture", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(CreateBody, req.body);

    // Неподтверждённая свежая карточка — контекст для разбора: следующая реплика обычно правит
    // её («нет, второе в другой проект»), а не начинает всё заново. Забытую карточку
    // `contextCapture` закрывает, чтобы она не перехватывала новую диктовку.
    const previous = await contextCapture();
    const draft = await draftFromText(body.text, previous);
    if (!draft.ok) {
      console.error("не удалось разобрать текст:", draft.error);
      throw new HttpError(
        502,
        "не удалось разобрать текст, попробуйте ещё раз",
      );
    }

    const capture = await store.createCapture(body.text, draft.value);
    // Прежняя карточка учтена в новом черновике целиком, поэтому дальше она только мешает:
    // оставшись в `pending`, она перехватила бы следующую диктовку — в том числе из бота —
    // как правку себя. Бот на своём пути переписывает ту же карточку, здесь — закрываем.
    if (previous !== null) {
      await store.updateCapture(previous.id, { status: "cancelled" });
    }
    return reply.send({ ok: true, result: capture });
  });

  app.post("/api/capture/:id/apply", async (req, reply) => {
    await requireAuth(req);
    const capture = await pendingCapture(req);
    const applied = await applyDraft(capture.draft, "web");
    await store.updateCapture(capture.id, { status: "applied" });

    // Вечерний отчёт приходит по факту записи о дне, а не по расписанию, и канал записи роли
    // не играет: надиктованный в вебе дневник обязан работать так же, как из бота. Не ждём —
    // сборка ходит в модель, а ответ на применение нужен сразу; повтора не будет из-за
    // `claimJob` внутри `runEvening`.
    const diary = capture.draft.intents.some(function journal(intent) {
      return intent.kind === "journal";
    });
    if (diary) {
      void runEvening(moscowDay()).catch(function failed(e: unknown) {
        console.error("вечерний отчёт не собрался:", errorText(e));
      });
    }
    return reply.send({ ok: true, result: { applied } });
  });

  app.post("/api/capture/:id/cancel", async (req, reply) => {
    await requireAuth(req);
    const capture = await pendingCapture(req);
    await store.updateCapture(capture.id, { status: "cancelled" });
    return reply.send({ ok: true, result: null });
  });
}

/**
 * Карточка по `:id`, ещё ждущая решения. Уже применённая или отменённая — конфликт, а не
 * повторное применение: иначе двойной клик завёл бы задачи дважды.
 */
async function pendingCapture(req: FastifyRequest): Promise<Capture> {
  const { id } = v.parse(Params, req.params);
  const capture = await store.capture(id);
  if (!capture) {
    throw new HttpError(404, "карточка не найдена");
  }
  if (capture.status !== "pending") {
    throw new HttpError(409, "карточка уже обработана");
  }
  return capture;
}
