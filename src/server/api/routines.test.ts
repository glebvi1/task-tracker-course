import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HttpError } from "#src/server/auth/guard.ts";
import * as repository from "#src/server/routine.ts";

import { registerRoutineRoutes } from "./routines.ts";

vi.mock(import("#src/server/auth/guard.ts"), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    requireAuth: vi.fn<typeof original.requireAuth>(
      async function authorize(request) {
        await Promise.resolve();
        if (!request.headers.authorization) {
          throw new original.HttpError(401, "нужен вход");
        }
      },
    ),
  };
});
vi.mock(import("#src/server/db.ts"), () => ({
  store: { projects: () => Promise.resolve([{ id: "p" }]) } as never,
}));
vi.mock(import("#src/server/wiki-db.ts"), () => ({
  wikiTransaction: <T>(action: () => Promise<T>) => action(),
}));
vi.mock(import("#src/server/routine.ts"), () => ({
  routines: vi.fn<typeof repository.routines>(() =>
    Promise.resolve([
      {
        id: "r",
        projectId: "p",
        name: "ВР",
        archived: false,
        createdAt: "2026-10-26T00:00:00Z",
      },
    ]),
  ),
  routineCheck: vi.fn<typeof repository.routineCheck>((routineId, day) =>
    Promise.resolve({ id: `${routineId}:${day}`, routineId, day, done: false }),
  ),
  routineCheckRevision: vi.fn<typeof repository.routineCheckRevision>(() =>
    Promise.resolve('"0"'),
  ),
  createRoutine: vi.fn<typeof repository.createRoutine>(),
  updateRoutine: vi.fn<typeof repository.updateRoutine>(),
  setRoutineCheck: vi.fn<typeof repository.setRoutineCheck>(),
}));

describe(registerRoutineRoutes, () => {
  beforeEach(() => vi.clearAllMocks());

  it("без входа отметка недоступна", async () => {
    const response = await inject(
      "GET",
      "/api/routine-checks/r:2026-10-27",
      undefined,
      false,
    );
    expect(response.statusCode).toBe(401);
    expect(repository.routineCheck).not.toHaveBeenCalled();
  });

  it("нет отметки — false и начальная версия 0", async () => {
    const response = await inject("GET", "/api/routine-checks/r:2026-10-27");
    expect(response.statusCode).toBe(200);
    expect(response.headers.etag).toBe('"0"');
    expect(response.json()).toStrictEqual({
      ok: true,
      result: {
        id: "r:2026-10-27",
        routineId: "r",
        day: "2026-10-27",
        done: false,
      },
    });
  });

  it("невозможная дата отклоняется до записи", async () => {
    const response = await inject("PUT", "/api/routine-checks/r:2026-02-30", {
      routineId: "r",
      day: "2026-02-30",
      done: true,
    });
    expect(response.statusCode).toBe(400);
    expect(repository.setRoutineCheck).not.toHaveBeenCalled();
  });

  it("ключ не может адресовать другой день", async () => {
    const response = await inject("PUT", "/api/routine-checks/r:2026-10-27", {
      routineId: "r",
      day: "2026-10-28",
      done: true,
    });
    expect(response.statusCode).toBe(400);
    expect(repository.setRoutineCheck).not.toHaveBeenCalled();
  });

  it("создание в чужом проекте отклоняется", async () => {
    const response = await inject("POST", "/api/routines", {
      projectId: "missing",
      name: "ВР",
    });
    expect(response.statusCode).toBe(404);
    expect(repository.createRoutine).not.toHaveBeenCalled();
  });

  it("отметка передаёт явный false, а не переключение", async () => {
    vi.mocked(repository.setRoutineCheck).mockResolvedValue({
      id: "r:2026-10-27",
      routineId: "r",
      day: "2026-10-27",
      done: false,
    });
    const response = await inject("PUT", "/api/routine-checks/r:2026-10-27", {
      routineId: "r",
      day: "2026-10-27",
      done: false,
    });
    expect(response.statusCode).toBe(200);
    expect(repository.setRoutineCheck).toHaveBeenCalledExactlyOnceWith(
      "r",
      "2026-10-27",
      false,
    );
  });
});

async function inject(
  method: "GET" | "POST" | "PATCH" | "PUT",
  url: string,
  payload?: object,
  authorized = true,
) {
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) =>
    reply
      .code(error instanceof HttpError ? error.status : 400)
      .send({ ok: false }),
  );
  registerRoutineRoutes(app);
  try {
    return await app.inject({
      method,
      url,
      headers: authorized ? { authorization: "test" } : {},
      ...(payload ? { payload } : {}),
    });
  } finally {
    await app.close();
  }
}
