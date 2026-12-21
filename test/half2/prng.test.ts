import { describe, expect, it } from "vitest";
import { mulberry32 } from "../../src/prng.js";

function take(seed: number, count: number): number[] {
  const next = mulberry32(seed);
  return Array.from({ length: count }, () => next());
}

describe("mulberry32", () => {
  it("gives the same sequence for the same seed", () => {
    expect(take(4182, 1000)).toEqual(take(4182, 1000));
  });

  it("matches known values of the contract algorithm", () => {
    expect(take(0, 3)).toEqual([
      0.26642920868471265, 0.0003297457005828619, 0.2232720274478197,
    ]);
    expect(take(4182, 3)).toEqual([
      0.7104363876860589, 0.2451136619783938, 0.45307367853820324,
    ]);
  });

  it("gives different sequences for different seeds", () => {
    expect(take(1, 10)).not.toEqual(take(2, 10));
  });

  it("normalizes seeds to unsigned 32-bit integers", () => {
    expect(take(-1, 5)).toEqual(take(0xffffffff, 5));
    expect(take(0x100000001, 5)).toEqual(take(1, 5));
  });

  it("stays in [0, 1)", () => {
    for (const value of take(7, 10000)) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});
