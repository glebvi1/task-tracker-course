import type { FastifyInstance } from "fastify";

import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { transcribe, voiceConfigured } from "#src/server/voice/deepgram.ts";

// Голосовой ввод в вебе: аудио с микрофона → текст. Расшифровка отделена от разбора намеренно —
// её можно поправить руками до того, как из неё соберут карточку задач.
//
// Ответ `/api/voice/transcribe` плоский (`{ ok, text }`), без конверта `result`: так его читает
// клиент (`#src/api/client.ts`), потому что запрос идёт не через общий транспорт, а отдельным
// `fetch` с `FormData`.

export function registerVoiceRoutes(app: FastifyInstance): void {
  // Доступность голоса — чтобы веб не показывал микрофон вхолостую.
  app.get("/api/voice/config", async (req, reply) => {
    await requireAuth(req);
    return reply.send({ ok: true, result: { enabled: voiceConfigured() } });
  });

  app.post("/api/voice/transcribe", async (req, reply) => {
    await requireAuth(req);

    // Без ключа отвечаем 501, а не пустотой: клиент прячет микрофон, и причина видна в ответе.
    if (!voiceConfigured()) {
      throw new HttpError(501, "голосовой ввод не настроен");
    }

    const part = await req.file();
    if (!part) {
      throw new HttpError(400, "не передано аудио");
    }
    const bytes = await part.toBuffer();
    if (bytes.length === 0) {
      throw new HttpError(400, "пустая аудиозапись");
    }

    const text = await transcribe(bytes, part.mimetype || "audio/webm");
    // Тишина и шум — не сбой: повтор той же записи ничего не даст, и веб предлагает
    // переслушать её или удалить, а не «попробовать ещё раз».
    if (!text.ok && text.silent) {
      throw new HttpError(422, "Речь не распознана");
    }
    if (!text.ok) {
      console.error("не удалось распознать речь:", text.error);
      throw new HttpError(
        502,
        "не удалось распознать речь, попробуйте ещё раз",
      );
    }
    return reply.send({ ok: true, text: text.value });
  });
}
