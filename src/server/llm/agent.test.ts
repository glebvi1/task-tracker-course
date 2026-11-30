import { describe, expect, it } from "vitest";

import { onlyForTesting } from "./agent.ts";

const { outcome, responseInstruction, retryable } = onlyForTesting;

// Разбор ответа агента и решение «повторять или нет» — единственные две чистые функции в
// модуле, и обе решают, что человек увидит вместо разбора. Остальное — запуск процесса,
// его проверяет живой прогон.

describe(outcome, () => {
  it("достаёт текст разбора из конверта", () => {
    const reply = outcome(
      JSON.stringify({ is_error: false, result: "  день ушёл не туда  " }),
    );
    expect(reply.ok && reply.value).toBe("день ушёл не туда");
  });

  it("не путает ошибку агента с его ответом", () => {
    // `is_error` — единственный признак: по тексту одному «агент ответил» от «агент упал
    // в первой же реплике» не отличить, а упавший тоже кладёт что-то в `result`.
    const reply = outcome(
      JSON.stringify({ is_error: true, result: "Invalid setting source" }),
    );
    expect(reply.ok).toBe(false);
    expect(!reply.ok && reply.error).toContain("Invalid setting source");
  });

  it("пустой ответ — это отказ, а не пустой разбор", () => {
    const reply = outcome(
      JSON.stringify({
        is_error: false,
        result: "   ",
        stop_reason: "refusal",
      }),
    );
    expect(reply.ok).toBe(false);
    expect(!reply.ok && reply.error).toContain("refusal");
  });

  it("не-JSON на выходе называет себя, а не падает", () => {
    const reply = outcome("command not found: claude");
    expect(reply.ok).toBe(false);
    expect(!reply.ok && reply.error).toContain("не JSON");
  });
});

describe(retryable, () => {
  it("перегрузку провайдера переигрывает", () => {
    expect(retryable("агент вышел с кодом 1: HTTP 529 overloaded")).toBe(true);
    expect(retryable("агент вернул пустой ответ (нет)")).toBe(true);
  });

  it("таймаут НЕ переигрывает", () => {
    // Вторая попытка удвоила бы ожидание, а на нём висит и телеграм-бот, и кнопка в вебе.
    expect(retryable("агент не уложился в 300000 мс")).toBe(false);
  });

  it("протухший токен и отсутствующий бинарь не переигрывает", () => {
    expect(retryable("агент вышел с кодом 1: 401 unauthorized")).toBe(false);
    expect(retryable("не удалось запустить «claude»: ENOENT")).toBe(false);
  });
});

describe(responseInstruction, () => {
  it("передаёт строгую схему сохранённой ветке Claude", () => {
    const instruction = responseInstruction({
      type: "object",
      required: ["headline"],
    });

    expect(instruction).toContain("только один валидный JSON");
    expect(instruction).toContain('"required":["headline"]');
  });
});
