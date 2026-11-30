import { type JSX, useEffect, useRef, useState } from "react";

import * as api from "#src/api/client.ts";
import {
  compactText,
  fallbackGoalActionBrief,
} from "#src/domain/goal-report-brief.ts";
import type {
  Day,
  EvidenceCertainty,
  GoalActionBrief,
  GoalAction,
  GoalLinkDecision,
  GoalLinkProposal,
  GoalLinkState,
  GoalPeriod,
  GoalProgress,
  GoalProjectAnalysis,
  GoalReportArchive,
  GoalReportInsight,
  GoalTrajectory,
  GoalWeeklyAnalysis,
  GoalWeeklyReport,
} from "#src/domain/model.ts";
import { dayLabel, isDay, weekLabel } from "#src/domain/time.ts";
import { Failure, Loading } from "#src/ui/State.tsx";

import styles from "./GoalReport.module.scss";

interface Scope {
  readonly projectId: string;
  readonly goalId: string;
}

interface FragmentState extends Scope {
  readonly key: string;
  readonly horizon: GoalPeriod;
  readonly week?: Day;
}

/** Неизменяемый отчёт + отдельное текущее решение по предложенным связям. */
export function GoalReport({
  publicAccess = false,
}: {
  publicAccess?: boolean;
}): JSX.Element {
  const [initial] = useState(function initialFragment() {
    return fragmentState(window.location.hash);
  });
  const [horizon, setHorizon] = useState(initial.horizon);
  const [week, setWeek] = useState<Day | undefined>(initial.week);
  const [scope, setScope] = useState<Scope>({
    projectId: initial.projectId,
    goalId: initial.goalId,
  });
  const [archive, setArchive] = useState<GoalReportArchive | null>(null);
  const [failure, setFailure] = useState("");
  const [nonce, setNonce] = useState(0);
  const accessKey = publicAccess ? initial.key : "";
  const invalidKey = publicAccess && !validAccessKey(accessKey);
  const rootClassName = publicAccess
    ? `${styles.root} ${styles._public}`
    : styles.root;

  useEffect(() => {
    writeFragment({
      key: accessKey,
      horizon,
      projectId: scope.projectId,
      goalId: scope.goalId,
      ...(week === undefined ? {} : { week }),
    });
  }, [accessKey, horizon, scope, week]);

  useEffect(() => {
    if (invalidKey) {
      return;
    }
    const request = { alive: true };
    void (async () => {
      try {
        const fresh = publicAccess
          ? await api.publicGoalReports(accessKey, horizon, week)
          : await api.goalReports(horizon, week);
        if (!request.alive) {
          return;
        }
        setArchive(fresh);
        const report = fresh.selected;
        if (report !== null) {
          setScope((current) => scopeFor(report, current));
          if (week === undefined) {
            setWeek(report.periodStart);
          }
          return;
        }
        const latest = fresh.weeks.at(0)?.periodStart;
        if (latest !== undefined && latest !== week) {
          setWeek(latest);
        }
      } catch {
        if (request.alive) {
          setFailure("Недельный отчёт не загрузился");
        }
      }
    })();
    return () => {
      request.alive = false;
    };
  }, [accessKey, horizon, invalidKey, nonce, publicAccess, week]);

  if (invalidKey) {
    return (
      <main className={rootClassName}>
        <Failure text="Ссылка на отчёт неполная или повреждена" />
      </main>
    );
  }
  if (failure !== "") {
    return (
      <main className={rootClassName}>
        <Failure
          text={failure}
          onRetry={() => {
            setArchive(null);
            setFailure("");
            setNonce((current) => current + 1);
          }}
        />
      </main>
    );
  }
  if (archive === null) {
    return (
      <main className={rootClassName}>
        <ReportSkeleton />
      </main>
    );
  }
  if (archive.weeks.length === 0 || archive.selected === null) {
    return (
      <main className={rootClassName}>
        <div className={styles.empty}>
          <span>{HORIZON_LABELS[horizon]}</span>
          <h1>Для этого горизонта отчётов пока нет</h1>
          <p>
            Пустые отчёты не публикуются. Первый снимок появится, когда в
            соответствующем месяце или году будет хотя бы одна цель.
          </p>
          <HorizonSwitch
            available={archive.availableHorizons}
            horizon={horizon}
            onChange={(next) => {
              setArchive(null);
              setWeek(undefined);
              setScope({ projectId: "", goalId: "" });
              setHorizon(next);
            }}
          />
        </div>
      </main>
    );
  }

  const report = archive.selected;
  return (
    <ReportContent
      archive={archive}
      publicAccess={publicAccess}
      report={report}
      scope={scope}
      onDecision={async (id, decision) => {
        const changed = publicAccess
          ? await api.decidePublicGoalLink(accessKey, id, decision)
          : await api.decideGoalLink(id, decision);
        setArchive((current) =>
          current === null
            ? current
            : {
                ...current,
                linkStates: replaceLinkState(current.linkStates, changed),
              },
        );
      }}
      onGoalChange={(goalId) => {
        setScope((current) => ({ ...current, goalId }));
      }}
      onHorizonChange={(next) => {
        setArchive(null);
        setWeek(undefined);
        setScope({ projectId: "", goalId: "" });
        setHorizon(next);
      }}
      onProjectChange={(projectId) => {
        setScope(scopeFor(report, { projectId, goalId: "" }));
      }}
      onWeekChange={(next) => {
        setArchive(null);
        setFailure("");
        setScope({ projectId: "", goalId: "" });
        setWeek(next);
      }}
    />
  );
}

