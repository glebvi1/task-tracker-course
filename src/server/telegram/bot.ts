import type { Day } from "#src/domain/model.ts";
import { dayLabel, moscowDay } from "#src/domain/time.ts";
import { config } from "#src/server/config.ts";
import { store } from "#src/server/db.ts";
import { buildGoalActionBriefs } from "#src/server/goal-report/brief.ts";
import {
  buildGoalWeeklyReport,
  completedWeekStart,
} from "#src/server/goal-report/generate.ts";
import { sendGoalWeeklyReports } from "#src/server/goal-report/telegram.ts";
import {
  applyDraft,
  contextCapture,
  draftFromText,
} from "#src/server/mentor/capture.ts";
import { buildReport } from "#src/server/mentor/report.ts";
import { OWNER } from "#src/server/owner.ts";
import { err, errorText, ok, type Result } from "#src/server/result.ts";
import { dayPlan, runEvening } from "#src/server/schedule/jobs.ts";
import { transcribe, voiceConfigured } from "#src/server/voice/deepgram.ts";

import {
  answerCallback,
  botInfo,
  type CallbackQuery,
  downloadFile,
  editMessageText,
  getUpdates,
  type InlineKeyboard,
  type Message,
  sendMessage,
  telegramConfigured,
  type Update,
} from "./api.ts";
import {
  applyRemindAnswer,
  type RemindCallback,
  remindCallback,
} from "./remind.ts";
import {
  type DraftContext,
  escapeHtml,
  renderApplied,
  renderDraft,
  renderReport,
  renderTodayList,
} from "./render.ts";

// Long polling и роутинг апдейтов. Основной канал работы с системой: голосовое или текст →
// карточка «вот что я понял» → подтверждение → запись.
//
// Система однопользовательская, и бот выполняет команды ровно одного человека. Проверяются две
// вещи сразу — чат и автор (`allowed()` ниже): `TELEGRAM_CHAT_ID` пропускает в чат, но не в
// систему, потому что в группу можно позвать кого угодно.

const OFFSET_KEY = "telegram_offset";
const POLL_TIMEOUT_SECONDS = 50;

/** Сколько недавних `update_id` держим, чтобы повторная доставка не сработала дважды. */
const SEEN_LIMIT = 500;

/** Запускает бота и возвращает функцию остановки. */
export function startBot(): () => void {
  if (!telegramConfigured()) {
    console.warn(
      "телеграм-бот не запущен: нужны TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID и TELEGRAM_OWNER_ID",
    );
    return function stop() {
      // Останавливать нечего.
    };
  }

  const state = { running: true };
  void announce();
  void poll(state);

  return function stop() {
    state.running = false;
  };
}

async function announce(): Promise<void> {
  const me = await botInfo();
  if (!me.ok) {
    console.error("не удалось представиться Телеграму:", me.error);
    return;
  }
  console.log(`телеграм-бот @${me.value.username} на связи`);
  if (!me.value.canReadAllGroupMessages) {
    console.warn(
      "у бота включён privacy mode: в группе он видит только команды — отключи его в @BotFather",
    );
  }
}

async function poll(state: { running: boolean }): Promise<void> {
  let offset = await savedOffset();
  const seen = new Set<number>();

  while (state.running) {
    const batch = await getUpdates(offset, POLL_TIMEOUT_SECONDS);
    if (!batch.ok) {
      console.error("getUpdates:", batch.error);
      await pause(3000);
      continue;
    }

    for (const update of batch.value) {
      offset = Math.max(offset, update.updateId + 1);
      if (seen.has(update.updateId)) {
        continue;
      }
      remember(seen, update.updateId);

      // Отказ на одном апдейте не должен ронять цикл: бот молчащий хуже бота, ошибшегося раз.
      try {
        await handle(update);
      } catch (e: unknown) {
        console.error("апдейт не обработан:", errorText(e));
      }
      // Offset двигаем после обработки: пережить повтор проще, чем потерю надиктованной задачи.
      await store.setKv(OFFSET_KEY, String(offset));
    }
  }
}

async function handle(update: Update): Promise<void> {
  const { message, callback } = update;
  if (callback !== undefined) {
    if (allowed(callback, config.telegram)) {
      await onCallback(callback);
    }
    return;
  }
  if (message !== undefined && allowed(message, config.telegram)) {
    await onMessage(message);
  }
}

