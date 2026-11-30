import { describe, expect, it } from "vitest";

import { oneLine } from "#src/server/mentor/context.ts";

import { allowedFile, contextFromFile, tableText } from "./ingest.ts";

describe(allowedFile, () => {
  it("пропускает только текст и markdown — по расширению, а не по mimetype", () => {
    expect(allowedFile("бриф.md")).toBe(true);
    expect(allowedFile("Интервью.TXT")).toBe(true);
    expect(allowedFile("смета.xlsx")).toBe(false);
    expect(allowedFile("скрипт.exe")).toBe(false);
  });
});

describe(contextFromFile, () => {
  it("снимает BOM и приводит переводы строк", () => {
    const parsed = contextFromFile(bytes("﻿первая\r\nвторая"), "note.md");
    expect(parsed.ok && parsed.value.text).toBe("первая\nвторая");
  });

  it("файл не в UTF-8 отвергается, а не превращается в мусор", () => {
    // 0xFF в начале — недопустимая последовательность UTF-8.
    const broken = new Uint8Array([0xff, 0xfe, 0x41]);
    const parsed = contextFromFile(broken, "note.txt");
    expect(parsed.ok).toBe(false);
  });

  it("чужое расширение не принимается даже с валидным текстом", () => {
    expect(contextFromFile(bytes("привет"), "смета.xlsx").ok).toBe(false);
  });
});

describe(tableText, () => {
  it("склеивает ячейки и выбрасывает пустые строки форматирования", () => {
    expect(
      tableText([
        ["Имя", "День рождения"],
        ["Иван", "13.05"],
        ["", ""],
        ["Пётр", "01.09"],
      ]),
    ).toBe("Имя · День рождения\nИван · 13.05\nПётр · 01.09");
  });
});

describe(oneLine, () => {
  it("схлопывает переносы: заметка идёт одной строкой каталога", () => {
    expect(oneLine("  о чём проект\n  и зачем  ")).toBe("о чём проект и зачем");
  });

  it("пустая заметка остаётся пустой, а не превращается в пробел", () => {
    expect(oneLine("   ")).toBe("");
  });

  // Обрезки быть не должно: заметку целиком читает и ментор, и разбор речи.
  it("длинную заметку не режет", () => {
    const long = "я".repeat(5000);
    expect(oneLine(long)).toBe(long);
  });
});

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}
