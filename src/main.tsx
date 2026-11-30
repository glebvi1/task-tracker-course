// Побочный импорт первым: недостающие в старых браузерах функции ставятся раньше, чем выполнится
// любой другой модуль приложения.
import "#src/compat.ts";
// Побочный импорт: глобальные стили и сброс — подключаются один раз на всё приложение.
import "#src/ui/global.scss";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import { App } from "#src/app.tsx";
import { ErrorBoundary } from "#src/ui/ErrorBoundary.tsx";

const root = document.getElementById("root");
if (root === null) {
  throw new Error("не найден контейнер #root");
}

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>,
);