// ─── Сообщения ─────────────────────────────────────────────────────────────────

async function onMessage(message: Message): Promise<void> {
  const heard = await textOf(message);
  if (!heard.ok) {
    await sayPlain(heard.error);
    return;
  }

  const said = heard.value.trim();
  if (said === "") {
    return;
  }
  if (said.startsWith("/")) {
    await onCommand(said);
    return;
  }
  await onSpeech(said);
}

/** Голосовое → расшифровка, текст → он сам. Дальше оба пути неразличимы. */
async function textOf(message: Message): Promise<Result<string>> {
  const { voice } = message;
  if (voice === undefined) {
    return ok(message.text ?? "");
  }
  if (!voiceConfigured()) {
    return err(
      "голосовые пока не настроены — нет ключа Deepgram. Напиши текстом, я всё пойму.",
    );
  }

  const file = await downloadFile(voice.fileId);
  if (!file.ok) {
    console.error("голосовое не скачалось:", file.error);
    return err("не смог забрать голосовое из Телеграма, попробуй ещё раз");
  }

  // `mime_type` из апдейта точнее, чем угаданный по расширению файла.
  const said = await transcribe(
    file.value.bytes,
    voice.mime === "" ? file.value.mime : voice.mime,
    voice.duration > 0 ? voice.duration : undefined,
  );
  if (!said.ok) {
    console.error("расшифровка не удалась:", said.error);
    return err(
      "не разобрал голосовое, попробуй записать ещё раз или напиши текстом",
    );
  }
  if (said.value.trim() === "") {
    return err("в голосовом я ничего не расслышал");
  }
  return ok(said.value);
}

const HELP = [
  `<b>${OWNER}, я твой трекер.</b> Наговори голосовое или напиши текстом — разберу на задачи` +
    " и покажу карточку «вот что я понял». Подтвердишь — запишу.",
  "",
  "Понимаю: новую задачу в проект, «сделал такую-то», дописать в лог, отметить на завтра," +
    " напоминание на дату, событие со временем и вечерний дневник. Можно всё сразу одним потоком.",
  "",
  "Напоминание на день приходит отдельным сообщением с кнопками «сделано / не сделано»:" +
    " утром, а если не ответишь — днём и вечером. «Не сделано» переносит его на завтра.",
  "",
  "/today — что на сегодня",
  "/report — вечерний отчёт прямо сейчас",
  "/week — отчёт по целям за завершённую неделю",
  "/help — эта справка",
].join("\n");

async function onCommand(said: string): Promise<void> {
  // `/today@my_bot` в группе — тот же `/today`.
  const command = said.slice(0, wordEnd(said)).toLowerCase();
  switch (command) {
    case "/start":
    case "/help": {
      await say(HELP);
      return;
    }
    case "/today": {
      await say(renderTodayList(await dayPlan(moscowDay())));
      return;
    }
    case "/report": {
      // Явная просьба обходит идемпотентность прогонов: человек спросил — человек получил.
      await orderEveningReport(moscowDay());
      return;
    }
    case "/week": {
      orderGoalWeeklyReport(moscowDay());
      return;
    }
    default: {
      await sayPlain("не знаю такой команды. /help покажет, что я умею");
    }
  }
}

function wordEnd(said: string): number {
  const at = said.search(/[\s@]/);
  return at === -1 ? said.length : at;
}

/**
 * Заказ отчёта по команде. Сборка идёт В ФОНЕ, а не внутри обработки апдейта: разбор пишет
 * агент, это минуты, а цикл опроса строго последовательный — на `await` бот перестал бы
 * забирать апдейты вовсе. Надиктованная в этот момент голосовуха просто не разобралась бы,
 * а окно правки черновика успело бы истечь.
 *
 * Поэтому сначала расписка «собираю», потом сам отчёт отдельным сообщением.
 */
async function orderEveningReport(day: Day): Promise<void> {
  await sayPlain("собираю отчёт за день — это займёт минуту");
  void (async () => {
    try {
      await say(renderReport(await buildReport("evening", day)));
    } catch (e: unknown) {
      console.error("отчёт по команде не собрался:", errorText(e));
      await sayPlain("отчёт не собрался, загляни в логи");
    }
  })();
}

