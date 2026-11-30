import { createHash, timingSafeEqual } from "node:crypto";

import type { FastifyInstance } from "fastify";
import * as v from "valibot";

import type { SessionInfo } from "#src/domain/model.ts";
import { clearSession, setSession } from "#src/server/auth/guard.ts";
import { SESSION_COOKIE, verifySession } from "#src/server/auth/session.ts";
import { config } from "#src/server/config.ts";

// Вход в веб: один пароль на всю систему, учёток и регистрации нет. Сами роуты входа —
// единственные, кроме `/api/health`, что доступны без сессии: иначе войти было бы нечем,
// а `/api/auth/session` не смог бы честно ответить «не авторизован».

const LoginBody = v.object({
  password: v.pipe(v.string(), v.minLength(1)),
});

export function registerAuthRoutes(app: FastifyInstance): void {
  app.post("/api/auth/login", async (req, reply) => {
    const body = v.parse(LoginBody, req.body);
    if (!passwordMatches(body.password)) {
      return reply.code(401).send({ ok: false, detail: "неверный пароль" });
    }
    await setSession(reply);
    const session: SessionInfo = { authorized: true };
    return reply.send({ ok: true, result: session });
  });

  app.post("/api/auth/logout", (_req, reply) => {
    clearSession(reply);
    return reply.send({ ok: true, result: null });
  });

  // Восстановление состояния при перезагрузке вкладки: не 401, а флаг — «не авторизован»
  // здесь штатный ответ, а не ошибка.
  app.get("/api/auth/session", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    const session: SessionInfo = {
      authorized: token ? await verifySession(token) : false,
    };
    return reply.send({ ok: true, result: session });
  });
}

/**
 * Сравнение пароля за постоянное время. Сравниваем дайджесты, а не сами строки:
 * `timingSafeEqual` требует буферов одинаковой длины, а длина введённого пароля произвольна —
 * SHA-256 даёт фиксированные 32 байта и заодно не даёт утечь длине настоящего пароля.
 */
function passwordMatches(given: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(config.appPassword).digest();
  return timingSafeEqual(a, b);
}
