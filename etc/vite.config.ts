import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { build, defineConfig, type Plugin } from "vite";

// Конфиг лежит в `etc/`, поэтому корень проекта задаём явно — на директорию выше.
const root = fileURLToPath(new URL("..", import.meta.url));
const src = fileURLToPath(new URL("../src", import.meta.url));

// Нижняя граница браузеров. Телефоны годами не обновляются: у владельца приложение открывается в
// Яндекс Браузере на Chromium 87. Vite по умолчанию собирает под движки 2023 года и не понижает
// синтаксис новее; недостающие функции (не синтаксис) ставит `src/compat.ts`.
const LEGACY_TARGET = ["chrome87", "safari14", "firefox88", "edge88"];

export default defineConfig({
  root,
  // Не `public/`: это имя целиком игнорирует корневой `.gitignore` репозитория (там оно —
  // выход сборки соседних проектов), а манифест и иконки приложения — исходники.
  publicDir: fileURLToPath(new URL("../static", import.meta.url)),
  plugins: [react(), serviceWorker()],
  build: {
    target: LEGACY_TARGET,
    cssTarget: LEGACY_TARGET,
  },
  server: {
    port: 5174,
    // В разработке фронт на :5174, бэкенд (Fastify) на :3100. Проксируем `/api` на бэкенд,
    // чтобы запросы шли с того же origin и httpOnly-cookie сессии работала без CORS.
    proxy: {
      "/api": "http://127.0.0.1:3100",
    },
  },
  resolve: {
    // Дублируем subpath-import `#src/*` алиасом — на случай, если резолвер Vite
    // не подхватит `imports` из package.json.
    alias: [{ find: /^#src\//, replacement: `${src}/` }],
  },
  css: {
    preprocessorOptions: {
      // `loadPaths` позволяет писать `@use "ui/theme"` из любого модуля независимо от вложенности.
      scss: { loadPaths: [src] },
    },
  },
});

/**
 * Service worker собирается вторым проходом после приложения, одним файлом `sw.js` в корне
 * `dist`. Отдельно — потому что ему нужен список файлов готовой сборки (оболочка, которую он
 * кладёт в кэш) и версия, меняющаяся вместе с ними; внутри основной сборки этого списка ещё
 * нет. Имя без хеша обязательно: браузер проверяет обновление по постоянному адресу.
 */
function serviceWorker(): Plugin {
  let outDir = "";
  return {
    name: "tracker-service-worker",
    apply: "build",
    configResolved(resolved) {
      outDir = path.resolve(resolved.root, resolved.build.outDir);
    },
    async closeBundle() {
      const files = (await listed(outDir))
        .filter((file) => file !== "/sw.js" && !file.endsWith(".map"))
        .sort();
      const hash = createHash("sha256");
      // Исправление самого worker тоже образует новую версию кэша оболочки.
      hash.update(await readFile(path.join(src, "sw", "index.ts")));
      for (const file of files) {
        hash.update(file);
        hash.update(await readFile(path.join(outDir, file)));
      }
      const version = hash.digest("hex").slice(0, 12);
      await build({
        configFile: false,
        root,
        logLevel: "warn",
        publicDir: false,
        resolve: { alias: [{ find: /^#src\//, replacement: `${src}/` }] },
        define: {
          __SHELL__: JSON.stringify(files),
          __VERSION__: JSON.stringify(version),
        },
        build: {
          outDir,
          emptyOutDir: false,
          copyPublicDir: false,
          sourcemap: false,
          target: LEGACY_TARGET,
          lib: {
            entry: path.join(src, "sw", "index.ts"),
            formats: ["iife"],
            name: "trackerServiceWorker",
            fileName: () => "sw.js",
          },
        },
      });
    },
  };
}

async function listed(dir: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = entries.map(async (entry) => {
    const rel = `${prefix}/${entry.name}`;
    return entry.isDirectory()
      ? listed(path.join(dir, entry.name), rel)
      : [rel];
  });
  return (await Promise.all(nested)).flat();
}