/** `/week` отвечает итоговым сообщением с отдельными ссылками непустых горизонтов. */
function orderGoalWeeklyReport(day: Day): void {
  void (async () => {
    try {
      const periodStart = completedWeekStart(day);
      const reports = await Promise.all([
        buildGoalWeeklyReport(periodStart, "year"),
        buildGoalWeeklyReport(periodStart, "month"),
      ]);
      await buildGoalActionBriefs(reports);
      const sent = await sendGoalWeeklyReports(reports);
      if (!sent.ok) {
        throw new Error(sent.error);
      }
    } catch (e: unknown) {
      console.error("отчёт по целям не собрался:", errorText(e));
      await sayPlain("отчёт по целям не собрался, загляни в логи");
    }
  })();
}

// ─── Карточка разбора ──────────────────────────────────────────────────────────

/**
 * Реплика при живой карточке — это правка к ней, а не новая мысль: человек говорит «нет, вторая
 * в другой проект», и ждёт, что исправится показанное, а не появится второй черновик.
 */
async function onSpeech(said: string): Promise<void> {
  const pending = await contextCapture();
  const draft = await draftFromText(said, pending);
  if (!draft.ok) {
    console.error("разбор речи не удался:", draft.error);
    await sayPlain(`не смог разобрать это на задачи: ${draft.error}`);
    return;
  }

  const card = renderDraft(draft.value, await draftContext());
  if (pending === null) {
    const capture = await store.createCapture(said, draft.value);
    await sendCard(capture.id, card);
    return;
  }

  await store.updateCapture(pending.id, { draft: draft.value });
  const { chatMessageId } = pending;
  if (chatMessageId !== null) {
    const edited = await editMessageText(chatMessageId, card, {
      keyboard: cardKeyboard(pending.id),
    });
    if (edited.ok) {
      return;
    }
    console.error("карточка не перерисовалась:", edited.error);
  }
  await sendCard(pending.id, card);
}

async function sendCard(captureId: string, card: string): Promise<void> {
  const sent = await sendMessage(card, { keyboard: cardKeyboard(captureId) });
  if (!sent.ok) {
    console.error("карточка не ушла:", sent.error);
    return;
  }
  await store.updateCapture(captureId, { chatMessageId: sent.value });
}

/** В кнопку кладём только ключ: `callback_data` — 64 байта, а кириллица в них по два. */
function cardKeyboard(captureId: string): InlineKeyboard {
  return [
    [
      { text: "Применить", data: `a:${captureId}` },
      { text: "Отменить", data: `x:${captureId}` },
    ],
  ];
}

async function draftContext(): Promise<DraftContext> {
  const [projects, tasks, sprints] = await Promise.all([
    store.projects(),
    store.openTasks(),
    store.sprints(),
  ]);
  return {
    today: moscowDay(),
    projectNames: new Map(
      projects.map(function pair(project) {
        return [project.id, project.name] as const;
      }),
    ),
    taskTitles: new Map(
      tasks.map(function pair(task) {
        return [task.id, task.title] as const;
      }),
    ),
    sprintTitles: new Map(
      sprints.map(function pair(sprint) {
        const span = `${dayLabel(sprint.startsOn)} — ${dayLabel(sprint.endsOn)}`;
        return [
          sprint.id,
          sprint.title === ""
            ? `спринт ${span}`
            : `спринт «${sprint.title}» ${span}`,
        ] as const;
      }),
    ),
  };
}

async function onCallback(callback: CallbackQuery): Promise<void> {
  // Первым делом гасим спиннер, иначе он крутится всё время разбора и применения.
  await answerCallback(callback.id);

  // Пинок по напоминанию — свой формат ключа и своя судьба; карточка разбора о нём не знает.
  const remind = remindCallback(callback.data);
  if (remind !== null) {
    await onRemind(remind, callback.messageId);
    return;
  }

  const separator = callback.data.indexOf(":");
  const action = callback.data.slice(0, separator);
  const captureId = callback.data.slice(separator + 1);
  if (separator === -1 || captureId === "") {
    return;
  }

  const capture = await store.capture(captureId);
  if (capture === null) {
    await say(escapeHtml("карточка потерялась — надиктуй заново"));
    return;
  }
  // Двойной клик по уже закрытой карточке — не повод переигрывать применение.
  if (capture.status !== "pending") {
    return;
  }

  if (action === "x") {
    await store.updateCapture(captureId, { status: "cancelled" });
    await editMessageText(
      callback.messageId,
      escapeHtml("Отменил, ничего не записал."),
    );
    return;
  }
  if (action !== "a") {
    return;
  }

  const lines = await applyDraft(capture.draft, "telegram");
  await store.updateCapture(captureId, { status: "applied" });
  const shown = await editMessageText(callback.messageId, renderApplied(lines));
  if (!shown.ok) {
    console.error("итог применения не показался:", shown.error);
  }

  // Вечерний отчёт приходит только после дневниковой записи — вот её момент.
  const journal = capture.draft.intents.some(function diary(intent) {
    return intent.kind === "journal";
  });
  if (journal) {
    void runEvening(moscowDay()).catch(function failed(e: unknown) {
      console.error("вечерний отчёт не собрался:", errorText(e));
    });
  }
}

