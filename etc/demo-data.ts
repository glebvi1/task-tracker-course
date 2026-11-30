import { addDays, moscowDay, weekStart } from "#src/domain/time.ts";

const base = "http://127.0.0.1:3100";
const password = process.env.APP_PASSWORD;
if (!password) {
  throw new Error("Укажи APP_PASSWORD в .env");
}

const login = await fetch(`${base}/api/auth/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ password }),
});
const cookie = login.headers.getSetCookie()[0]?.split(";", 1)[0];
if (!login.ok || !cookie) {
  throw new Error(`Не удалось войти в трекер (HTTP ${login.status})`);
}
const sessionHeaders = { cookie };

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${base}/api${path}`, {
    method,
    ...(body === undefined
      ? { headers: sessionHeaders }
      : {
          headers: { ...sessionHeaders, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const data = (await response.json()) as { ok: boolean; result: T; detail?: string };
  if (!response.ok || !data.ok) {
    throw new Error(`${method} ${path} (HTTP ${response.status}): ${data.detail ?? "ошибка запроса"}`);
  }
  return data.result;
}

const snapshot = await request<{ projects: { name: string; system: boolean }[] }>("GET", "/snapshot");
if (snapshot.projects.some((project) => !project.system)) {
  throw new Error("Загружай пример в новую демобазу, где ещё нет своих проектов");
}

type RecordId = { id: string };
const today = moscowDay();
const monday = weekStart(today);
const day = (offset: number): string => addDays(monday, offset);
const website = await request<RecordId>("POST", "/projects", {
  name: "Сайт студии «Пунктир»",
  note: "Запустить сайт студии с портфолио и формой заявки.",
});
const workshop = await request<RecordId>("POST", "/projects", {
  name: "Мастер-класс по дизайну",
  note: "Подготовить короткое занятие по типографике.",
});

const tasks = [
  { projectId: website.id, title: "Утвердить структуру сайта", plannedFor: day(0), status: "done" },
  { projectId: website.id, title: "Собрать первый экран", plannedFor: day(1), status: "done" },
  { projectId: website.id, title: "Сверстать форму заявки", plannedFor: day(2), status: "doing" },
  { projectId: website.id, title: "Проверить мобильную версию", plannedFor: day(4) },
  { projectId: website.id, title: "Подготовить фото для портфолио", plannedWeek: monday },
  { projectId: website.id, title: "Добавить раздел с отзывами" },
  { projectId: workshop.id, title: "Подобрать примеры работ", plannedFor: day(1), status: "done" },
  { projectId: workshop.id, title: "Репетиция занятия", eventOn: day(3), eventTime: "16:00" },
  { projectId: workshop.id, title: "Собрать слайды", plannedWeek: monday, status: "doing" },
  { projectId: workshop.id, title: "Сделать печатные карточки", plannedFor: day(4), status: "killed" },
];

for (const task of tasks) {
  const created = await request<RecordId>("POST", "/tasks", task);
  if (task.status === "doing" && task.projectId === website.id) {
    await request("POST", `/tasks/${created.id}/logs`, {
      text: "Собрал поля формы. Осталось показать ошибки и подтверждение отправки.",
    });
  }
}

const routine = await request<RecordId>("POST", "/routines", {
  projectId: website.id,
  name: "Проверить входящие заявки",
});
await request("PUT", `/routine-checks/${routine.id}:${today}`, {
  routineId: routine.id,
  day: today,
  done: true,
});

await request("POST", "/journal", {
  day: today,
  text: "Утвердил структуру сайта и собрал первый экран. Дальше доделаю форму заявки и проверю, как она выглядит на телефоне.",
});

console.log("Демоданные загружены. Открой http://127.0.0.1:5174.");
