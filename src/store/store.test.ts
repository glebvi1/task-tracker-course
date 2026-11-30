import { describe, expect, it } from "vitest";

import { ApiError } from "#src/api/client.ts";
import type { Snapshot } from "#src/domain/model.ts";

import { onlyForTesting as store } from "./store.tsx";

const { checkedRoutine, loginTransition } = store;

describe(checkedRoutine, () => {
  it("заменяет отметку только выбранной рутины и дня без дублей", () => {
    const snapshot: Snapshot = {
      routineChecks: [
        { id: "a:2026-10-26", routineId: "a", day: "2026-10-26", done: false },
        { id: "b:2026-10-26", routineId: "b", day: "2026-10-26", done: true },
        { id: "a:2026-10-27", routineId: "a", day: "2026-10-27", done: true },
      ],
    } as never;
    const checked = checkedRoutine(snapshot, "a", "2026-10-26", true);
    const unchecked = checkedRoutine(checked, "a", "2026-10-26", false);
    expect(checked.routineChecks).toHaveLength(3);
    expect(
      checked.routineChecks?.find((c) => c.id === "a:2026-10-26")?.done,
    ).toBe(true);
    expect(unchecked.routineChecks).toHaveLength(3);
    expect(
      unchecked.routineChecks?.find((c) => c.id === "a:2026-10-26")?.done,
    ).toBe(false);
    expect(
      unchecked.routineChecks?.filter((c) => c.id !== "a:2026-10-26"),
    ).toStrictEqual(snapshot.routineChecks?.slice(1));
  });

  it("добавляет отметку к снапшоту без рутин из прежней версии", () => {
    expect(
      checkedRoutine({} as never, "a", "2026-10-26", true).routineChecks,
    ).toStrictEqual([
      { id: "a:2026-10-26", routineId: "a", day: "2026-10-26", done: true },
    ]);
  });
});

describe(loginTransition, () => {
  it("не завершает вход, пока снапшот ещё загружается", async () => {
    const snapshot: Snapshot = {} as never;
    let release: ((snapshot: Snapshot) => void) | undefined;
    const pending = new Promise<Snapshot>((resolve) => {
      release = resolve;
    });
    const transition = loginTransition("secret", {
      login() {
        return Promise.resolve({ authorized: true });
      },
      snapshot() {
        return pending;
      },
    });
    let settled = false;
    void transition.then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).toBe(false);
    expect(release).toBeDefined();
    release?.(snapshot);
    await expect(transition).resolves.toStrictEqual({
      authorized: true,
      snapshot,
      failure: null,
    });
  });

  it("после входа показывает настоящую ошибку загрузки снапшота", async () => {
    const transition = loginTransition("secret", {
      login() {
        return Promise.resolve({ authorized: true });
      },
      snapshot() {
        return Promise.reject(new ApiError(503, "база недоступна"));
      },
    });

    await expect(transition).resolves.toStrictEqual({
      authorized: true,
      snapshot: null,
      failure: "не удалось загрузить данные: база недоступна",
    });
  });

  it("не запрашивает снапшот при отклонённом входе", async () => {
    let snapshotCalled = false;
    const transition = loginTransition("wrong", {
      login() {
        return Promise.resolve({ authorized: false });
      },
      snapshot() {
        snapshotCalled = true;
        return Promise.resolve({} as never);
      },
    });

    await expect(transition).resolves.toStrictEqual({
      authorized: false,
      snapshot: null,
      failure: null,
    });
    expect(snapshotCalled).toBe(false);
  });
});
