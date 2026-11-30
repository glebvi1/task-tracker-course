import { afterEach, describe, expect, it, vi } from "vitest";

import { pool, store } from "./db.ts";

describe("store.updateTask", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    { status: "done" as const, doneAt: "2026-11-04T10:00:00.000Z" },
    { status: "backlog" as const, doneAt: null },
    { title: "новое название" },
  ])(
    "статус и название не пишут неделю, даже при параллельном переносе",
    async (patch) => {
      const read = vi.spyOn(store, "task");
      const query = vi.spyOn(pool, "query").mockResolvedValue({
        rows: [],
        command: "UPDATE",
        rowCount: 0,
        oid: 0,
        fields: [],
      });
      await store.updateTask("concurrent-task", patch);
      expect(read).not.toHaveBeenCalled();
      expect(query).toHaveBeenCalledTimes(1);
      const sql = query.mock.calls[0]?.[0];
      expect(sql).not.toContain("planned_week");
      expect(sql).not.toContain("planned_for");
      expect(sql).not.toContain("event_on");
    },
  );
});
