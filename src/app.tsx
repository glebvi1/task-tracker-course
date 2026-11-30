import { type JSX, useEffect, useRef, useState } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";

import { moscowDay, weekStart } from "#src/domain/time.ts";
import { useHub } from "#src/listen/hub.ts";
import { startListen } from "#src/listen/start.ts";
import { authorized as listenAuthorized, sync } from "#src/listen/sync.ts";
import { Calendar } from "#src/screens/Calendar.tsx";
import { Journal } from "#src/screens/Journal.tsx";
import { Login } from "#src/screens/Login.tsx";
import { NoNetwork } from "#src/screens/NoNetwork.tsx";
import { PlanningBar } from "#src/screens/PlanningBar.tsx";
import { Project } from "#src/screens/Project.tsx";
import { Projects } from "#src/screens/Projects.tsx";
import { JournalLink, LogLink, TaskLink } from "#src/screens/RecordLink.tsx";
import { Reports } from "#src/screens/Reports.tsx";
import { Listen } from "#src/screens/listen/Listen.tsx";
import {
  lastSection,
  listenReturnPath,
  rememberSection,
} from "#src/screens/listen/memory.ts";
import { PlanningProvider } from "#src/store/planning.tsx";
import { StoreProvider, useStore } from "#src/store/store.tsx";
import { Logo } from "#src/ui/Logo.tsx";
import { Shell } from "#src/ui/Shell.tsx";
import { Failure, Loading } from "#src/ui/State.tsx";

import styles from "./app.module.scss";

export function App(): JSX.Element {
  return (
    <Routes>
      <Route
        element={<Failure text="ИИ-отчёты отключены" />}
        path="/goal-report"
      />
      <Route
        element={
          <StoreProvider>
            <PrivateApp />
          </StoreProvider>
        }
        path="*"
      />
    </Routes>
  );
}

// Приватный вход решает вопросы по порядку: проверена ли сессия, есть ли доступ, пришёл ли
// снапшот. Раздел «Слушать» — исключение из последних двух: он работает на данных устройства
// и без сети, и с истёкшим входом, поэтому пароль не заслоняет плеер.
function PrivateApp(): JSX.Element {
  const { ready, authorized, offline, hadSession, snapshot, reload } =
    useStore();
  const { pathname } = useLocation();
  const listenReady = useHub(sync, (s) => s.ready);
  const listenCached = useHub(sync, (s) => s.library !== null);
  const listenUnauthorized = useHub(sync, (s) => s.unauthorized);
  const [wantLogin, setWantLogin] = useState(false);
  const [seenAuthorized, setSeenAuthorized] = useState(authorized);
  const [seenListenUnauthorized, setSeenListenUnauthorized] =
    useState(listenUnauthorized);
  const authorizedRef = useRef(authorized);

  // Вход состоялся — просьба войти выполнена. Состояние поправляется прямо в отрисовке, а не
  // эффектом: иначе между ними успел бы мелькнуть экран входа.
  if (seenAuthorized !== authorized) {
    setSeenAuthorized(authorized);
    if (authorized) {
      setWantLogin(false);
    }
  }
  // Просьбу войти из плашки «Слушать» выполняет и вход, после которого флаг задач не менялся:
  // сессия истекла только для раздела, и вернул её сам раздел.
  if (seenListenUnauthorized !== listenUnauthorized) {
    setSeenListenUnauthorized(listenUnauthorized);
    if (!listenUnauthorized) {
      setWantLogin(false);
    }
  }

  useEffect(() => {
    if (ready && (authorized || offline || hadSession)) {
      startListen();
    }
  }, [ready, authorized, offline, hadSession]);

  useEffect(() => {
    rememberSection(pathname);
  }, [pathname]);

  useEffect(() => {
    if (authorized && !authorizedRef.current) {
      listenAuthorized();
    }
    authorizedRef.current = authorized;
  }, [authorized]);

  if (!ready) {
    return <Splash />;
  }

  const listenRoute = pathname === "/listen" || pathname.startsWith("/listen/");

  if (wantLogin || (!authorized && !offline)) {
    // Истёкший вход не выбрасывает из «Слушать», пока на устройстве есть что слушать.
    // Ядро «Слушать» поднимается только там, где уже входили: на новом устройстве ждать его
    // незачем — сразу вход.
    if (!wantLogin && listenRoute && hadSession && !listenReady) {
      return <Splash />;
    }
    if (wantLogin || !listenRoute || !listenCached) {
      return <Login />;
    }
  }

  const login = (): void => {
    setWantLogin(true);
  };

  const tasks = (screen: JSX.Element): JSX.Element => {
    if (snapshot !== null) {
      return screen;
    }
    if (offline || !authorized) {
      return <NoNetwork />;
    }
    return (
      <Failure
        text="Данные не загрузились"
        onRetry={() => {
          void reload();
        }}
      />
    );
  };

  const routes = (
    <Routes>
      <Route element={<Start offline={offline} />} path="/" />
      <Route element={tasks(<Projects />)} path="/projects" />
      <Route element={tasks(<Project />)} path="/projects/:id" />
      <Route element={tasks(<TaskLink />)} path="/tasks/:id" />
      <Route element={tasks(<JournalLink />)} path="/journal/:id" />
      <Route element={tasks(<LogLink />)} path="/logs/:id" />
      {/* Период календаря — часть адреса: «назад» в браузере должно возвращать на
          прошлый месяц, а не выкидывать из раздела. */}
      <Route
        element={
          snapshot === null ? (
            tasks(<Loading />)
          ) : (
            <Navigate replace to={`/calendar/week/${weekStart(moscowDay())}`} />
          )
        }
        path="/calendar"
      />
      <Route element={tasks(<Calendar />)} path="/calendar/:mode/:anchor" />
      <Route element={tasks(<Reports />)} path="/reports" />
      <Route element={tasks(<Journal />)} path="/journal" />
      <Route element={<Navigate replace to="/reports" />} path="/mentor" />
      <Route element={<Listen onLogin={login} />} path="/listen/*" />
      <Route element={<Navigate replace to="/projects" />} path="*" />
    </Routes>
  );

  // Без снапшота задач планирование не поднимается вовсе: ему нечего выбирать, а экраны задач
  // в этом состоянии и так показывают «Нет сети».
  if (snapshot === null) {
    return <Shell tasksAvailable={false}>{routes}</Shell>;
  }

  // Планирование живёт над маршрутами: выбор задач должен переживать переход из проекта
  // в проект, иначе неделю не собрать. И над каркасом — потому что включается оно теперь
  // из окна настроек, которое живёт в сайдбаре, а не над содержимым.
  return (
    <PlanningProvider>
      <Shell tasksAvailable>
        <PlanningBar />
        {routes}
      </Shell>
    </PlanningProvider>
  );
}

/**
 * Стартовый экран — раздел, где человек был в прошлый раз. Без сети — всегда «Слушать»: задачи
 * без неё не открываются, а подкаст в метро — ровно то, ради чего приложение запускают.
 */
function Start({ offline }: { offline: boolean }): JSX.Element {
  if (offline) {
    return <Navigate replace to={listenReturnPath()} />;
  }
  const section = lastSection();
  if (section === "/listen") {
    return <Navigate replace to={listenReturnPath()} />;
  }
  return <Navigate replace to={section ?? "/projects"} />;
}

function Splash(): JSX.Element {
  return (
    <div className={styles.splash}>
      <Logo />
    </div>
  );
}
