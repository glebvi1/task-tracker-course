import { describe, expect, it } from "vitest";

import { fileName } from "./context.ts";

// Имена файлов агент получает списком путей в задании и цитирует их дословно, а строит их
// код из имён проектов и приложенных файлов — то есть из текста, который пишет человек.

describe(fileName, () => {
  it("делает из имени материала читаемый путь", () => {
    expect(fileName("Гироскоп", 0)).toBe("1-гироскоп.md");
    expect(fileName("Финансы, 2026г.xlsx", 1)).toBe("2-финансы-2026г-xlsx.md");
  });

  it("нумерует, чтобы схлопнутые имена не совпали", () => {
    // «Проект A» и «Проект/A» после схлопывания дают одну основу — разводит их номер.
    expect(fileName("Проект A", 0)).not.toBe(fileName("Проект/A", 1));
  });

  it("не выпускает путь за пределы директории прогона", () => {
    // Имя проекта человек пишет сам, и оно доезжает до `path.join` — обход должен быть
    // невозможен по построению, а не по дисциплине вызывающего.
    for (const evil of [
      "../../.env",
      "..\\..\\server.txt",
      "/etc/passwd",
      "....//....//api.txt",
    ]) {
      const name = fileName(evil, 0);
      expect(name).not.toContain("/");
      expect(name).not.toContain("\\");
      expect(name).not.toContain("..");
      expect(name.startsWith("1-")).toBe(true);
    }
  });

  it("имя из одних знаков препинания не даёт пустого пути", () => {
    expect(fileName("///", 4)).toBe("5-материал.md");
    expect(fileName("   ", 0)).toBe("1-материал.md");
  });
});
