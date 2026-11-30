import type { Day, ReportFacts } from "#src/domain/model.ts";
import { dayLabelFull, monthLabel, weekLabel } from "#src/domain/time.ts";

import type { Material } from "./context.ts";
import type { PromptTexts } from "./text.ts";

// Промпты разбора. Четыре набора — утренний, вечерний, недельный, месячный: это разные жанры,
// и сливать их в один параметризованный шаблон значит получить текст, одинаково вялый во всех
// четырёх случаях.
//
// Постоянная часть промпта общая (правила письма), меняется только плашка роли: именно так это
// задумано в ФЗ — голос разбора целиком определяется персоной, а требования к разбору — нет.
//
// Отчёт собирает АГЕНТ, а не одиночный запрос, поэтому промпт распадается надвое:
//
// — `system` — кто он и как пишет. Это инструкция, она обязана быть перед глазами всегда.
// — `task` + `materials` — задание и материалы. В задании лежит только скелет: дата, счёт и
//   КАРТА МАТЕРИАЛОВ — таблица «файл → что внутри». Сами данные лежат файлами рядом, и агент
//   читает те, которые ему для разбора действительно нужны.
//
// Почему так, а не одним телом: контекст проектов не имеет потолка (владелец прикладывает
// брифы и таблицы целиком), и класть его в запрос значит платить за всё сразу — включая то,
// что к сегодняшнему дню отношения не имеет. Файлы платятся по факту чтения.
//
// Функции чистые и возвращают `{ system, task, materials }`, поэтому проверяются тестом без сети.

export interface Prompt {
  readonly system: string;
  /** Задание для агента: что за отчёт, счёт и карта материалов. */
  readonly task: string;
  /** Файлы, которые агент прочитает сам. */
  readonly materials: readonly Material[];
}

/** Запись лога задачи для промпта: ментор читает не галочки, а вот это. */
export interface LogLine {
  readonly day: Day;
  readonly title: string;
  readonly text: string;
}

export interface MentorContext {
  /** Плашка роли из настроек. Единственное, что меняется от отчёта к отчёту. */
  readonly persona: string;
  /**
   * Действующие тексты промптов: умолчания из `text.ts` или правки владельца из базы.
   * Приходят снаружи, а не читаются здесь, чтобы функции остались чистыми и проверялись
   * тестом без сети — как и всё остальное в этом модуле.
   */
  readonly texts: PromptTexts;
  /** День отчёта; для недельного — понедельник недели. */
  readonly day: Day;
  readonly facts: ReportFacts;
  readonly logs: readonly LogLine[];
  /** Вечерние записи «как прошёл день» за период отчёта. */
  readonly journal: readonly string[];
  /** Справочные материалы: про владельца и про затронутые проекты. */
  readonly context: readonly Material[];
}

export function morningPrompt(context: MentorContext): Prompt {
  const { facts } = context;
  return assemble(
    context,
    context.texts["report.morning"],
    `Утро, ${dayLabelFull(context.day)}.`,
    [
      named("data/today.md", "что взято на сегодня, события и напоминания", [
        list("ЧТО ВЗЯТО НА СЕГОДНЯ", facts.openTitles),
        facts.emptyPlan ? "НА СЕГОДНЯ НЕ ВЫБРАНО НИ ОДНОЙ ЗАДАЧИ." : "",
        list("СОБЫТИЯ ДНЯ", facts.events),
        list("НАПОМИНАНИЯ НА СЕГОДНЯ", facts.reminders),
        list("СЕГОДНЯ ДЕНЬ РОЖДЕНИЯ У", facts.birthdays),
      ]),
      named("data/logs.md", "вчерашние логи задач — «как», а не «сделано»", [
        list("ВЧЕРА В ЛОГАХ ЗАДАЧ", logLines(context.logs)),
      ]),
      named("data/journal.md", "вчерашняя запись Глеба о дне, своими словами", [
        list("ВЧЕРАШНЯЯ ЗАПИСЬ О ДНЕ", context.journal),
      ]),
    ],
  );
}

export function eveningPrompt(context: MentorContext): Prompt {
  const { facts } = context;
  return assemble(
    context,
    context.texts["report.evening"],
    `Вечер, ${dayLabelFull(context.day)}.\n\n${counts(facts)}`,
    [
      named(
        "data/day.md",
        "что сделано, что осталось, что убито, события дня",
        [
          list("СДЕЛАНО", facts.doneTitles),
          list("ОСТАЛОСЬ НЕЗАКРЫТЫМ", facts.openTitles),
          list("УБИТО", facts.killedTitles),
          facts.emptyPlan ? "НА ЭТОТ ДЕНЬ ЗАДАЧИ НЕ ВЫБИРАЛИСЬ." : "",
          list("СОБЫТИЯ ДНЯ", facts.events),
        ],
      ),
      named("data/logs.md", "логи задач за день — «как», а не «сделано»", [
        list("ЛОГИ ЗАДАЧ ЗА ДЕНЬ", logLines(context.logs)),
      ]),
      named("data/journal.md", "что Глеб сам рассказал про день", [
        list("ЧТО ОН САМ РАССКАЗАЛ ПРО ДЕНЬ", context.journal),
      ]),
    ],
  );
}

