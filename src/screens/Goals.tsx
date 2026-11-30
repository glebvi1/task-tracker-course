import { type JSX, type SyntheticEvent, useState } from "react";

import type { Day, Goal, GoalPeriod, Project } from "#src/domain/model.ts";
import { useSnapshot, useStore } from "#src/store/store.tsx";
import { Button } from "#src/ui/Button.tsx";
import { Checkbox } from "#src/ui/Checkbox.tsx";
import { ProjectTag } from "#src/ui/ProjectTag.tsx";
import {
  IconChevronDown,
  IconClose,
  IconPlus,
  IconTrash,
} from "#src/ui/icon.tsx";

import styles from "./Goals.module.scss";

export function Goals({
  period,
  startsOn,
}: {
  period: GoalPeriod;
  startsOn: Day;
}): JSX.Element {
  const { goals, projects } = useSnapshot();
  const [adding, setAdding] = useState(false);
  const review = goalReview(goals, period, startsOn);
  const availableProjects = projects.filter(
    (project) => !project.archived && !project.system,
  );
  const label = period === "month" ? "Цели месяца" : "Цели года";

  return (
    <section className={styles.root}>
      <div className={styles.head}>
        <div>
          <h2 className={styles.title}>{label}</h2>
          <p className={styles.note}>
            Сверяйтесь с результатом и отмечайте достигнутое.
          </p>
        </div>
        {!adding && (
          <Button
            disabled={availableProjects.length === 0}
            onClick={() => {
              setAdding(true);
            }}
          >
            <IconPlus />
            Добавить цель
          </Button>
        )}
      </div>

      {review.active.length + review.done.length > 0 && (
        <div className={styles.tally} aria-label="Сводка целей">
          <span className={styles.tallyItem}>
            <strong>{review.active.length}</strong>
            <span>в работе</span>
          </span>
          <span className={styles.tallyItem}>
            <strong>{review.done.length}</strong>
            <span>достигнуто</span>
          </span>
        </div>
      )}

      {adding && (
        <GoalForm
          period={period}
          projects={availableProjects}
          startsOn={startsOn}
          onClose={() => {
            setAdding(false);
          }}
        />
      )}

      {review.active.length === 0 && review.done.length === 0 && !adding && (
        <div className={styles.empty}>
          <strong>Целей на этот период ещё нет</strong>
          <span>
            Свяжите результат с проектом и заранее определите, что значит
            «готово».
          </span>
        </div>
      )}

      {review.active.length > 0 && (
        <div className={styles.group}>
          <div className={styles.groupHead}>
            <h3>В работе</h3>
            <span>{review.active.length}</span>
          </div>
          <div className={styles.list}>
            {review.active.map((goal) => (
              <GoalRow key={goal.id} goal={goal} projects={projects} />
            ))}
          </div>
        </div>
      )}

      {review.done.length > 0 && (
        <details className={styles.done}>
          <summary className={styles.doneSummary}>
            <span>Достигнутые</span>
            <span className={styles.doneCount}>{review.done.length}</span>
            <span className={styles.chevron}>
              <IconChevronDown />
            </span>
          </summary>
          <div className={styles.list}>
            {review.done.map((goal) => (
              <GoalRow key={goal.id} goal={goal} projects={projects} />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

function GoalForm({
  period,
  startsOn,
  projects,
  onClose,
}: {
  period: GoalPeriod;
  startsOn: Day;
  projects: readonly Project[];
  onClose: () => void;
}): JSX.Element {
  const { createGoal } = useStore();
  const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
  const [description, setDescription] = useState("");
  const [criterion, setCriterion] = useState("");
  const valid =
    projectId.length > 0 &&
    description.trim().length > 0 &&
    criterion.trim().length > 0;

  function onSubmit(e: SyntheticEvent): void {
    e.preventDefault();
    if (!valid) {
      return;
    }
    void createGoal({
      projectId,
      period,
      startsOn,
      description: description.trim(),
      completionCriterion: criterion.trim(),
    });
    onClose();
  }

  return (
    <form className={styles.form} onSubmit={onSubmit}>
      <div className={styles.formHead}>
        <span className={styles.formTitle}>Новая цель</span>
        <button
          className={styles.iconAction}
          aria-label="Закрыть форму"
          type="button"
          onClick={onClose}
        >
          <IconClose />
        </button>
      </div>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Проект</span>
        <select
          className={styles.select}
          value={projectId}
          onChange={(e) => {
            setProjectId(e.target.value);
          }}
        >
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Что хотим получить</span>
        <textarea
          className={styles.textarea}
          maxLength={800}
          placeholder="Например: запустить новую версию трекера"
          rows={2}
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
          }}
        />
      </label>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Готово, когда</span>
        <textarea
          className={styles.textarea}
          maxLength={800}
          placeholder="Проверяемый результат без двусмысленности"
          rows={4}
          value={criterion}
          onChange={(e) => {
            setCriterion(e.target.value);
          }}
        />
      </label>
      <div className={styles.formActions}>
        <Button variant="ghost" onClick={onClose}>
          Отмена
        </Button>
        <Button disabled={!valid} type="submit" variant="primary">
          Сохранить цель
        </Button>
      </div>
    </form>
  );
}

function GoalRow({
  goal,
  projects,
}: {
  goal: Goal;
  projects: readonly Project[];
}): JSX.Element {
  const { updateGoal, deleteGoal } = useStore();
  const [editing, setEditing] = useState(false);
  const [projectId, setProjectId] = useState(goal.projectId);
  const [description, setDescription] = useState(goal.description);
  const [criterion, setCriterion] = useState(goal.completionCriterion);
  const project = projects.find(({ id }) => id === goal.projectId);
  const projectOptions = projects.filter(
    (candidate) =>
      (!candidate.archived && !candidate.system) || candidate.id === projectId,
  );
  const done = goal.status === "done";

  function onDelete(): void {
    const sure = window.confirm(`Удалить цель «${goal.description}»?`);
    if (sure) {
      void deleteGoal(goal.id);
    }
  }

  function onSave(e: SyntheticEvent): void {
    e.preventDefault();
    const nextDescription = description.trim();
    const nextCriterion = criterion.trim();
    if (
      projectId.length === 0 ||
      nextDescription.length === 0 ||
      nextCriterion.length === 0
    ) {
      return;
    }
    void updateGoal(goal.id, {
      projectId,
      description: nextDescription,
      completionCriterion: nextCriterion,
    });
    setEditing(false);
  }

  function cancelEditing(): void {
    setProjectId(goal.projectId);
    setDescription(goal.description);
    setCriterion(goal.completionCriterion);
    setEditing(false);
  }

  if (editing) {
    return (
      <form className={styles.edit} onSubmit={onSave}>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Проект</span>
          <select
            className={styles.select}
            value={projectId}
            onChange={(e) => {
              setProjectId(e.target.value);
            }}
          >
            {projectOptions.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Что хотим получить</span>
          <textarea
            className={styles.textarea}
            maxLength={800}
            rows={2}
            value={description}
            onChange={(e) => {
              setDescription(e.target.value);
            }}
          />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Готово, когда</span>
          <textarea
            className={styles.textarea}
            maxLength={800}
            rows={4}
            value={criterion}
            onChange={(e) => {
              setCriterion(e.target.value);
            }}
          />
        </label>
        <div className={styles.formActions}>
          <Button variant="ghost" onClick={cancelEditing}>
            Отмена
          </Button>
          <Button type="submit" variant="primary">
            Сохранить
          </Button>
        </div>
      </form>
    );
  }

  const cls = done ? `${styles.card} ${styles._done}` : styles.card;
  return (
    <article className={cls}>
      <Checkbox
        checked={done}
        title={done ? "Вернуть цель в работу" : "Отметить цель достигнутой"}
        onToggle={() => {
          void updateGoal(goal.id, { status: done ? "active" : "done" });
        }}
      />
      <button
        className={styles.cardBody}
        aria-label={`Редактировать цель: ${goal.description}`}
        type="button"
        onClick={() => {
          setEditing(true);
        }}
      >
        {project !== undefined && (
          <span className={styles.project}>
            <ProjectTag
              id={project.id}
              name={project.name}
              muted={done}
              system={project.system}
            />
          </span>
        )}
        <span className={styles.description}>{goal.description}</span>
        <span className={styles.criterion}>
          <span className={styles.criterionLabel}>Готово, когда</span>
          <span>{goal.completionCriterion}</span>
        </span>
      </button>
      <button
        className={styles.iconAction}
        aria-label="Удалить цель"
        type="button"
        onClick={onDelete}
      >
        <IconTrash />
      </button>
    </article>
  );
}

function goalReview(
  goals: readonly Goal[],
  period: GoalPeriod,
  startsOn: Day,
): { active: Goal[]; done: Goal[] } {
  const own = goals.filter(
    (goal) => goal.period === period && goal.startsOn === startsOn,
  );
  const active = own.filter((goal) => goal.status === "active").sort(byCreated);
  const done = own.filter((goal) => goal.status === "done").sort(byCreated);
  return { active, done };
}

function byCreated(a: Goal, b: Goal): number {
  return a.createdAt.localeCompare(b.createdAt);
}

export const onlyForTesting = { goalReview };
