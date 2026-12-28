import { describe, expect, test } from "vitest";
import { measureReference, runReferenceWork } from "../../bench/lib/reference";

const SMALL_ITERATIONS = 24_000;

describe("基準測定", () => {
  test("固定仕事量の検算値が変わらない", () => {
    expect(runReferenceWork(SMALL_ITERATIONS)).toBe(106625855);
  });

  test("暖機を除いた実測回数を返す", async () => {
    const result = await measureReference({ iterations: SMALL_ITERATIONS });
    expect(result.iterations).toBe(7);
    expect(result.min).toBeLessThanOrEqual(result.median);
    expect(result.median).toBeLessThanOrEqual(result.max);
  });
});