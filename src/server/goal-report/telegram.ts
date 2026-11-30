import type { Day, GoalPeriod, GoalWeeklyReport } from "#src/domain/model.ts";
import { config } from "#src/server/config.ts";
import { store } from "#src/server/db.ts";
import type { Result } from "#src/server/result.ts";
import { sendMessage } from "#src/server/telegram/api.ts";
import { escapeHtml } from "#src/server/telegram/render.ts";

const DELIVERY_LEASE_MS = 10 * 60 * 1000;
const HEADLINE_MAX = 280;

/**
 * Доставляет уже сохранённый снимок. `false` означает, что другой тик уже отправил или прямо
 * сейчас отправляет тот же отчёт; повторной генерации и второго обычного сообщения не будет.
 * Внутренний HTTP retry отключён: после явного отказа повтором управляет outbox. Если Telegram
 * принял запрос, но ответ потерялся, его API всё равно не позволяет доказать exactly-once.
 */
export async function deliverGoalWeeklyReports(
  periodStart: Day,
  reports: readonly GoalWeeklyReport[],
): Promise<boolean> {
  const visible = reports.filter((report) => report.goals.length > 0);
  if (visible.length === 0) {
    return false;
  }
  await store.ensureGoalReportDelivery(
    periodStart,
    visible.map((report) => report.id),
  );
  const leaseUntil = new Date(Date.now() + DELIVERY_LEASE_MS).toISOString();
  if (!(await store.claimGoalReportDelivery(periodStart, leaseUntil))) {
    return false;
  }

  const sent = await sendGoalWeeklyReports(visible);
  if (!sent.ok) {
    await store.failGoalReportDelivery(periodStart, sent.error);
    throw new Error(sent.error);
  }
  await store.completeGoalReportDelivery(periodStart, sent.value);
  return true;
}

/** Явная команда пользователя отвечает одним сообщением, не меняя состояние outbox. */
export async function sendGoalWeeklyReports(
  reports: readonly GoalWeeklyReport[],
): Promise<Result<number>> {
  const visible = reports.filter((report) => report.goals.length > 0);
  if (visible.length === 0) {
    return { ok: false, error: "целей текущего месяца или года нет" };
  }
  const key = await store.goalReportAccessKey();
  return sendMessage(renderGoalReportMessage(visible, key), { attempts: 1 });
}

export function goalReportUrl(
  key: string,
  week: string,
  horizon: GoalPeriod,
): string {
  const params = new URLSearchParams({ key, week, horizon });
  return `${config.publicBaseUrl}/goal-report#${params.toString()}`;
}

export function renderGoalReportMessage(
  reports: readonly GoalWeeklyReport[],
  key: string,
): string {
  const visible = reports.filter((report) => report.goals.length > 0);
  const report =
    visible.find((item) => item.horizon === "year") ?? visible.at(0);
  if (report === undefined) {
    return "";
  }
  const headline = (report.overview.weeklyOutcome || report.headline)
    .trim()
    .slice(0, HEADLINE_MAX);
  const links = (["year", "month"] as const).flatMap(function link(horizon) {
    const item = visible.find((candidate) => candidate.horizon === horizon);
    if (item === undefined) {
      return [];
    }
    const label = horizon === "year" ? "Годовые цели" : "Месячные цели";
    const url = goalReportUrl(key, item.periodStart, horizon);
    return [`<a href="${escapeHtml(url)}">${label}</a>`];
  });
  return [
    `🎯 <b>Неделя · ${escapeHtml(report.periodStart)} — ${escapeHtml(report.periodEnd)}</b>`,
    escapeHtml(headline),
    links.join("\n"),
  ].join("\n\n");
}

export const onlyForTesting = { HEADLINE_MAX };
