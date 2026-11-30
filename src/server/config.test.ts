import { describe, expect, it } from "vitest";

import { config, onlyForTesting } from "./config.ts";

const { llmProvider, time } = onlyForTesting;

describe(llmProvider, () => {
  it("выбирает Claude только явно", () => {
    expect(llmProvider("claude")).toBe("claude");
    expect(llmProvider(" CLAUDE ")).toBe("claude");
  });

  it("по умолчанию выбирает Codex", () => {
    expect(llmProvider("")).toBe("codex");
    expect(llmProvider("codex")).toBe("codex");
  });

  it("не маскирует опечатку другим провайдером", () => {
    expect(() => llmProvider("claud")).toThrow("неизвестный LLM_PROVIDER");
  });
});

describe(time, () => {
  it("принимает время дня и приводит его к `HH:MM`", () => {
    expect(time("12:00", "21:00")).toBe("12:00");
    expect(time("9:05", "21:00")).toBe("09:05");
  });

  it("не пускает дальше мусор: он стал бы `Invalid Date` в границе недельного среза", () => {
    expect(time("", "21:00")).toBe("21:00");
    expect(time("полдень", "21:00")).toBe("21:00");
    expect(time("24:00", "21:00")).toBe("21:00");
    expect(time("12:60", "21:00")).toBe("21:00");
  });
});

describe("config.schedule.weeklyAt", () => {
  it("по умолчанию собирает недельный анализ в воскресенье в полдень", () => {
    expect(config.schedule.weeklyAt).toBe("12:00");
  });
});

describe("config.llm.codex", () => {
  it("выбирает штатный npm-бинарь Codex для платформы", () => {
    expect(config.llm.codex.bin).toBe(
      process.platform === "win32" ? "codex.cmd" : "codex",
    );
  });
});
