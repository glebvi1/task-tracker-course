import { describe, expect, it } from "vitest";

import type { MentorRole } from "#src/domain/model.ts";

import { chooseRole } from "./roles.ts";

// Бросок приходит аргументом, поэтому правило выбора проверяется прямо, а не наблюдением за
// тем, что чаще выпадает: доля основной роли — это обещание пользователю, а не статистика.

describe(chooseRole, () => {
  it("без готовых ролей писать некому", () => {
    expect(chooseRole([], 0.5)).toBeNull();
  });

  it("выключенные и безголосые роли не участвуют", () => {
    const roles = [
      role({ slot: 1, name: "Выключенный", enabled: false }),
      role({ slot: 2, name: "Без плашки", persona: "  " }),
      role({ slot: 3, name: "Живой" }),
    ];
    expect(chooseRole(roles, 0)?.name).toBe("Живой");
    expect(chooseRole(roles, 0.99)?.name).toBe("Живой");
  });

  it("основная роль забирает две трети бросков", () => {
    const roles = [
      role({ slot: 1, name: "Джуффин", primary: true }),
      role({ slot: 2, name: "Тренер" }),
      role({ slot: 3, name: "Аналитик" }),
    ];
    expect(chooseRole(roles, 0)?.name).toBe("Джуффин");
    expect(chooseRole(roles, 0.66)?.name).toBe("Джуффин");
    expect(chooseRole(roles, 0.67)?.name).not.toBe("Джуффин");
    expect(chooseRole(roles, 0.99)?.name).not.toBe("Джуффин");
  });

  it("остаток броска покрывает всех прочих, а не только первого", () => {
    const roles = [
      role({ slot: 1, name: "Джуффин", primary: true }),
      role({ slot: 2, name: "Тренер" }),
      role({ slot: 3, name: "Аналитик" }),
    ];
    // Хвост [2/3, 1) растягивается обратно на весь отрезок: иначе последняя роль в списке
    // не выпадала бы никогда.
    const tail = [0.7, 0.8, 0.9, 0.99].map(
      (roll) => chooseRole(roles, roll)?.name,
    );
    expect(new Set(tail)).toStrictEqual(new Set(["Тренер", "Аналитик"]));
  });

  it("единственная готовая роль основная — доля не значит ничего, делить не с кем", () => {
    const roles = [
      role({ slot: 1, name: "Джуффин", primary: true }),
      role({ slot: 2, name: "Тренер", enabled: false }),
    ];
    expect(chooseRole(roles, 0.99)?.name).toBe("Джуффин");
  });

  it("основная выключена — выбор равновероятный среди оставшихся", () => {
    const roles = [
      role({ slot: 1, name: "Джуффин", primary: true, enabled: false }),
      role({ slot: 2, name: "Тренер" }),
      role({ slot: 3, name: "Аналитик" }),
    ];
    expect(chooseRole(roles, 0.1)?.name).toBe("Тренер");
    expect(chooseRole(roles, 0.9)?.name).toBe("Аналитик");
  });

  it("бросок у самой границы отрезка не выходит за пределы списка", () => {
    const roles = [
      role({ slot: 1, name: "Джуффин", primary: true }),
      role({ slot: 2, name: "Тренер" }),
    ];
    expect(chooseRole(roles, 0.999_999_9)).not.toBeNull();
  });
});

function role(patch: Partial<MentorRole> & { slot: number }): MentorRole {
  return {
    id: `role-${String(patch.slot)}`,
    name: "Роль",
    persona: "Ты — наставник.",
    enabled: true,
    primary: false,
    ...patch,
  };
}
