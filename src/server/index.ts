import { config, devDefaults } from "#src/server/config.ts";
import { closeDb, initDb } from "#src/server/db.ts";
import { initListenDb } from "#src/server/listen/store.ts";
import { startListenWorker } from "#src/server/listen/worker.ts";
import { errorText } from "#src/server/result.ts";
import { startScheduler } from "#src/server/schedule/clock.ts";
import { seed } from "#src/server/seed.ts";
import { startServer } from "#src/server/server.ts";

// Точка входа бэкенда: схема → засев → HTTP → бот → планировщик. Бот и планировщик
// выключаются рубильниками из окружения: два процесса не могут одновременно тянуть
// `getUpdates` одного бота, поэтому локальный второй запуск поднимают без них.

async function main(): Promise<void> {
  // Пароль и секрет из примера — это открытый вход. Проверяем до всего остального: сервис,
  // поднявшийся с ними наружу, чинить придётся уже вместе с последствиями.
  const weak = devDefaults();
  if (config.isProduction && weak.length > 0) {
    throw new Error(
      `в проде нельзя стартовать с локальными дефолтами: ${weak.join(", ")} — задай их в .env`,
    );
  }

  await initDb();
  await initListenDb();
  await seed();

  const app = await startServer();
  console.log(`tracker api слушает на http://localhost:${String(config.port)}`);

  const stops: (() => void)[] = [];
  if (config.enableScheduler) {
    stops.push(startScheduler());
  }
  if (config.enableListenWorker) {
    stops.push(startListenWorker());
  }

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void shutdown(app.close.bind(app), stops);
    });
  }
}

async function shutdown(
  closeServer: () => Promise<void>,
  stops: readonly (() => void)[],
): Promise<void> {
  try {
    for (const stop of stops) {
      stop();
    }
    await closeServer();
    await closeDb();
  } finally {
    process.exit(0);
  }
}

// Отказ на старте (нет базы, слабые секреты) должен читаться одной строкой и давать ненулевой
// код выхода: иначе Docker посчитает контейнер здоровым, а в логе останется стек-трейс.
void main().catch(function fatal(e: unknown) {
  console.error("tracker не поднялся:", errorText(e));
  process.exit(1);
});
