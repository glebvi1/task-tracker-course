import { describe, expect, it } from "vitest";

import { projectColor, withAlpha } from "./project-color.ts";

describe(projectColor, () => {
  it("стабильно выбирает цвет по идентификатору", () => {
    expect(projectColor("79d8e8597e5b")).toBe("#f97316");
    expect(projectColor("79d8e8597e5b")).toBe(projectColor("79d8e8597e5b"));
  });

  it("раскладывает проекты по разнообразной палитре", () => {
    const colors = new Set(
      Array.from({ length: 256 }, (_, i) =>
        projectColor(`project-${String(i)}`),
      ),
    );

    expect(colors.size).toBe(16);
  });

  it("не выдаёт пользовательским проектам серые и слабонасыщенные оттенки", () => {
    const colors = Array.from({ length: 256 }, (_, i) =>
      projectColor(`project-${String(i)}`),
    );

    for (const color of colors) {
      const [red, green, blue] = rgb(color);
      const saturation =
        Math.max(red, green, blue) - Math.min(red, green, blue);
      expect(saturation).toBeGreaterThanOrEqual(80);
    }
  });

  it("оставляет служебные проекты серыми", () => {
    expect(projectColor("calendar", true)).toBe("#6b7180");
    expect(projectColor("misc", true)).toBe("#6b7180");
  });
});

describe(withAlpha, () => {
  it("добавляет прозрачность к выбранному цвету", () => {
    expect(withAlpha("#3b82f6", "33")).toBe("#3b82f633");
  });
});

function rgb(color: string): readonly [number, number, number] {
  expect(color).toMatch(/^#[0-9a-f]{6}$/);
  return [
    Number.parseInt(color.slice(1, 3), 16),
    Number.parseInt(color.slice(3, 5), 16),
    Number.parseInt(color.slice(5, 7), 16),
  ];
}
