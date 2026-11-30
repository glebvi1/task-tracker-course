import { describe, expect, it } from "vitest";

import { onlyForTesting } from "./duration.ts";

const { duration } = onlyForTesting;

describe(duration, () => {
  it.each([300, 300.001, 600])(
    "принимает точную длительность %s из контейнера",
    (seconds) => {
      expect(duration({ format: { duration: String(seconds) } })).toBe(seconds);
    },
  );
  it("для WebM без метаданных берёт конец последнего звукового пакета", () => {
    expect(
      duration({
        packets: [
          { pts_time: "-0.007", duration_time: "0.02" },
          { pts_time: "299.98", duration_time: "0.02" },
          { pts_time: "0", duration_time: "0.02" },
        ],
      }),
    ).toBe(300);
  });
  it.each([
    null,
    {},
    { format: { duration: "N/A" } },
    { packets: [{ pts_time: "N/A" }] },
    { format: { duration: "-1" } },
  ])("отклоняет неизвестную длительность %#", (body) => {
    expect(duration(body)).toBeNull();
  });
});