function ReportContent({
  archive,
  report,
  scope,
  onWeekChange,
  onHorizonChange,
  onProjectChange,
  onGoalChange,
  onDecision,
  publicAccess = false,
}: {
  archive: GoalReportArchive;
  report: GoalWeeklyReport;
  scope: Scope;
  onWeekChange: (week: Day) => void;
  onHorizonChange: (horizon: GoalPeriod) => void;
  onProjectChange: (projectId: string) => void;
  onGoalChange: (goalId: string) => void;
  onDecision: (
    id: string,
    decision: Exclude<GoalLinkDecision, "suggested">,
  ) => Promise<void>;
  publicAccess?: boolean;
}): JSX.Element {
  const project = report.projects.find(
    (candidate) => candidate.projectId === scope.projectId,
  );
  const goals = report.goals.filter(
    (goal) => goal.projectId === scope.projectId,
  );
  const goal =
    goals.find((candidate) => candidate.goalId === scope.goalId) ?? goals.at(0);
  const brief = archive.brief ?? fallbackGoalActionBrief(report);
  const [fullOpen, setFullOpen] = useState(scope.projectId !== "");
  const fullReportRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!fullOpen || scope.projectId === "") {
      return;
    }
    fullReportRef.current?.scrollIntoView({ block: "start" });
    fullReportRef.current?.focus({ preventScroll: true });
  }, [fullOpen, scope.goalId, scope.projectId]);

  function openGoal(goalId: string): void {
    const target = report.goals.find((item) => item.goalId === goalId);
    if (target === undefined) {
      return;
    }
    setFullOpen(true);
    onProjectChange(target.projectId);
    onGoalChange(target.goalId);
  }

  return (
    <main
      className={
        publicAccess ? `${styles.root} ${styles._public}` : styles.root
      }
    >
      <ReportHeader
        archive={archive}
        brief={brief}
        report={report}
        onHorizonChange={onHorizonChange}
        onOpenGoal={openGoal}
        onWeekChange={onWeekChange}
      />
      <div className={styles.fullToggleRow}>
        <button
          className={styles.fullToggle}
          aria-expanded={fullOpen}
          type="button"
          onClick={() => {
            if (fullOpen) {
              setFullOpen(false);
              onProjectChange("");
              onGoalChange("");
            } else {
              setFullOpen(true);
            }
          }}
        >
          {fullOpen
            ? "Скрыть аналитический разбор"
            : "Открыть полный аналитический разбор"}
          <span>
            {report.goals.length} целей · {report.suggestedLinks.length} связей
          </span>
        </button>
      </div>
      {fullOpen && (
        <section
          ref={fullReportRef}
          className={styles.fullReport}
          tabIndex={-1}
        >
          <ReportProvenance report={report} />
          <ReportNav report={report} scope={scope} onChange={onProjectChange} />
          {scope.projectId === "" || project === undefined ? (
            <Overview
              linkStates={archive.linkStates}
              report={report}
              onDecision={onDecision}
              onOpenGoal={openGoal}
            />
          ) : (
            <ProjectReport
              goal={goal}
              goals={goals}
              project={project}
              onGoalChange={onGoalChange}
            />
          )}
        </section>
      )}
    </main>
  );
}

