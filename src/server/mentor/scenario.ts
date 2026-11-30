import type { Day, ReportFacts, ReportKind } from "#src/domain/model.ts";
import { moscowDay, weekStart } from "#src/domain/time.ts";
import { goalWeeklyPromptPreview } from "#src/server/goal-report/generate.ts";

import { captureUser } from "./capture.ts";
import type { Material } from "./context.ts";
import {
  eveningPrompt,
  type MentorContext,
  monthlyPrompt,
  morningPrompt,
  weeklyPrompt,
} from "./prompt.ts";
import {
  DEFAULT_TEXT,
  PROMPT_KEYS,
  type PromptKey,
  promptPart,
  promptTexts,
  type PromptTexts,
} from "./text.ts";

// Справочник обращений к модели — то, что показывает окно настроек.
//
// Тексты здесь НЕ переписаны, а СОБРАНЫ теми же функциями, что собирают настоящий запрос:
// `morningPrompt`, `captureUser` и прочие вызываются на демонстрационных данных, и наружу
// уходит их фактический результат. Справочник, разъезжающийся с настоящим промптом, вреднее
// отсутствующего: по нему человек делает выводы о том, что модель видит, и ошибается молча.
//
// Демонстрационные данные — единственное, что здесь придумано, и они помечены как пример.

export interface PromptBlock {
  readonly title: string;
  readonly text: string;
  /**
   * Ключ правки, если блок редактируемый. Есть — это инструкция, её правит владелец; нет —
   * блок собран кодом из состояния трекера, и «править» его означало бы врать модели про то,
   * что в системе на самом деле происходит.
   */
  readonly key?: PromptKey;
  /** Что это за блок и куда он идёт. Показывается под полем ввода. */
  readonly about?: string;
  /** Правлен ли он владельцем — по этому признаку показывается «вернуть исходный». */
  readonly edited?: boolean;
}

/** Откуда берётся один блок контекста. Ровно эта таблица и объясняет, что модель видит. */
export interface ContextRow {
  readonly block: string;
  readonly from: string;
}

export interface PromptScenario {
  readonly id: string;
  readonly name: string;
  /** Когда срабатывает. */
  readonly when: string;
  /** Точка входа в коде — чтобы от справочника был путь к исходнику. */
  readonly entry: string;
  /** Каким транспортом уходит: прямой запрос или агент. */
  readonly transport: string;
  /** Настройки запроса короткими метками: усилие, размышление, формат. */
  readonly settings: readonly string[];
  readonly context: readonly ContextRow[];
  readonly blocks: readonly PromptBlock[];
  /** Что про этот сценарий важно знать сверх текста промпта. */
  readonly note: string;
}

export interface PromptCatalog {
  /** Что общего у всех обращений — транспорт, модель, потолки. */
  readonly common: readonly ContextRow[];
  readonly scenarios: readonly PromptScenario[];
}

export async function promptCatalog(model: string): Promise<PromptCatalog> {
  const today = moscowDay();
  const texts = await promptTexts();
  // Правленым считаем не «строка в базе есть», а «текст отличается от умолчания»: правка,
  // совпавшая с исходником, ничем от него не отличается, и метка на ней сбивала бы.
  const edited = new Set(
    PROMPT_KEYS.filter((key) => texts[key] !== DEFAULT_TEXT[key]),
  );
  return {
    common: [
      { block: "Модель", from: model },
      {
        block: "Авторизация",
        from: "OAuth-токен Claude Code — один на оба транспорта",
      },
      {
        block: "Разбор речи",
        from: "прямой POST /v1/messages: вход маленький, важна скорость",
      },
      {
        block: "Отчёты",
        from: "агент claude --print: материалы файлами, читает их сам",
      },
      {
        block: "Память",
        from: "её нет — каждое обращение собирается из базы заново",
      },
      {
        block: "Про Глеба",
        from: "подмешивается ВЕЗДЕ: и в разбор речи, и в каждый отчёт",
      },
    ],
    scenarios: [
      captureScenario(today, texts, edited),
      correctionScenario(today, texts, edited),
      reportScenario("morning", today, texts, edited),
      reportScenario("evening", today, texts, edited),
      reportScenario("monthly", today, texts, edited),
      goalReportScenario(),
    ],
  };
}

function goalReportScenario(): PromptScenario {
  const prompt = goalWeeklyPromptPreview();
  return {
    id: "goal-weekly",
    name: "Недельный отчёт по целям",
    when: "после 08:00 за последнюю полностью завершённую неделю; пропуск догоняется в следующий день",
    entry: "goal-report/generate.ts → buildGoalWeeklyReport() → runAgent()",
    transport: "агент",
    settings: [
      "усилие high",
      "строгий JSON Schema",
      "scoped MCP-reader",
      "без сессии",
    ],
    context: [
      {
        block: "Активные цели",
        from: "все цели, активные на cutoffAt, вместе с критериями",
      },
      {
        block: "История",
        from: "задачи, логи, дневник и прежние рекомендации строго до cutoffAt",
      },
      {
        block: "Связи с целями",
        from: "только подтверждённые; совпадение проекта доказательством не считается",
      },
      {
        block: "Контекст",
        from: "владелец и материалы всех проектов с активными целями",
      },
    ],
    blocks: [
      { title: "system целиком", text: prompt.system },
      { title: "задание (пример)", text: prompt.task },
    ],
    note: `Модель возвращает проверяемую структуру по каждой цели. Код сохраняет первый
снимок недели навсегда; частичный или недоступный ответ дополняется честным fallback без
выдуманных процентов. Страница читает только сохранённый снимок и ничего не меняет.`,
  };
}