export function weeklyPrompt(context: MentorContext): Prompt {
  const { facts } = context;
  return assemble(
    context,
    context.texts["report.weekly"],
    `Неделя ${weekLabel(context.day)} закончилась.\n\n${counts(facts)}`,
    [
      named("data/week.md", "закрытое, оставшееся, убитое и события недели", [
        list("ЗАКРЫТО ЗА НЕДЕЛЮ", facts.doneTitles),
        list("ОСТАЛОСЬ В СПРИНТАХ НЕЗАКРЫТЫМ", facts.openTitles),
        list("УБИТО", facts.killedTitles),
        facts.emptyPlan ? "НА ЭТУ НЕДЕЛЮ СПРИНТЫ НЕ СОБИРАЛИСЬ." : "",
        list("СОБЫТИЯ НЕДЕЛИ", facts.events),
      ]),
      named("data/logs.md", "логи задач за неделю — здесь виден паттерн", [
        list("ЛОГИ ЗАДАЧ ЗА НЕДЕЛЮ", logLines(context.logs)),
      ]),
      named("data/journal.md", "записи Глеба о днях недели", [
        list("ЗАПИСИ О ДНЯХ", context.journal),
      ]),
    ],
  );
}

export function monthlyPrompt(context: MentorContext): Prompt {
  const { facts } = context;
  return assemble(
    context,
    context.texts["report.monthly"],
    `Месяц ${monthLabel(context.day)} закончился.\n\n${counts(facts)}`,
    [
      named("data/month.md", "закрытое, оставшееся, убитое и события месяца", [
        list("ЗАКРЫТО ЗА МЕСЯЦ", facts.doneTitles),
        list("ОСТАЛОСЬ НЕЗАКРЫТЫМ", facts.openTitles),
        list("УБИТО", facts.killedTitles),
        facts.emptyPlan ? "ЗА ЭТОТ МЕСЯЦ ЗАДАЧИ НЕ ВЫБИРАЛИСЬ." : "",
        list("СОБЫТИЯ МЕСЯЦА", facts.events),
      ]),
      named("data/logs.md", "логи задач за месяц — здесь видно направление", [
        list("ЛОГИ ЗАДАЧ ЗА МЕСЯЦ", logLines(context.logs)),
      ]),
      named("data/journal.md", "записи Глеба о днях месяца", [
        list("ЗАПИСИ О ДНЯХ", context.journal),
      ]),
    ],
  );
}

// ─── Сборка задания ────────────────────────────────────────────────────────────

/**
 * Скелет задания. Внутри только то, чего в файлах нет и быть не должно: какой это отчёт,
 * за какой день, каков счёт — и карта материалов. Счёт остаётся в задании намеренно: без
 * него агент не видит масштаба дня и не понимает, стоит ли вообще открывать логи.
 */
function assemble(
  context: MentorContext,
  task: string,
  head: string,
  data: readonly (Material | null)[],
): Prompt {
  const materials = [
    ...data.filter(function present(item): item is Material {
      return item !== null;
    }),
    ...context.context,
  ];

  const body = [
    head,
    task,
    materialMap(materials),
    "Ответ — только сам текст разбора: без преамбулы, без заголовков и без пересказа того, какие файлы ты прочитал.",
  ];
  return {
    system: system(context.persona, context.texts["report.rules"]),
    task: body.filter((part) => part !== "").join("\n\n"),
    materials,
  };
}

/**
 * Карта материалов. Это и есть суть агентного подхода: не содержимое, а список путей с
 * одной строкой «что внутри» — по ней агент решает, что открывать.
 *
 * Пустая карта — законный случай (день без логов и без контекста): тогда раздела нет вовсе,
 * и агент пишет разбор по одному счёту, честно сообщая, что данных мало.
 */
function materialMap(materials: readonly Material[]): string {
  if (materials.length === 0) {
    return "МАТЕРИАЛОВ НЕТ: ни логов, ни записей о дне, ни справочных файлов.";
  }
  const rows = materials.map((item) => `- \`${item.path}\` — ${item.about}`);
  return `МАТЕРИАЛЫ
Файлы лежат рядом с этим заданием. Прочитай те, что нужны для разбора; открывать всё подряд
не требуется, но логи и записи о дне читай всегда — галочка говорит «сделано», а лог говорит
«как», и весь разбор именно в «как».

${rows.join("\n")}`;
}

/** Файл данных. `null`, если внутри пусто: пустой файл в карте — приглашение прочитать ничто. */
function named(
  path: string,
  about: string,
  parts: readonly string[],
): Material | null {
  const text = block(parts);
  if (text === "") {
    return null;
  }
  return { path, text, about };
}

// ─── Постоянная часть ──────────────────────────────────────────────────────────

/**
 * Системный промпт агента. Задача жанра сюда НЕ входит: она у каждого отчёта своя и живёт
 * в задании, рядом с материалами, которых касается.
 */
function system(persona: string, rules: string): string {
  return block([`РОЛЬ\n${persona.trim()}`, rules]);
}

// ─── Отрисовка фактов ──────────────────────────────────────────────────────────

/** Одна строка со счётом: разбор на ней не строится, но без неё модель теряет масштаб дня. */
function counts(facts: ReportFacts): string {
  const numbers = [
    `взято ${String(facts.planned)}`,
    `сделано ${String(facts.done)}`,
    `не закрыто ${String(facts.carried)}`,
    `убито ${String(facts.killed)}`,
  ];
  return `СЧЁТ: ${numbers.join(", ")}`;
}

function logLines(logs: readonly LogLine[]): string[] {
  return logs.map((log) => `${log.day} · ${log.title}: ${log.text}`);
}

/** Пустой раздел не печатаем: заголовок без содержимого модель читает как «здесь пусто, но». */
function list(title: string, items: readonly string[]): string {
  if (items.length === 0) {
    return "";
  }
  return `${title}\n${items.map((item) => `— ${item}`).join("\n")}`;
}

function block(parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join("\n\n");
}

export const onlyForTesting = { materialMap };
