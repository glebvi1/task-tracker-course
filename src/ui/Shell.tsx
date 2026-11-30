import { type JSX, type MouseEvent, type ReactNode, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";

import { logout as serverLogout } from "#src/api/client.ts";
import type { Project } from "#src/domain/model.ts";
import { useHub } from "#src/listen/hub.ts";
import { pause, player } from "#src/listen/player.ts";
import {
  type Unsent,
  notify,
  unsentBeforeLogout,
  wipeDevice,
} from "#src/listen/sync.ts";
import { requestUpdate, updateStatus } from "#src/listen/updates.ts";
import { cancelRecording, voice } from "#src/listen/voice.ts";
import { Settings } from "#src/screens/Settings.tsx";
import { Confirm } from "#src/screens/listen/Confirm.tsx";
import { ListenToast } from "#src/screens/listen/ListenToast.tsx";
import { listenReturnPath } from "#src/screens/listen/memory.ts";
import { useStore } from "#src/store/store.tsx";

import { Logo } from "./Logo.tsx";
import { ProjectDot } from "./ProjectTag.tsx";
import styles from "./Shell.module.scss";
import { WorkspaceBar } from "./WorkspaceBar.tsx";
import {
  IconCalendar,
  IconChevronDown,
  IconClose,
  IconHeadphones,
  IconLogout,
  IconMentor,
  IconNote,
  IconProjects,
  IconSettings,
} from "./icon.tsx";

// Каркас приложения: тёмный сайдбар слева на десктопе, компактная шапка плюс нижние
// вкладки на телефоне. Единственный акцент в системе красит активный раздел — больше
// ничем активность не обозначается.
//
// Разделов четыре: проекты (с деревом внутри), календарь-обзор, недельные отчёты и «Слушать».
// Всё остальное — дневник, планирование — либо ушло в Телеграм, либо стало режимом поверх
// списков. «Слушать» стоит последним: это не про задачи, и между ними он не должен вставать.
export function Shell({
  children,
  tasksAvailable,
}: {
  children: ReactNode;
  /** Снапшот задач загружен. Без него (нет сети) настройкам нечего показывать. */
  tasksAvailable: boolean;
}): JSX.Element {
  const { failure, dismissFailure, logout, snapshot } = useStore();
  const update = useHub(updateStatus, (s) => s);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  // Открытость настроек — состояние каркаса, а не адрес: возвращаться в них кнопкой
  // «назад» незачем, а `/settings` в истории мешал бы ходить по проектам.
  const [settings, setSettings] = useState(false);
  const [unsent, setUnsent] = useState<Unsent | null>(null);
  const playing = useHub(player, (s) => s.playing);
  const onListen = pathname === "/listen" || pathname.startsWith("/listen/");

  function onLogout(): void {
    void (async () => {
      // Сначала отправить всё накопленное без сети; не вышло — предупредить, что пропадёт.
      const left = await unsentBeforeLogout(
        Object.keys(voice.get().recordings).length,
      );
      if (left.takeaways + left.recordings + left.links > 0) {
        setUnsent(left);
        return;
      }
      await leave();
    })();
  }

  async function leave(): Promise<void> {
    // Сначала сервер снимает вход, потом стирается устройство: без сети cookie осталась бы
    // жива, и после перезагрузки приложение открылось бы снова без пароля.
    const signedOut = await serverLogout().then(
      () => true,
      () => false,
    );
    if (!signedOut) {
      notify("Нет сети — выйти можно, когда связь вернётся");
      return;
    }
    pause();
    cancelRecording();
    await wipeDevice();
    await logout();
    // Полная перезагрузка, а не переход: в памяти страницы остались черновики, плеер и
    // очередь докачки прежнего входа.
    window.location.assign("/");
  }

  // Повторное нажатие на активную вкладку ведёт в библиотеку; с другой вкладки — туда, где был.
  const listenTarget = onListen ? "/listen" : listenReturnPath();

  return (
    <div className={styles.root}>
      <aside className={styles.sidebar}>
        <div className={styles.brand}>
          <Logo />
        </div>
        <span className={styles.navLabel}>Рабочее пространство</span>
        <nav className={styles.nav}>
          <ProjectTree projects={snapshot?.projects ?? []} />
          <NavLink
            className={({ isActive }: { isActive: boolean }) =>
              isActive ? `${styles.link} ${styles._on}` : styles.link
            }
            to="/calendar"
          >
            <span className={styles.linkIcon}>
              <IconCalendar />
            </span>
            Календарь
          </NavLink>
          <NavLink
            className={({ isActive }: { isActive: boolean }) =>
              isActive ? `${styles.link} ${styles._on}` : styles.link
            }
            to="/journal"
          >
            <span className={styles.linkIcon}>
              <IconNote />
            </span>
            Дневник
          </NavLink>
          <NavLink
            className={({ isActive }: { isActive: boolean }) =>
              isActive ? `${styles.link} ${styles._on}` : styles.link
            }
            to="/reports"
          >
            <span className={styles.linkIcon}>
              <IconMentor />
            </span>
            Отчёты
          </NavLink>
          <NavLink
            className={onListen ? `${styles.link} ${styles._on}` : styles.link}
            aria-label={playing ? "Слушать, идёт воспроизведение" : undefined}
            to={listenTarget}
          >
            <span className={styles.linkIcon}>
              <IconHeadphones />
            </span>
            Слушать
            {playing && <PlayingBars className={styles.linkBars} />}
          </NavLink>
        </nav>
        <div className={styles.foot}>
          {tasksAvailable && (
            <button
              className={styles.tool}
              type="button"
              onClick={() => {
                setSettings(true);
              }}
            >
              <span className={styles.linkIcon}>
                <IconSettings />
              </span>
              Настройки
            </button>
          )}
          <button className={styles.tool} type="button" onClick={onLogout}>
            <span className={styles.linkIcon}>
              <IconLogout />
            </span>
            Выйти
          </button>
        </div>
      </aside>

      <header className={styles.topbar}>
        <Logo />
        <div className={styles.topActions}>
          {tasksAvailable && (
            <button
              className={styles.topLogout}
              aria-label="Настройки"
              type="button"
              onClick={() => {
                setSettings(true);
              }}
            >
              <IconSettings />
            </button>
          )}
          <button
            className={styles.topLogout}
            aria-label="Выйти"
            type="button"
            onClick={onLogout}
          >
            <IconLogout />
          </button>
        </div>
      </header>

      <main className={styles.content}>
        {tasksAvailable && <WorkspaceBar />}
        {update.available && (
          <div className={styles.update} role="status">
            <span>
              {update.requested
                ? "Обновление ожидает окончания аудио. Сохраните текст и закройте редакторы."
                : "Доступно обновление"}
            </span>
            <button
              disabled={update.requested}
              type="button"
              onClick={requestUpdate}
            >
              {update.requested ? "Ожидание" : "Обновить"}
            </button>
          </div>
        )}
        <div
          className={
            pathname === "/reports"
              ? `${styles.inner} ${styles._report}`
              : styles.inner
          }
        >
          {children}
        </div>
      </main>

      {/* `data-bottom-bar`: меню «⋯» у нижней строки должно раскрываться над вкладками. */}
      <nav className={styles.tabs} data-bottom-bar>
        <NavLink
          className={({ isActive }: { isActive: boolean }) =>
            isActive ? `${styles.tab} ${styles._on}` : styles.tab
          }
          to="/projects"
        >
          <span className={styles.tabIcon}>
            <IconProjects />
          </span>
          Проекты
        </NavLink>
        <NavLink
          className={({ isActive }: { isActive: boolean }) =>
            isActive ? `${styles.tab} ${styles._on}` : styles.tab
          }
          to="/calendar"
        >
          <span className={styles.tabIcon}>
            <IconCalendar />
          </span>
          Календарь
        </NavLink>
        <NavLink
          className={({ isActive }: { isActive: boolean }) =>
            isActive ? `${styles.tab} ${styles._on}` : styles.tab
          }
          to="/journal"
        >
          <span className={styles.tabIcon}>
            <IconNote />
          </span>
          Дневник
        </NavLink>
        <NavLink
          className={({ isActive }: { isActive: boolean }) =>
            isActive ? `${styles.tab} ${styles._on}` : styles.tab
          }
          to="/reports"
        >
          <span className={styles.tabIcon}>
            <IconMentor />
          </span>
          Отчёты
        </NavLink>
        <NavLink
          className={onListen ? `${styles.tab} ${styles._on}` : styles.tab}
          aria-label={playing ? "Слушать, идёт воспроизведение" : undefined}
          to={listenTarget}
          onClick={(e: MouseEvent<HTMLAnchorElement>) => {
            if (onListen && pathname !== "/listen") {
              e.preventDefault();
              void navigate("/listen");
            }
          }}
        >
          <span className={styles.tabIcon}>
            <IconHeadphones />
            {playing && <PlayingBars className={styles.tabBars} />}
          </span>
          Слушать
        </NavLink>
      </nav>

      {settings && (
        <Settings
          onClose={() => {
            setSettings(false);
          }}
        />
      )}

      {unsent !== null && (
        <Confirm
          confirmLabel="Выйти всё равно"
          danger
          text={unsentText(unsent)}
          title="Не всё отправлено"
          onCancel={() => {
            setUnsent(null);
          }}
          onConfirm={() => {
            setUnsent(null);
            void leave();
          }}
        />
      )}

      <ListenToast />

      {failure !== null && (
        <div className={styles.toast} role="alert">
          <span className={styles.toastText}>{failure}</span>
          <button
            className={styles.toastClose}
            aria-label="Скрыть"
            type="button"
            onClick={dismissFailure}
          >
            <IconClose />
          </button>
        </div>
      )}
    </div>
  );
}

function PlayingBars({ className }: { className: string }): JSX.Element {
  return (
    <span className={className} aria-hidden>
      <span />
      <span />
      <span />
    </span>
  );
}

/** «На устройстве 2 вывода и 1 запись не отправлены — при выходе они пропадут». */
function unsentText(unsent: Unsent): string {
  const parts = [
    counted(unsent.takeaways, ["вывод", "вывода", "выводов"]),
    counted(unsent.recordings, ["запись", "записи", "записей"]),
    counted(unsent.links, ["ссылка", "ссылки", "ссылок"]),
  ].filter((p) => p !== "");
  const list =
    parts.length > 1
      ? `${parts.slice(0, -1).join(", ")} и ${parts.at(-1) ?? ""}`
      : (parts[0] ?? "");
  const total = unsent.takeaways + unsent.recordings + unsent.links;
  return `На устройстве ${list} не ${total === 1 ? "отправлен" : "отправлены"} — при выходе ${
    total === 1 ? "он пропадёт" : "они пропадут"
  }`;
}

function counted(n: number, forms: readonly [string, string, string]): string {
  if (n === 0) {
    return "";
  }
  const mod10 = n % 10;
  const mod100 = n % 100;
  const form =
    mod10 === 1 && mod100 !== 11
      ? forms[0]
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? forms[1]
        : forms[2];
  return `${String(n)} ${form}`;
}

export const onlyForTesting = { unsentText };

// ─── Дерево проектов ───────────────────────────────────────────────────────────

// Раскрытое состояние переживает перезагрузку: сайдбар — часть рабочего места, и
// схлопываться на каждый F5 он не должен.
const EXPANDED_KEY = "tracker.sidebar.projects";

function ProjectTree({
  projects,
}: {
  projects: readonly Project[];
}): JSX.Element {
  const [expanded, setExpanded] = useState(storedExpanded);

  // Архивные в дерево не попадают: архив — история, её место в списке проектов, а не
  // в постоянно открытой навигации.
  const live = projects.filter((p) => !p.archived);
  const own = live.filter((p) => !p.system);
  const system = live.filter((p) => p.system);

  function remember(next: boolean): void {
    setExpanded(next);
    window.localStorage.setItem(EXPANDED_KEY, next ? "1" : "0");
  }

  return (
    <div className={styles.tree}>
      <div className={styles.branch}>
        <NavLink
          className={({ isActive }: { isActive: boolean }) =>
            isActive ? `${styles.link} ${styles._on}` : styles.link
          }
          end
          to="/projects"
          onClick={() => {
            // Переход к списку заодно раскрывает дерево: клик по «Проектам» и означает
            // «покажи проекты», а не «покажи и спрячь».
            remember(true);
          }}
        >
          <span className={styles.linkIcon}>
            <IconProjects />
          </span>
          Проекты
          <span className={styles.count}>{own.length}</span>
        </NavLink>
        <button
          className={
            expanded ? `${styles.toggle} ${styles._open}` : styles.toggle
          }
          aria-label={expanded ? "Свернуть проекты" : "Развернуть проекты"}
          type="button"
          onClick={() => {
            remember(!expanded);
          }}
        >
          <IconChevronDown />
        </button>
      </div>

      {expanded && (
        <div className={styles.leaves}>
          {own.length === 0 && system.length === 0 && (
            <span className={styles.blank}>пока пусто</span>
          )}
          {own.map((p) => (
            <ProjectLink key={p.id} project={p} />
          ))}
          {system.length > 0 && (
            <>
              <span className={styles.systemHead}>служебные</span>
              {system.map((p) => (
                <ProjectLink key={p.id} project={p} />
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// Служебный проект приглушён и метки не имеет: смотреть на него каждый день незачем,
// а цветная точка ставила бы его в один ряд с настоящими проектами.
function ProjectLink({ project }: { project: Project }): JSX.Element {
  const base = project.system
    ? `${styles.leaf} ${styles._system}`
    : styles.leaf;
  return (
    <NavLink
      className={({ isActive }: { isActive: boolean }) =>
        isActive ? `${base} ${styles._on}` : base
      }
      title={project.name}
      to={`/projects/${project.id}`}
    >
      <ProjectDot id={project.id} muted={project.system} />
      <span className={styles.leafName}>{project.name}</span>
    </NavLink>
  );
}

function storedExpanded(): boolean {
  // По умолчанию развёрнуто: дерево в сайдбаре — главный смысл этой навигации.
  return window.localStorage.getItem(EXPANDED_KEY) !== "0";
}