function ReportHeader({
  archive,
  brief,
  report,
  onWeekChange,
  onHorizonChange,
  onOpenGoal,
}: {
  archive: GoalReportArchive;
  brief: GoalActionBrief;
  report: GoalWeeklyReport;
  onWeekChange: (week: Day) => void;
  onHorizonChange: (horizon: GoalPeriod) => void;
  onOpenGoal: (goalId: string) => void;
}): JSX.Element {
  return (
    <header className={styles.masthead}>
      <div className={styles.toolbar}>
        <HorizonSwitch
          available={archive.availableHorizons}
          horizon={report.horizon}
          onChange={onHorizonChange}
        />
        <label className={styles.weekPicker}>
          <span>Архив</span>
          <select
            aria-label="Неделя отчёта"
            value={report.periodStart}
            onChange={(event) => {
              const next = event.target.value;
              if (isDay(next)) {
                onWeekChange(next);
              }
            }}
          >
            {archive.weeks.map((item) => (
              <option key={item.periodStart} value={item.periodStart}>
                {weekLabel(item.periodStart)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {report.generation === "partial" && (
        <div className={styles.partial}>
          Частичные данные · готовые выводы сохранены
        </div>
      )}
      <ActionPlan brief={brief} report={report} onOpenGoal={onOpenGoal} />
    </header>
  );
}

function ReportProvenance({
  report,
}: {
  report: GoalWeeklyReport;
}): JSX.Element {
  return (
    <details className={styles.provenance}>
      <summary>Срез и источники</summary>
      <dl>
        <div>
          <dt>Срез</dt>
          <dd>{instantLabel(report.cutoffAt)}</dd>
        </div>
        <div>
          <dt>Сформирован</dt>
          <dd>{instantLabel(report.generatedAt)}</dd>
        </div>
        <div>
          <dt>История</dt>
          <dd>
            {report.historyFrom === null
              ? "с этой недели"
              : `с ${dayLabel(report.historyFrom)}`}
          </dd>
        </div>
      </dl>
      <ul>
        {report.sources.map((source) => (
          <li key={source.kind}>
            {source.label} · {source.count}
          </li>
        ))}
      </ul>
      <p>{report.generationNote}</p>
    </details>
  );
}

function HorizonSwitch({
  available,
  horizon,
  onChange,
}: {
  available: readonly GoalPeriod[];
  horizon: GoalPeriod;
  onChange: (horizon: GoalPeriod) => void;
}): JSX.Element {
  const choices = [...new Set<GoalPeriod>([horizon, ...available])];
  if (choices.length === 1) {
    return (
      <span className={styles.horizonLabel}>{HORIZON_LABELS[horizon]}</span>
    );
  }
  return (
    <div className={styles.horizonSwitch} aria-label="Горизонт отчёта">
      {choices.map((choice) => (
        <button
          key={choice}
          className={choice === horizon ? styles._selected : ""}
          type="button"
          onClick={() => {
            onChange(choice);
          }}
        >
          {HORIZON_LABELS[choice]}
        </button>
      ))}
    </div>
  );
}

function ActionPlan({
  brief,
  report,
  onOpenGoal,
}: {
  brief: GoalActionBrief;
  report: GoalWeeklyReport;
  onOpenGoal: (goalId: string) => void;
}): JSX.Element {
  const primary = brief.moves.at(0);
  const goals = new Map(report.goals.map((goal) => [goal.goalId, goal]));
  return (
    <div className={styles.actionPlan}>
      <header className={styles.planIntro}>
        <span>{weekLabel(report.periodStart)}</span>
        <h1>План на неделю</h1>
        <p>{brief.outcome}</p>
      </header>
      {primary !== undefined && (
        <div
          className={
            brief.risk === null
              ? `${styles.planGrid} ${styles._solo}`
              : styles.planGrid
          }
        >
          <article className={styles.primaryMove}>
            <div className={styles.moveMeta}>
              <span>01 · главный рычаг</span>
              <CertaintyTag certainty={primary.certainty} />
            </div>
            <h2>{primary.action}</h2>
            <p>{primary.why}</p>
            <div className={styles.doneWhen}>
              <span>Готово, когда</span>
              <strong>{primary.doneWhen}</strong>
            </div>
            <GoalLinks
              goalIds={primary.goalIds}
              goals={goals}
              onOpenGoal={onOpenGoal}
            />
          </article>
          {brief.risk !== null && (
            <aside className={styles.planAside}>
              <div className={styles.riskBrief}>
                <div className={styles.moveMeta}>
                  <span>Главный риск</span>
                  <CertaintyTag certainty={brief.risk.certainty} />
                </div>
                <strong>{brief.risk.problem}</strong>
                <p>
                  <b>Ответ:</b> {brief.risk.response}
                </p>
              </div>
            </aside>
          )}
        </div>
      )}
      {brief.risk !== null && (
        <div className={styles.mobileRisk}>
          <div className={styles.moveMeta}>
            <span>Главный риск</span>
            <CertaintyTag certainty={brief.risk.certainty} />
          </div>
          <strong>{brief.risk.problem}</strong>
          <p>
            <b>Ответ:</b> {brief.risk.response}
          </p>
        </div>
      )}
      {brief.moves.length > 1 && (
        <ol className={styles.secondaryMoves}>
          {brief.moves.slice(1).map((move, index) => (
            <li key={move.action}>
              <span>0{index + 2}</span>
              <div>
                <CertaintyTag certainty={move.certainty} />
                <strong>{move.action}</strong>
                <p>
                  <b>Готово, когда:</b> {move.doneWhen}
                </p>
                <details>
                  <summary>Почему это в плане</summary>
                  <p>{move.why}</p>
                </details>
              </div>
              <GoalLinks
                goalIds={move.goalIds}
                goals={goals}
                onOpenGoal={onOpenGoal}
              />
            </li>
          ))}
        </ol>
      )}
      {brief.stopDoing !== null && (
        <div className={styles.stopDoing}>
          <span>Не делать на этой неделе</span>
          <strong>{brief.stopDoing.text}</strong>
          <p>{brief.stopDoing.why}</p>
          <CertaintyTag certainty={brief.stopDoing.certainty} />
        </div>
      )}
      <GoalPulse report={report} onOpenGoal={onOpenGoal} />
    </div>
  );
}

function GoalLinks({
  goalIds,
  goals,
  onOpenGoal,
}: {
  goalIds: readonly string[];
  goals: ReadonlyMap<string, GoalWeeklyAnalysis>;
  onOpenGoal: (goalId: string) => void;
}): JSX.Element {
  return (
    <div className={styles.moveGoals}>
      {goalIds.map((goalId) => {
        const goal = goals.get(goalId);
        return (
          <button
            key={goalId}
            aria-label={
              goal === undefined
                ? "Открыть цель"
                : `Открыть цель: ${goal.projectName} — ${goal.description}`
            }
            type="button"
            onClick={() => {
              onOpenGoal(goalId);
            }}
          >
            {goal === undefined
              ? "Цель"
              : `${goal.projectName} · ${compactText(goal.description, 45)}`}
          </button>
        );
      })}
    </div>
  );
}

function CertaintyTag({
  certainty,
}: {
  certainty: EvidenceCertainty;
}): JSX.Element {
  return (
    <small className={`${styles.certaintyTag} ${styles[`_${certainty}`]}`}>
      {BRIEF_CERTAINTY_LABELS[certainty]}
    </small>
  );
}

function GoalPulse({
  report,
  onOpenGoal,
}: {
  report: GoalWeeklyReport;
  onOpenGoal: (goalId: string) => void;
}): JSX.Element {
  const goals = [...report.goals].sort(
    (a, b) =>
      TRAJECTORY_ORDER[a.state.trajectory] -
      TRAJECTORY_ORDER[b.state.trajectory],
  );
  return (
    <details className={styles.goalPulse}>
      <summary>
        <span>Пульс всех целей</span>
        <small>{goals.length}</small>
      </summary>
      <div>
        {goals.map((goal) => (
          <button
            key={goal.goalId}
            type="button"
            onClick={() => {
              onOpenGoal(goal.goalId);
            }}
          >
            <span>{TRAJECTORY_SIGNS[goal.state.trajectory]}</span>
            <div>
              <strong>
                {goal.projectName} · {compactText(goal.description, 72)}
              </strong>
              <small>{compactText(goal.state.weeklyChange, 100)}</small>
            </div>
          </button>
        ))}
      </div>
    </details>
  );
}

function ReportNav({
  report,
  scope,
  onChange,
}: {
  report: GoalWeeklyReport;
  scope: Scope;
  onChange: (projectId: string) => void;
}): JSX.Element {
  return (
    <nav className={styles.reportNav} aria-label="Разделы отчёта">
      <button
        className={scope.projectId === "" ? styles._selected : ""}
        type="button"
        onClick={() => {
          onChange("");
        }}
      >
        Общий обзор
      </button>
      {report.projects.map((project) => (
        <button
          key={project.projectId}
          className={
            scope.projectId === project.projectId ? styles._selected : ""
          }
          type="button"
          onClick={() => {
            onChange(project.projectId);
          }}
        >
          <span className={styles.projectDot} />
          {project.projectName}
          <small>{TRAJECTORY_SIGNS[project.trajectory]}</small>
        </button>
      ))}
    </nav>
  );
}

function Overview({
  report,
  linkStates,
  onOpenGoal,
  onDecision,
}: {
  report: GoalWeeklyReport;
  linkStates: readonly GoalLinkState[];
  onOpenGoal: (goalId: string) => void;
  onDecision: (
    id: string,
    decision: Exclude<GoalLinkDecision, "suggested">,
  ) => Promise<void>;
}): JSX.Element {
  const overview = report.overview;
  return (
    <article className={styles.content}>
      <SectionHead
        eyebrow="Вся картина"
        title="Что действительно изменилось за неделю"
      />
      <InsightSection
        empty="Подтверждённого продвижения по фактам пока нет."
        insights={overview.confirmedProgress}
        title="Что приблизило к целям"
        onOpenGoal={onOpenGoal}
      />
      <div className={styles.overviewGrid}>
        <InsightSection
          compact
          empty="Цели без отдельного сигнала риска."
          insights={overview.risks}
          title="Где требуется внимание"
          onOpenGoal={onOpenGoal}
        />
        <InsightSection
          compact
          empty="Активность без результата не выделена."
          insights={overview.activityWithoutResult}
          title="Где действие ещё не стало результатом"
          onOpenGoal={onOpenGoal}
        />
      </div>
      <div className={styles.overviewGrid}>
        <InsightSection
          compact
          empty="Конкуренция за внимание не подтверждена."
          insights={overview.conflicts}
          title="Конкуренция за внимание"
          onOpenGoal={onOpenGoal}
        />
        <InsightSection
          compact
          empty="Межпроектные зависимости не подтверждены."
          insights={overview.dependencies}
          title="Зависимости и закономерности"
          onOpenGoal={onOpenGoal}
        />
      </div>
      <section className={styles.changeFocus}>
        <div>
          <span>Относительно прошлой недели</span>
          <p>{overview.changeVsPreviousWeek}</p>
        </div>
        <div>
          <span>Лучший общий рычаг</span>
          <p>{overview.nextFocus}</p>
        </div>
      </section>
      {report.suggestedLinks.length > 0 && (
        <RelationList
          proposals={report.suggestedLinks}
          states={linkStates}
          onDecision={onDecision}
        />
      )}
    </article>
  );
}

function InsightSection({
  title,
  insights,
  empty,
  onOpenGoal,
  compact = false,
}: {
  title: string;
  insights: readonly GoalReportInsight[];
  empty: string;
  onOpenGoal: (goalId: string) => void;
  compact?: boolean;
}): JSX.Element {
  return (
    <section className={compact ? styles.insightPanel : styles.insightSection}>
      <h2>{title}</h2>
      {insights.length === 0 ? (
        <p className={styles.noRows}>{empty}</p>
      ) : (
        <div className={styles.insightList}>
          {insights.map((insight) => (
            <article
              key={`${insight.title}\0${insight.detail}`}
              className={styles.insight}
            >
              <div>
                <span>{CERTAINTY_LABELS[insight.certainty]}</span>
                <h3>{insight.title}</h3>
                <p>{insight.detail}</p>
              </div>
              <details>
                <summary>
                  Основания · {Math.max(1, insight.sourceRefs.length)}
                </summary>
                <p>{insight.evidence}</p>
              </details>
              {insight.goalIds.at(0) !== undefined && (
                <button
                  type="button"
                  onClick={() => {
                    const id = insight.goalIds.at(0);
                    if (id !== undefined) {
                      onOpenGoal(id);
                    }
                  }}
                >
                  Открыть цель →
                </button>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function ProjectReport({
  project,
  goals,
  goal,
  onGoalChange,
}: {
  project: GoalProjectAnalysis;
  goals: readonly GoalWeeklyAnalysis[];
  goal: GoalWeeklyAnalysis | undefined;
  onGoalChange: (goalId: string) => void;
}): JSX.Element {
  return (
    <article className={styles.content}>
      <header className={styles.projectHead}>
        <div>
          <span>Проект</span>
          <h1>{project.projectName}</h1>
          <p>{project.weeklyOutcome}</p>
        </div>
        <Trajectory trajectory={project.trajectory} />
      </header>
      <div className={styles.projectSynthesis}>
        <Summary label="Состояние целей" text={project.goalStates} />
        <Summary label="Действия и вклад" text={project.actionsContribution} />
        <Summary label="Изменение результата" text={project.resultChanges} />
        <Summary label="Препятствия" text={project.obstacles} />
        <Summary label="Конфликтующие активности" text={project.conflicts} />
        <Summary
          label="Приоритеты проекта"
          text={project.nextWeekPriorities.join("\n")}
        />
      </div>
      <nav className={styles.goalNav} aria-label="Цели проекта">
        {goals.map((candidate) => (
          <button
            key={candidate.goalId}
            className={
              candidate.goalId === goal?.goalId ? styles._selected : ""
            }
            type="button"
            onClick={() => {
              onGoalChange(candidate.goalId);
            }}
          >
            <span>{TRAJECTORY_SIGNS[candidate.state.trajectory]}</span>
            {candidate.description}
          </button>
        ))}
      </nav>
      {goal === undefined ? (
        <div className={styles.emptyGoal}>
          В проекте нет целей этого горизонта.
        </div>
      ) : (
        <GoalDetail goal={goal} />
      )}
    </article>
  );
}

function GoalDetail({ goal }: { goal: GoalWeeklyAnalysis }): JSX.Element {
  const influenced = goal.actions.filter(
    (action) => action.contribution !== "unconfirmed",
  );
  const unconfirmed = goal.actions.filter(
    (action) => action.contribution === "unconfirmed",
  );
  return (
    <section className={styles.goalDetail}>
      <header className={styles.goalHead}>
        <span>Выбранная цель</span>
        <h2>{goal.description}</h2>
        <p className={styles.criterion}>
          <strong>Готово, когда</strong>
          {goal.completionCriterion}
        </p>
        <div className={styles.goalState}>
          <Trajectory trajectory={goal.state.trajectory} />
          <StateValue label="Изменение недели" text={goal.state.weeklyChange} />
          <StateValue label="Подтверждено сейчас" text={goal.state.current} />
          <StateValue label="Прогноз" text={goal.state.forecast} />
          <StateValue
            label="Ближайшая точка"
            text={goal.state.nextCheckpoint}
          />
        </div>
      </header>
      <ProgressView progress={goal.progress} />
      <div className={styles.actionColumns}>
        <ActionList actions={influenced} title="Повлияло на результат" />
        <ActionList
          actions={unconfirmed}
          title="Активность без доказанной связи"
        />
      </div>
      <section className={styles.dynamics}>
        <h3>Динамика и траектория</h3>
        <div className={styles.history}>
          {goal.history.map((point) => (
            <article key={point.label}>
              <span>{point.label}</span>
              <strong>{point.actual}</strong>
              <p>{point.evidence}</p>
            </article>
          ))}
        </div>
        <div className={styles.analysisGrid}>
          <Summary
            label="Результат прошлой рекомендации"
            text={goal.previousRecommendationResult}
          />
          <Summary label="Почему изменилось" text={goal.changeExplanation} />
          <Summary label="Главное ограничение" text={goal.constraint} />
        </div>
      </section>
      <section className={styles.recommendation}>
        <span>Рекомендация ИИ</span>
        <div>
          {goal.recommendation.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </div>
      </section>
      <section className={styles.priorities}>
        <h3>Не более трёх действий следующей недели</h3>
        <ol>
          {goal.priorities.map((priority, index) => (
            <li key={priority.action}>
              <span>0{index + 1}</span>
              <div>
                <h4>{priority.action}</h4>
                <p>{priority.whyNow}</p>
                <dl>
                  <div>
                    <dt>Ожидаемый вклад</dt>
                    <dd>{priority.expectedContribution}</dd>
                  </div>
                  <div>
                    <dt>Свидетельство</dt>
                    <dd>{priority.evidenceNextWeek}</dd>
                  </div>
                  <div>
                    <dt>Риск</dt>
                    <dd>{priority.risk}</dd>
                  </div>
                </dl>
              </div>
            </li>
          ))}
        </ol>
      </section>
      {goal.unknowns.length > 0 && (
        <section className={styles.unknowns}>
          <h3>Чего не хватает и что начать фиксировать</h3>
          <ul>
            {goal.unknowns.map((unknown) => (
              <li key={unknown}>{unknown}</li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

function ProgressView({ progress }: { progress: GoalProgress }): JSX.Element {
  return (
    <section className={`${styles.progress} ${styles[`_${progress.kind}`]}`}>
      <div className={styles.progressHead}>
        <div>
          <span>Модель прогресса</span>
          <h3>{PROGRESS_LABELS[progress.kind]}</h3>
        </div>
        <details>
          <summary>Как это читать</summary>
          <p>{progress.explanation}</p>
        </details>
      </div>
      {progress.kind === "numeric" && (
        <div className={styles.numericProgress}>
          <StateValue label="Факт" text={progress.actual} />
          <span>→</span>
          <StateValue label="Нужно" text={progress.required} />
          <span>→</span>
          <StateValue label="Прогноз" text={progress.forecast} />
        </div>
      )}
      {progress.kind === "project" && (
        <div className={styles.milestones}>
          {progress.completed.map((item) => (
            <span key={item} className={styles._done}>
              {item}
            </span>
          ))}
          <span className={styles._current}>{progress.current}</span>
          <span>{progress.next}</span>
        </div>
      )}
      {progress.kind === "system" && (
        <div className={styles.systemProgress}>
          <StateValue label="Стандарт" text={progress.standard} />
          <StateValue label="Окно" text={progress.window} />
          <StateValue label="Наблюдение" text={progress.observed} />
        </div>
      )}
      {progress.kind === "research" && (
        <div className={styles.researchProgress}>
          <TextList label="Закрытые вопросы" rows={progress.closedQuestions} />
          <TextList
            label="Проверенные гипотезы"
            rows={progress.testedHypotheses}
          />
          <TextList label="Принятые решения" rows={progress.decisions} />
        </div>
      )}
      {progress.kind === "composite" && (
        <div className={styles.compositeProgress}>
          {progress.results.map((result) => (
            <article key={result.label}>
              <span>{result.label}</span>
              <strong>{result.state}</strong>
              <p>{result.evidence}</p>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function ActionList({
  actions,
  title,
}: {
  actions: readonly GoalAction[];
  title: string;
}): JSX.Element {
  return (
    <section className={styles.actionList}>
      <h3>{title}</h3>
      {actions.length === 0 ? (
        <p className={styles.noRows}>Свидетельств для этого блока нет.</p>
      ) : (
        actions.map((action) => (
          <article key={`${action.title}\0${action.evidence}`}>
            <div>
              <span>{CERTAINTY_LABELS[action.certainty]}</span>
              <h4>{action.title}</h4>
              <p>{action.relation}</p>
            </div>
            <details>
              <summary>
                Основания · {Math.max(1, action.sourceRefs.length)}
              </summary>
              <p>{action.evidence}</p>
            </details>
          </article>
        ))
      )}
    </section>
  );
}

function RelationList({
  proposals,
  states,
  onDecision,
}: {
  proposals: readonly GoalLinkProposal[];
  states: readonly GoalLinkState[];
  onDecision: (
    id: string,
    decision: Exclude<GoalLinkDecision, "suggested">,
  ) => Promise<void>;
}): JSX.Element {
  return (
    <section className={styles.relations}>
      <SectionHead eyebrow="Обучение анализа" title="Нужно подтвердить связи" />
      <div>
        {proposals.map((proposal) => (
          <Relation
            key={proposal.id}
            proposal={proposal}
            state={states.find((item) => item.id === proposal.id)}
            onDecision={onDecision}
          />
        ))}
      </div>
    </section>
  );
}

function Relation({
  proposal,
  state,
  onDecision,
}: {
  proposal: GoalLinkProposal;
  state: GoalLinkState | undefined;
  onDecision: (
    id: string,
    decision: Exclude<GoalLinkDecision, "suggested">,
  ) => Promise<void>;
}): JSX.Element {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const decision = state?.decision ?? "suggested";
  async function decide(next: Exclude<GoalLinkDecision, "suggested">) {
    setSaving(true);
    setError("");
    try {
      await onDecision(proposal.id, next);
    } catch {
      setError("Решение не сохранилось — повторите ещё раз");
    } finally {
      setSaving(false);
    }
  }
  return (
    <article className={styles.relation}>
      <div className={styles.relationArrow}>
        <span>
          {proposal.kind === "task-goal" ? "Задача" : "Месячная цель"}
        </span>
        <strong>{proposal.sourceLabel}</strong>
        <b>→</b>
        <span>Цель</span>
        <strong>{proposal.targetGoalLabel}</strong>
      </div>
      <p>{proposal.reason}</p>
      <details>
        <summary>Основания · {Math.max(1, proposal.sourceRefs.length)}</summary>
        <p>{proposal.evidence}</p>
      </details>
      <div className={styles.relationActions}>
        {decision !== "suggested" && (
          <span>
            {decision === "confirmed"
              ? "Связь подтверждена"
              : "Предложение отклонено"}
          </span>
        )}
        <button
          disabled={saving || decision === "confirmed"}
          type="button"
          onClick={() => {
            void decide("confirmed");
          }}
        >
          Подтвердить
        </button>
        <button
          disabled={saving || decision === "rejected"}
          type="button"
          onClick={() => {
            void decide("rejected");
          }}
        >
          Отклонить
        </button>
      </div>
      {error !== "" && <p className={styles.inlineError}>{error}</p>}
    </article>
  );
}

function Trajectory({
  trajectory,
}: {
  trajectory: GoalTrajectory;
}): JSX.Element {
  return (
    <div
      className={`${styles.trajectory} ${styles[TRAJECTORY_CLASSES[trajectory]]}`}
    >
      <span>Траектория</span>
      <strong>{TRAJECTORY_LABELS[trajectory]}</strong>
    </div>
  );
}

function StateValue({
  label,
  text,
}: {
  label: string;
  text: string;
}): JSX.Element {
  return (
    <div className={styles.stateValue}>
      <span>{label}</span>
      <strong>{text}</strong>
    </div>
  );
}

function Summary({
  label,
  text,
}: {
  label: string;
  text: string;
}): JSX.Element {
  return (
    <div className={styles.summary}>
      <span>{label}</span>
      <p>{text.trim() || "Данных пока нет."}</p>
    </div>
  );
}

function TextList({
  label,
  rows,
}: {
  label: string;
  rows: readonly string[];
}): JSX.Element {
  return (
    <div>
      <span>{label}</span>
      {rows.length === 0 ? (
        <p>Подтверждённых данных пока нет</p>
      ) : (
        <ul>
          {rows.map((row) => (
            <li key={row}>{row}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SectionHead({
  eyebrow,
  title,
}: {
  eyebrow: string;
  title: string;
}): JSX.Element {
  return (
    <header className={styles.sectionHead}>
      <span>{eyebrow}</span>
      <h1>{title}</h1>
    </header>
  );
}

function ReportSkeleton(): JSX.Element {
  return (
    <div className={styles.skeleton} aria-label="Отчёт загружается">
      <Loading rows={2} />
      <div>
        <Loading rows={3} />
      </div>
      <Loading rows={5} />
    </div>
  );
}

function fragmentState(hash: string): FragmentState {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const rawWeek = params.get("week");
  const rawHorizon = params.get("horizon");
  return {
    key: params.get("key") ?? "",
    horizon: rawHorizon === "month" ? "month" : "year",
    projectId: params.get("project") ?? "",
    goalId: params.get("goal") ?? "",
    ...(rawWeek !== null && isDay(rawWeek) ? { week: rawWeek } : {}),
  };
}

function writeFragment(fragment: FragmentState): void {
  const params = new URLSearchParams();
  if (fragment.key !== "") {
    params.set("key", fragment.key);
  }
  params.set("horizon", fragment.horizon);
  if (fragment.week !== undefined) {
    params.set("week", fragment.week);
  }
  if (fragment.projectId !== "") {
    params.set("project", fragment.projectId);
  }
  if (fragment.goalId !== "") {
    params.set("goal", fragment.goalId);
  }
  const next = `#${params.toString()}`;
  if (window.location.hash !== next) {
    window.history.replaceState(null, "", next);
  }
}

function validAccessKey(key: string): boolean {
  return /^[A-Za-z0-9_-]{20,}$/.test(key);
}

function scopeFor(report: GoalWeeklyReport, wanted: Scope): Scope {
  if (wanted.projectId === "") {
    return { projectId: "", goalId: "" };
  }
  const project = report.projects.find(
    (candidate) => candidate.projectId === wanted.projectId,
  );
  if (project === undefined) {
    return { projectId: "", goalId: "" };
  }
  const goals = report.goals.filter(
    (goal) => goal.projectId === project.projectId,
  );
  const goal = goals.find((candidate) => candidate.goalId === wanted.goalId);
  return {
    projectId: project.projectId,
    goalId: goal?.goalId ?? goals.at(0)?.goalId ?? "",
  };
}

function replaceLinkState(
  states: readonly GoalLinkState[],
  changed: GoalLinkState,
): GoalLinkState[] {
  return [...states.filter((state) => state.id !== changed.id), changed];
}

function instantLabel(instant: string): string {
  return INSTANT_FORMAT.format(new Date(instant));
}

const INSTANT_FORMAT = new Intl.DateTimeFormat("ru-RU", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "Europe/Moscow",
});
const HORIZON_LABELS: Record<GoalPeriod, string> = {
  year: "Годовой отчёт",
  month: "Месячный отчёт",
};
const TRAJECTORY_LABELS: Record<GoalTrajectory, string> = {
  "on-track": "по плану",
  "at-risk": "под риском",
  "off-track": "отстаём",
  unknown: "данных недостаточно",
};
const TRAJECTORY_SIGNS: Record<GoalTrajectory, string> = {
  "on-track": "●",
  "at-risk": "▲",
  "off-track": "◆",
  unknown: "○",
};
const TRAJECTORY_ORDER: Record<GoalTrajectory, number> = {
  "off-track": 0,
  "at-risk": 1,
  unknown: 2,
  "on-track": 3,
};
const BRIEF_CERTAINTY_LABELS: Record<EvidenceCertainty, string> = {
  fact: "основание: факт",
  inference: "основание: вывод",
  hypothesis: "основание: гипотеза",
  unknown: "данных недостаточно",
};
const TRAJECTORY_CLASSES: Record<GoalTrajectory, string> = {
  "on-track": "_onTrack",
  "at-risk": "_atRisk",
  "off-track": "_offTrack",
  unknown: "_unknown",
};
const CERTAINTY_LABELS: Record<GoalAction["certainty"], string> = {
  fact: "факт",
  inference: "обоснованный вывод",
  hypothesis: "гипотеза",
  unknown: "данных нет",
};
const PROGRESS_LABELS: Record<GoalProgress["kind"], string> = {
  numeric: "Фактическая метрика и траектория",
  project: "Принятые результаты и вехи",
  system: "Соблюдение стандарта во времени",
  research: "Вопросы, гипотезы и решения",
  composite: "Независимые составные результаты",
};

export const onlyForTesting = {
  ReportContent,
  fragmentState,
  replaceLinkState,
  scopeFor,
};