/** Редактируемый блок: текст берётся действующий, пояснение и метка правки — из каталога. */
function editable(
  key: PromptKey,
  texts: PromptTexts,
  edited: ReadonlySet<PromptKey>,
): PromptBlock {
  const part = promptPart(key);
  return {
    title: part.name,
    about: part.about,
    text: texts[key],
    key,
    edited: edited.has(key),
  };
}

// ─── Разбор речи ───────────────────────────────────────────────────────────────

const CAPTURE_CONTEXT: readonly ContextRow[] = [
  { block: "Про Глеба", from: "заметка и файлы из настроек — целиком" },
  { block: "Календарь", from: "сегодня и 14 дней вперёд, с днями недели" },
  { block: "Проекты", from: "id · имя · заметка проекта" },
  { block: "Спринты", from: "идущие и будущие: id · проект · даты" },
  {
    block: "Открытые задачи",
    from: "id · заголовок · проект · статус · метки",
  },
  { block: "Закрытое сегодня", from: "только заголовки, без id" },
  { block: "Расшифровка", from: "Deepgram nova-3, русский" },
];

function captureScenario(
  today: Day,
  texts: PromptTexts,
  edited: ReadonlySet<PromptKey>,
): PromptScenario {
  return {
    id: "capture",
    name: "Разбор речи в намерения",
    when: "голосовое или текстовое сообщение в рабочей группе Телеграма",
    entry: "mentor/capture.ts → draftFromText() → askJson()",
    transport: "прямой запрос",
    settings: ["строгий JSON", "усилие low", "размышление выключено"],
    context: CAPTURE_CONTEXT,
    blocks: [
      editable("capture.rules", texts, edited),
      { title: "запрос (пример)", text: captureExample(today, null) },
    ],
    note: `Модель ничего не исполняет: она возвращает намерения, код отсеивает ссылки на
несуществующие id, а человек подтверждает карточку. Материалы проектов сюда не попадают
намеренно — задача сопоставить сказанное с идентификаторами, лишние тысячи токенов шумят.`,
  };
}

function correctionScenario(
  today: Day,
  texts: PromptTexts,
  edited: ReadonlySet<PromptKey>,
): PromptScenario {
  const previous = {
    id: "c1",
    at: `${today}T18:00:00.000Z`,
    transcript: "написать Ване и купить щётку",
    draft: {
      intents: [{ kind: "journal" as const, text: "устал" }],
      note: "",
    },
    status: "pending" as const,
    chatMessageId: null,
  };
  return {
    id: "correction",
    name: "Правка уже показанной карточки",
    when: "ответ на карточку «вот что я понял» в течение 15 минут",
    entry: "тот же draftFromText(), но с аргументом previous",
    transport: "прямой запрос",
    settings: ["строгий JSON", "усилие low", "размышление выключено"],
    context: [
      ...CAPTURE_CONTEXT,
      { block: "Прошлый черновик", from: "capture.draft из базы" },
      { block: "Исходная расшифровка", from: "capture.transcript из базы" },
    ],
    blocks: [
      editable("capture.rules", texts, edited),
      { title: "запрос (пример)", text: captureExample(today, previous) },
    ],
    note: `Это не история диалога: прошлый ход не хранится перепиской, его собирает код и
кладёт в текст запроса. Окно 15 минут ограничено намеренно — забытая карточка превращала
в правку себя каждую следующую диктовку.`,
  };
}

function captureExample(
  today: Day,
  previous: Parameters<typeof captureUser>[3],
): string {
  return captureUser(
    previous === null
      ? "короче сегодня добил лендинг ещё надо не забыть написать ване напомни десятого августа"
      : "щётку не надо",
    today,
    {
      text: `ПРОЕКТЫ (id · имя · о чём)
a1b2c3d4e5f6 · Гироскоп · продукт про внимание для инженеров

СПРИНТЫ (id · проект: заголовок и даты)
s1a2b3c4d5e6 · Гироскоп: 20 июля — 26 июля · идёт

ОТКРЫТЫЕ ЗАДАЧИ (id · заголовок · проект · статус)
d4e5f6a1b2c3 · Собрать лендинг · Гироскоп · в работе

ЗАКРЫТО СЕГОДНЯ (заводить их заново не нужно)
Правки по смете · Гироскоп · сделана`,
      taskIds: new Set(["d4e5f6a1b2c3"]),
      projectIds: new Set(["a1b2c3d4e5f6"]),
      sprintIds: new Set(["s1a2b3c4d5e6"]),
    },
    previous,
    "ПРО ГЛЕБА\nПро меня\n(текст из настроек — сюда попадает целиком)",
  );
}

