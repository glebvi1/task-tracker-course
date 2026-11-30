import { describe, expect, it } from "vitest";

import {
  contactKeys,
  nextBirthday,
  parseBirthday,
  parseTelegram,
} from "./crm.ts";

describe(parseBirthday, () => {
  it("разбирает словесную запись — так заполнена колонка в CRM", () => {
    expect(parseBirthday("13 мая")).toBe("05-13");
    expect(parseBirthday("27 марта")).toBe("03-27");
    expect(parseBirthday("1 января")).toBe("01-01");
  });

  it("понимает именительный падеж и сокращение", () => {
    expect(parseBirthday("4 июль")).toBe("07-04");
    expect(parseBirthday("9 сент.")).toBe("09-09");
  });

  it("не путает март с маем", () => {
    expect(parseBirthday("2 марта")).toBe("03-02");
    expect(parseBirthday("2 мая")).toBe("05-02");
  });

  it("разбирает числовую запись, год отбрасывает", () => {
    expect(parseBirthday("13.05")).toBe("05-13");
    expect(parseBirthday("13.05.1990")).toBe("05-13");
    expect(parseBirthday("1.1.90")).toBe("01-01");
    expect(parseBirthday("13/05")).toBe("05-13");
    expect(parseBirthday("1990-05-13")).toBe("05-13");
  });

  it("прочерк и пустая ячейка — дня рождения нет", () => {
    expect(parseBirthday("-")).toBeNull();
    expect(parseBirthday("")).toBeNull();
    expect(parseBirthday("   ")).toBeNull();
    expect(parseBirthday("—")).toBeNull();
  });

  it("на мусор отвечает «нет», а не выдуманной датой", () => {
    expect(parseBirthday("не знаю")).toBeNull();
    expect(parseBirthday("зимой")).toBeNull();
    expect(parseBirthday("13 маягова")).toBeNull();
  });

  it("отвергает несуществующий день", () => {
    expect(parseBirthday("32 мая")).toBeNull();
    expect(parseBirthday("31 апреля")).toBeNull();
    expect(parseBirthday("13.13")).toBeNull();
    expect(parseBirthday("0 мая")).toBeNull();
  });

  it("29 февраля оставляет: года рождения в таблице нет, високосность не проверить", () => {
    expect(parseBirthday("29 февраля")).toBe("02-29");
    expect(parseBirthday("30 февраля")).toBeNull();
  });
});

describe(parseTelegram, () => {
  it("превращает ссылку в ник с собакой — по нему тыкают прямо в отчёте", () => {
    expect(parseTelegram("https://t.me/Nikolavaria")).toBe("@Nikolavaria");
    expect(parseTelegram("https://t.me/g0b1ean")).toBe("@g0b1ean");
    expect(parseTelegram("t.me/vasilykorol")).toBe("@vasilykorol");
  });

  it("отбрасывает хвост ссылки", () => {
    expect(parseTelegram("https://t.me/durov?start=1")).toBe("@durov");
    expect(parseTelegram("https://t.me/durov/")).toBe("@durov");
  });

  it("ссылку-приглашение по телефону оставляет ссылкой — ника в ней нет", () => {
    expect(parseTelegram("https://t.me/+79539999154")).toBe(
      "https://t.me/+79539999154",
    );
  });

  it("оставляет как есть уже готовый ник", () => {
    expect(parseTelegram("@durov")).toBe("@durov");
    expect(parseTelegram("durov")).toBe("@durov");
  });

  it("прочерк и пустая ячейка — ника нет", () => {
    expect(parseTelegram("-")).toBe("");
    expect(parseTelegram("")).toBe("");
  });

  it("на фразу вместо ника отвечает пустым — мусор с собакой хуже пустоты", () => {
    expect(parseTelegram("нет телеграма")).toBe("");
  });
});

describe(contactKeys, () => {
  it("ник в Телеграме — предпочтительный ключ: он переживает правку имени", () => {
    expect(contactKeys({ name: "Иван Петров", telegram: "@vanya" }).key).toBe(
      "tg:vanya",
    );
  });

  it("без ника опирается на нормализованное имя", () => {
    const keys = contactKeys({ name: "  Иван   ПЕТРОВ ", telegram: "" });
    expect(keys.key).toBe("name:иван петров");
    expect(keys.key).toBe(keys.fallbackKey);
  });

  it("ё и регистр не разводят одного человека на два ключа", () => {
    expect(contactKeys({ name: "Пётр Фёдоров", telegram: "" }).key).toBe(
      contactKeys({ name: "петр федоров", telegram: "" }).key,
    );
  });

  it("запасной ключ по имени есть всегда — им ловится появившийся ник", () => {
    const keys = contactKeys({ name: "Иван Петров", telegram: "@vanya" });
    expect(keys.fallbackKey).toBe("name:иван петров");
  });

  it("приглашение по номеру ником не считается: оно не переживает перевыпуск", () => {
    const keys = contactKeys({ name: "Иван", telegram: "t.me/+79531112233" });
    expect(keys.key).toBe("name:иван");
  });
});

describe(nextBirthday, () => {
  it("в этом году, если день ещё впереди", () => {
    expect(nextBirthday("12-31", "2026-07-26")).toBe("2026-12-31");
  });

  it("в следующем, если день уже прошёл", () => {
    expect(nextBirthday("01-15", "2026-07-26")).toBe("2027-01-15");
  });

  it("сегодняшний день рождения — сегодня, а не через год", () => {
    expect(nextBirthday("07-26", "2026-07-26")).toBe("2026-07-26");
  });
});
