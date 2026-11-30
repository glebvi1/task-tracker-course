import { describe, expect, it } from "vitest";

import { onlyForTesting, openSheets, sheetOpened } from "./updates.ts";

const { mayApply } = onlyForTesting;

describe(mayApply, () => {
  const launching = {
    requested: false,
    interacted: false,
    elapsed: 1000,
    busy: false,
    editing: false,
    online: true,
    visible: true,
  };

  it("автоматически применяет обновление при запуске до первого взаимодействия", () => {
    expect(mayApply(launching)).toBe(true);
  });

  it("после начала работы требует явного нажатия обновления", () => {
    expect(mayApply({ ...launching, interacted: true })).toBe(false);
    expect(mayApply({ ...launching, interacted: true, requested: true })).toBe(
      true,
    );
    expect(mayApply({ ...launching, elapsed: 21_000 })).toBe(false);
  });

  it.each(["busy", "editing"])(
    "не прерывает %s даже при явном запросе",
    (field) => {
      expect(mayApply({ ...launching, requested: true, [field]: true })).toBe(
        false,
      );
    },
  );

  it("не обновляет скрытую страницу или страницу без сети", () => {
    expect(mayApply({ ...launching, visible: false, requested: true })).toBe(
      false,
    );
    expect(mayApply({ ...launching, online: false, requested: true })).toBe(
      false,
    );
  });

  it("после окончания записи и сохранения текста продолжает отложенный запрос", () => {
    const pending = {
      ...launching,
      requested: true,
      interacted: true,
      elapsed: 800_000,
    };
    expect(mayApply({ ...pending, busy: true })).toBe(false);
    expect(mayApply({ ...pending, editing: true })).toBe(false);
    expect(mayApply(pending)).toBe(true);
  });
});

describe(sheetOpened, () => {
  it("каждый редактор закрывается только один раз и не снимает чужую защиту", () => {
    const first = sheetOpened();
    const second = sheetOpened();
    expect(openSheets.get()).toBe(2);
    first();
    first();
    expect(openSheets.get()).toBe(1);
    second();
    expect(openSheets.get()).toBe(0);
  });
});
