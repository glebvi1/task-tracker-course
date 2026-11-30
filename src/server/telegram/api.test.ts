import { describe, expect, it } from "vitest";

import { onlyForTesting } from "./api.ts";

const { updates } = onlyForTesting;

describe(updates, () => {
  it("нормализует текстовое сообщение", () => {
    expect(
      updates([
        {
          update_id: 10,
          message: {
            message_id: 5,
            chat: { id: -100_123, type: "supergroup" },
            text: "купить зубную щётку",
          },
        },
      ]),
    ).toStrictEqual([
      {
        updateId: 10,
        message: {
          chatId: -100_123,
          messageId: 5,
          text: "купить зубную щётку",
        },
      },
    ]);
  });

  // Автор — половина проверки доступа (`bot.ts::allowed`). Потеряется при разборе — бот
  // перестанет слушаться вообще никого, включая владельца.
  it("достаёт автора сообщения и нажатия", () => {
    expect(
      updates([
        {
          update_id: 11,
          message: {
            message_id: 6,
            chat: { id: -100_123, type: "supergroup" },
            from: { id: 6_035_779_284, first_name: "Глеб" },
            text: "привет",
          },
        },
        {
          update_id: 12,
          callback_query: {
            id: "q1",
            from: { id: 6_035_779_284, first_name: "Глеб" },
            data: "done:7",
            message: { message_id: 8, chat: { id: -100_123 } },
          },
        },
      ]),
    ).toStrictEqual([
      {
        updateId: 11,
        message: {
          chatId: -100_123,
          fromId: 6_035_779_284,
          messageId: 6,
          text: "привет",
        },
      },
      {
        updateId: 12,
        callback: {
          id: "q1",
          chatId: -100_123,
          fromId: 6_035_779_284,
          messageId: 8,
          data: "done:7",
        },
      },
    ]);
  });

  // У постов канала автора нет вовсе — разбор обязан это пережить, а не подставить чужой id.
  it("сообщение без автора разбирает без поля fromId", () => {
    expect(
      updates([
        {
          update_id: 13,
          message: {
            message_id: 9,
            chat: { id: -100_123, type: "channel" },
            text: "пост",
          },
        },
      ]),
    ).toStrictEqual([
      {
        updateId: 13,
        message: { chatId: -100_123, messageId: 9, text: "пост" },
      },
    ]);
  });

  it("берёт mime голосового из апдейта, а не угадывает", () => {
    const [update] = updates([
      {
        update_id: 11,
        message: {
          message_id: 6,
          chat: { id: -100_123 },
          voice: { file_id: "AwAC", mime_type: "audio/ogg", duration: 42 },
        },
      },
    ]);

    expect(update.message?.voice).toStrictEqual({
      fileId: "AwAC",
      mime: "audio/ogg",
      duration: 42,
    });
  });

  it("присланный аудиофайл читает как голосовое", () => {
    const [update] = updates([
      {
        update_id: 12,
        message: {
          message_id: 7,
          chat: { id: -100_123 },
          audio: { file_id: "BwAD", mime_type: "audio/mpeg" },
        },
      },
    ]);

    expect(update.message?.voice?.fileId).toBe("BwAD");
  });

  it("подпись к файлу считает текстом сообщения", () => {
    const [update] = updates([
      {
        update_id: 13,
        message: {
          message_id: 8,
          chat: { id: -100_123 },
          caption: "вот что вышло",
        },
      },
    ]);

    expect(update.message?.text).toBe("вот что вышло");
  });

  it("разбирает нажатие кнопки", () => {
    expect(
      updates([
        {
          update_id: 14,
          callback_query: {
            id: "q1",
            data: "a:9f1c2b",
            message: { message_id: 9, chat: { id: -100_123 } },
          },
        },
      ]),
    ).toStrictEqual([
      {
        updateId: 14,
        callback: {
          id: "q1",
          chatId: -100_123,
          messageId: 9,
          data: "a:9f1c2b",
        },
      },
    ]);
  });

  it("нажатие без данных или без сообщения отвечать некуда — пропускает", () => {
    const parsed = updates([
      { update_id: 15, callback_query: { id: "q2" } },
      {
        update_id: 16,
        callback_query: { id: "q3", data: "a:1", message: { chat: {} } },
      },
    ]);

    expect(parsed).toStrictEqual([{ updateId: 15 }]);
  });

  it("незнакомый тип апдейта не роняет разбор", () => {
    const parsed = updates([
      { update_id: 17, my_chat_member: { chat: { id: -1 } } },
      { nonsense: true },
      {
        update_id: 18,
        message: { message_id: 1, chat: { id: -1 }, text: "ок" },
      },
    ]);

    expect(parsed.map((update) => update.updateId)).toStrictEqual([17, 18]);
  });

  it("не массив — пустой список, а не падение", () => {
    expect(updates(null)).toStrictEqual([]);
    expect(updates({ ok: true })).toStrictEqual([]);
  });
});