/**
 * Ответ на пинок по напоминанию. Переписываем не только нажатое сообщение: за день пинков до
 * трёх, и оставить на предыдущих живые кнопки — значит позволить закрыть дело второй раз.
 */
async function onRemind(
  callback: RemindCallback,
  messageId: number,
): Promise<void> {
  const applied = await applyRemindAnswer(callback);
  if (applied === null) {
    await sayPlain("напоминание потерялось — такой задачи больше нет");
    return;
  }

  const touched = new Set([...applied.messages, messageId]);
  for (const id of touched) {
    const shown = await editMessageText(id, applied.text);
    if (!shown.ok) {
      console.error("пинок не перерисовался:", shown.error);
    }
  }
}

// ─── Мелочи ────────────────────────────────────────────────────────────────────

/** Готовая разметка от `render.ts`. */
async function say(html: string): Promise<void> {
  const sent = await sendMessage(html);
  if (!sent.ok) {
    console.error("сообщение не ушло:", sent.error);
  }
}

/** Своя реплика в одну строку — экранируем, чтобы «<» из текста ошибки не сломал сообщение. */
async function sayPlain(text: string): Promise<void> {
  await say(escapeHtml(text));
}

let strangerLogged = false;

/** Кто и откуда прислал апдейт. Общая форма сообщения и нажатия — проверка у них одна. */
interface Sender {
  readonly chatId: number;
  readonly fromId?: number;
}

interface Access {
  readonly chatId: string;
  readonly ownerId: string;
}

/**
 * Пускать ли апдейт в обработку. Чистая функция — вся граница доступа бота живёт здесь и потому
 * проверяется тестами.
 *
 * Проверяется и чат, и автор. Чата мало: в группу можно позвать кого угодно, и приглашённый
 * получил бы права владельца. Автора мало: тогда владелец, написавший боту из любого другого
 * чата, командовал бы системой оттуда.
 *
 * Апдейт без автора (пост канала, служебное сообщение) не проходит: считать его владельцем
 * нельзя, а угадывать — тем более.
 */
function allowed(sender: Sender, access: Access): boolean {
  const own =
    String(sender.chatId) === access.chatId &&
    access.ownerId !== "" &&
    sender.fromId !== undefined &&
    String(sender.fromId) === access.ownerId;
  if (own) {
    return true;
  }
  // Логируем один раз: чужой чат может слать сообщения бесконечно, и лог этого не переживёт.
  if (!strangerLogged) {
    strangerLogged = true;
    console.warn(
      `апдейты от ${String(sender.fromId ?? "неизвестного")} в чате ${String(sender.chatId)} игнорируются`,
    );
  }
  return false;
}

async function savedOffset(): Promise<number> {
  const raw = await store.kv(OFFSET_KEY);
  if (raw === null) {
    return 0;
  }
  const offset = Number(raw);
  // Перезапуск не должен переигрывать сутки истории — но и мусор в kv не должен всё уронить.
  return Number.isSafeInteger(offset) && offset > 0 ? offset : 0;
}

function remember(seen: Set<number>, updateId: number): void {
  seen.add(updateId);
  if (seen.size > SEEN_LIMIT) {
    const [oldest] = seen;
    seen.delete(oldest);
  }
}

function pause(ms: number): Promise<void> {
  return new Promise(function wait(resolve) {
    setTimeout(resolve, ms);
  });
}

/**
 * Обработка одного апдейта в отрыве от цикла опроса. Нужна для ручной сквозной проверки
 * (`etc/live-bot.ts`): смоделировать входящее сообщение иначе нельзя — свои же сообщения бот
 * от Телеграма не получает, а писать в группу от лица человека мы не можем.
 */
export const onlyForTesting = { allowed, handle };
