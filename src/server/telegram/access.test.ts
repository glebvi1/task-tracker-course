import { describe, expect, it } from "vitest";

import { onlyForTesting } from "./bot.ts";

// Граница доступа бота. Единственное место, которое отделяет систему владельца от всех
// остальных, — значит, случаев тут должно быть больше, чем кажется нужным.

const { allowed } = onlyForTesting;

const OWNER = 6_035_779_284;
const CHAT = -5_138_452_534;
const ACCESS = { chatId: String(CHAT), ownerId: String(OWNER) };

describe(allowed, () => {
  it("пускает владельца в его чате", () => {
    expect(allowed({ chatId: CHAT, fromId: OWNER }, ACCESS)).toBe(true);
  });

  // Главное, ради чего эта проверка появилась: `TELEGRAM_CHAT_ID` указывает на группу, а позвать
  // в группу может любой её участник. Без проверки автора приглашённый заводил бы задачи, читал
  // отчёты и дневник и закрывал напоминания владельца.
  it("не пускает чужого, даже когда он пишет в тот самый чат", () => {
    expect(allowed({ chatId: CHAT, fromId: 111_222_333 }, ACCESS)).toBe(false);
  });

  it("не пускает владельца из чужого чата", () => {
    expect(allowed({ chatId: -1, fromId: OWNER }, ACCESS)).toBe(false);
  });

  it("не пускает чужого из чужого чата", () => {
    expect(allowed({ chatId: -1, fromId: 111_222_333 }, ACCESS)).toBe(false);
  });

  // У постов канала и служебных сообщений автора нет. Считать их владельцем нельзя.
  it("не пускает апдейт без автора", () => {
    expect(allowed({ chatId: CHAT }, ACCESS)).toBe(false);
  });

  it("сравнивает идентификатор целиком, а не по началу", () => {
    expect(allowed({ chatId: CHAT, fromId: 603_577_928 }, ACCESS)).toBe(false);
    expect(allowed({ chatId: CHAT, fromId: 60_357_792_840 }, ACCESS)).toBe(
      false,
    );
  });

  // Ненастроенный владелец — это «неизвестно кто хозяин», а не «хозяин кто угодно».
  it("без настроенного владельца не пускает никого", () => {
    const blank = { chatId: String(CHAT), ownerId: "" };
    expect(allowed({ chatId: CHAT, fromId: OWNER }, blank)).toBe(false);
    expect(allowed({ chatId: CHAT }, blank)).toBe(false);
  });

  // Пустая строка в окружении превратилась бы в `Number("") === 0`, а нулевой id валиден.
  it("нулевой автор не проходит за ненастроенного владельца", () => {
    expect(
      allowed(
        { chatId: CHAT, fromId: 0 },
        { chatId: String(CHAT), ownerId: "" },
      ),
    ).toBe(false);
  });
});
