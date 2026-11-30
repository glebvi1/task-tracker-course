import { store } from "#src/server/db.ts";

/**
 * Файл-материал в рабочей директории агента. От `Source` отличается одним полем: `about` —
 * строка, по которой агент решает, открывать файл или нет. Она попадает в карту материалов
 * задания и нигде на диск не пишется: смысл ссылки живёт в задании, а не в самом файле.
 */
export interface Material {
  readonly path: string;
  readonly text: string;
  readonly about: string;
}

// Справочные материалы для модели. Две разновидности, и они принципиально разные:
//
// — **Про владельца** — кто он, чем занят, что для него важно. Подмешивается ВЕЗДЕ: и в разбор
//   речи, и в любой отчёт. Он объясняет не задачу, а человека, который её завёл, поэтому отбор
//   «по затронутым проектам» к нему не применяется.
// — **Про проекты** — заметка «о чём проект» плюс приложенные файлы и зеркала таблиц. Уходит
//   только в отчёты и только по тем проектам, которых отчёт касается: материалы проекта,
//   о котором в этом периоде не было ни строчки, в разборе только шумели бы.
//
// Ничего не режется. Приложенное доезжает целиком — по прямому требованию владельца: молча
// обрезанный контекст хуже дорогого, потому что о первом не узнаёшь никак, а второй виден в
// счёте. Отбор идёт только по признаку «элемент включён».
//
// Отдаётся это двумя способами, потому что и транспорта два. Прямому запросу нужен ТЕКСТ
// блока — всё в одном теле. Агенту нужны ФАЙЛЫ: он получает задание со ссылками и читает
// только то, что ему для разбора действительно понадобилось.

// ─── Про Глеба ─────────────────────────────────────────────────────────────────

/**
 * Блок «ПРО ГЛЕБА» для прямого запроса (разбор речи). Пустая строка — рассказывать нечего,
 * и раздела в промпте не будет вовсе.
 */
export async function ownerBlock(): Promise<string> {
  const parts = await store.ownerContextBodies();
  if (parts.length === 0) {
    return "";
  }
  const blocks = parts.map((part) => `${part.name}\n${part.text}`);
  return `ПРО ГЛЕБА\n${blocks.join("\n\n")}`;
}

/**
 * То же для агента — отдельными файлами в `context/me/`. Имя элемента становится именем файла,
 * поэтому оно и попадает в карту материалов задания: по «бриф.md» видно, стоит ли открывать.
 */
export async function ownerMaterials(): Promise<Material[]> {
  const parts = await store.ownerContextBodies();
  return ownerMaterialsOf(parts);
}

export function ownerMaterialsOf(
  parts: readonly { readonly name: string; readonly text: string }[],
): Material[] {
  return parts.map(function file(part, index) {
    return {
      path: `context/me/${fileName(part.name, index)}`,
      text: part.text,
      about: `про Глеба — ${part.name}`,
    };
  });
}

// ─── Про проекты ───────────────────────────────────────────────────────────────

/**
 * Материалы затронутых проектов — по файлу на проект. Заметка идёт первой строкой, до
 * материалов: она объясняет, зачем проект вообще существует, а файлы — детали внутри этого
 * «зачем».
 */
export async function projectMaterials(
  projectIds: readonly string[],
): Promise<Material[]> {
  const [bodies, projects] = await Promise.all([
    store.contextBodies(projectIds),
    store.projects(),
  ]);

  return projectMaterialsOf(projectIds, bodies, projects);
}

export function projectMaterialsOf(
  projectIds: readonly string[],
  bodies: readonly {
    readonly projectId: string;
    readonly name: string;
    readonly text: string;
  }[],
  projects: readonly {
    readonly id: string;
    readonly name: string;
    readonly note: string;
  }[],
): Material[] {
  const wanted = new Set(projectIds);
  const touched = projects.filter((project) => wanted.has(project.id));

  return touched.flatMap(function file(project, index) {
    const note = oneLine(project.note);
    const materials = bodies
      .filter((body) => body.projectId === project.id)
      .map((body) => `${body.name}\n${body.text}`);

    // Проект без заметки и без материалов рассказывать не о чем — пустой файл в карте
    // материалов только заставил бы агента открыть его впустую.
    if (note === "" && materials.length === 0) {
      return [];
    }
    const head = note === "" ? project.name : `${project.name} — ${note}`;
    return [
      {
        path: `context/projects/${fileName(project.name, index)}`,
        text: [`# ${head}`, ...materials].join("\n\n"),
        about: note === "" ? `проект «${project.name}»` : head,
      },
    ];
  });
}

// ─── Мелочи ────────────────────────────────────────────────────────────────────

/**
 * Заметка проекта одной строкой. Схлопывание пробелов — это форматирование, а не обрезка:
 * заметка стоит в строке проекта, и перенос внутри неё сломал бы разбор блока по строкам.
 */
export function oneLine(note: string): string {
  return note.trim().replaceAll(/\s+/gu, " ");
}

/**
 * Имя файла из имени материала. Всё, что не буква и не цифра, схлопывается в дефис: имена
 * задают проекты и приложенные файлы, и «Финансы, 2026г.xlsx» не должно рождать путь, который
 * агент потом не процитирует. Порядковый номер — против совпадений после схлопывания.
 */
export function fileName(name: string, index: number): string {
  const stem = name
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 60);
  return `${String(index + 1)}-${stem === "" ? "материал" : stem}.md`;
}
