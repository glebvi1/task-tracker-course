import * as v from "valibot";

import { config } from "#src/server/config.ts";
import { err, ok, type Result } from "#src/server/result.ts";

const GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const TIMEOUT_MS = 45_000;
const ReplySchema = v.object({ text: v.string() });

export async function groq(
  bytes: Buffer,
  contentType: string,
): Promise<Result<string>> {
  if (config.groqApiKey === "") {
    return err("Groq не настроен");
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Ограничиваем и чтение тела ответа. Даже провайдер, игнорирующий отмену, не задержит fallback.
  const timeout = new Promise<Result<string>>(function deadline(resolve) {
    timer = setTimeout(function expired() {
      controller.abort();
      resolve(err("Groq не ответил за 45 секунд"));
    }, TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      request(bytes, contentType, controller.signal),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function request(
  bytes: Buffer,
  contentType: string,
  signal: AbortSignal,
): Promise<Result<string>> {
  const form = new FormData();
  form.set(
    "file",
    new Blob([new Uint8Array(bytes)], { type: contentType }),
    filename(contentType),
  );
  form.set("model", "whisper-large-v3");
  form.set("language", "ru");
  form.set("response_format", "json");
  form.set("temperature", "0");
  try {
    const response = await fetch(GROQ_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.groqApiKey}` },
      body: form,
      signal,
    });
    if (!response.ok) {
      return err(`Groq HTTP ${String(response.status)}`);
    }
    const body: unknown = await response.json();
    const reply = v.safeParse(ReplySchema, body);
    if (!reply.success || reply.output.text.trim() === "") {
      return err("Groq вернул пустую или непонятную расшифровку");
    }
    return ok(reply.output.text.trim());
  } catch {
    return err("Groq: сеть или превышено время ожидания");
  }
}

function filename(contentType: string): string {
  const mime = contentType.split(";")[0];
  switch (mime) {
    case "audio/ogg":
      return "voice.ogg";
    case "audio/wav":
    case "audio/x-wav":
      return "voice.wav";
    case "audio/mpeg":
      return "voice.mp3";
    case "audio/mp4":
      return "voice.m4a";
    case "audio/flac":
      return "voice.flac";
    default:
      return "voice.webm";
  }
}
