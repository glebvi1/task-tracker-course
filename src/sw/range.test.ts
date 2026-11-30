import { describe, expect, it } from "vitest";

import { rangeOf } from "./range.ts";

describe(rangeOf, () => {
  it("reads open-ended and closed ranges", () => {
    expect(rangeOf("bytes=0-", 1000)).toStrictEqual({ start: 0, end: 999 });
    expect(rangeOf("bytes=100-199", 1000)).toStrictEqual({
      start: 100,
      end: 199,
    });
  });

  it("clamps the end to the file and reads suffix ranges", () => {
    expect(rangeOf("bytes=900-5000", 1000)).toStrictEqual({
      start: 900,
      end: 999,
    });
    expect(rangeOf("bytes=-100", 1000)).toStrictEqual({ start: 900, end: 999 });
  });

  it("serves the whole file without a usable header", () => {
    expect(rangeOf(null, 10)).toStrictEqual({ start: 0, end: 9 });
    expect(rangeOf("items=1-2", 10)).toStrictEqual({ start: 0, end: 9 });
  });

  it("rejects a start past the end", () => {
    expect(rangeOf("bytes=1000-", 1000)).toBeNull();
    expect(rangeOf("bytes=50-10", 1000)).toBeNull();
    expect(rangeOf("bytes=-0", 1000)).toBeNull();
  });
});