// ─── Отчёты ────────────────────────────────────────────────────────────────────

const REPORT_KIND: Record<
  ReportKind,
  { name: string; when: string; period: string }
> = {
  morning: {
    name: "Утренний отчёт",
    when: "08:00 по Москве (MORNING_AT); плюс кнопка в вебе",
    period: "сегодня; контекст — из вчерашнего дня, другого ещё нет",
  },
  evening: {
    name: "Вечерний отчёт",
    when: "по триггеру: появилась запись дневника за сегодня, а не по часам",
    period: "день целиком, включая закрытое сверх плана",
  },
  weekly: {
    name: "Недельный отчёт",
    when: "воскресенье 12:00 (WEEKLY_AT); плюс кнопка в вебе и /week",
    period: "неделя; план недели — содержимое пересекающихся спринтов",
  },
  monthly: {
    name: "Месячный отчёт",
    when: "1-го числа в 20:00 (MONTHLY_AT) — за прошедший месяц",
    period: "месяц; сбор тот же, что у недели, масштаб другой",
  },
};

function reportScenario(
  kind: ReportKind,
  today: Day,
  texts: PromptTexts,
  edited: ReadonlySet<PromptKey>,
): PromptScenario {
  const meta = REPORT_KIND[kind];
  const prompt = promptOf(kind, demoContext(kind, today, texts));
  return {
    id: kind,
    name: meta.name,
    when: meta.when,
    entry: `mentor/report.ts → buildReport("${kind}", день) → runAgent()`,
    transport: "агент",
    settings: ["усилие high", "инструменты Read, Glob, Grep", "без сессии"],
    context: [
      { block: "Период", from: meta.period },
      {
        block: "Счёт план/факт",
        from: "mentor/facts.ts — считает КОД, не модель",
      },
      {
        block: "data/*.md",
        from: "списки задач, логи и записи о дне — файлами",
      },
      { block: "context/me/*", from: "заметка и файлы про Глеба — всегда" },
      {
        block: "context/projects/*",
        from: "материалы только затронутых периодом проектов",
      },
      {
        block: "Роль",
        from: "случайная включённая; основная — в двух третях случаев",
      },
    ],
    blocks: [
      editable("report.rules", texts, edited),
      editable(`report.${kind}`, texts, edited),
      { title: "system целиком (роль + правила)", text: prompt.system },
      { title: "задание (пример)", text: prompt.task },
      ...prompt.materials.map(function shown(item): PromptBlock {
        return { title: item.path, text: item.text };
      }),
    ],
    note: `Цифры план/факта модель не считает и не видит их вывода: их считает код, потому
что ошибка в арифметике заметнее всего именно здесь. Агент получает КАРТУ материалов и
читает те файлы, которые ему нужны, — контекст не едет телом запроса целиком.`,
  };
}

function promptOf(kind: ReportKind, context: MentorContext) {
  switch (kind) {
    case "morning": {
      return morningPrompt(context);
    }
    case "evening": {
      return eveningPrompt(context);
    }
    case "weekly": {
      return weeklyPrompt(context);
    }
    case "monthly": {
      return monthlyPrompt(context);
    }
  }
}

/** Демонстрационные данные — единственное придуманное во всём справочнике. */
function demoContext(
  kind: ReportKind,
  today: Day,
  texts: PromptTexts,
): MentorContext {
  const material: Material = {
    path: "context/projects/1-гироскоп.md",
    text: "# Гироскоп — продукт про внимание\n\n(здесь лежит приложенный бриф целиком)",
    about: "Гироскоп — продукт про внимание для инженеров",
  };
  return {
    persona: "(плашка выбранной роли из настроек ментора)",
    texts,
    day: kind === "weekly" ? weekStart(today) : today,
    facts: demoFacts(kind),
    logs: [
      {
        day: today,
        title: "Собрать лендинг",
        text: "добил, подпись не прошла — жду поддержку",
      },
    ],
    journal: ["вымотался, но лендинг наконец закрыл"],
    context: [
      {
        path: "context/me/1-про-меня.md",
        text: "(заметка про Глеба из настроек — целиком)",
        about: "про Глеба — Про меня",
      },
      material,
    ],
  };
}

function demoFacts(kind: ReportKind): ReportFacts {
  const morning = kind === "morning";
  return {
    planned: 5,
    done: morning ? 0 : 3,
    killed: morning ? 0 : 1,
    carried: morning ? 0 : 1,
    doneTitles: morning ? [] : ["Собрать лендинг · Гироскоп"],
    openTitles: ["Написать Ване · Нетворкинг"],
    killedTitles: morning ? [] : ["Переезд на новый CI · Гироскоп"],
    events: ["14:00 — Созвон с Лёшей"],
    reminders: morning ? ["Поздравить Даню (@physmath)"] : [],
    birthdays: morning ? ["Даня (@physmath)"] : [],
    emptyPlan: false,
  };
}
