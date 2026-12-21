import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { execute } from "../../src/execute.js";
import { DEFAULT_GEN_CONFIG, generateTrace } from "../../src/generator.js";
import { mulberry32 } from "../../src/prng.js";
import type { BugFlags, Trace } from "../../src/types.js";

const PRINTABLE = /^[\x20-\x7e]{1,64}$/;
const FIXED: BugFlags = {
  ackBeforeFsync: false,
  noCrcCheck: false,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
};

function expectValid(trace: Trace, maxOps: number): void {
  expect(trace.traceVersion).toBe(1);
  expect(trace.ops.length).toBeGreaterThanOrEqual(Math.ceil(maxOps / 2));
  expect(trace.ops.length).toBeLessThanOrEqual(maxOps);

  const values: string[] = [];
  for (const op of trace.ops) {
    if (op.type === "put") {
      expect(op.key).toMatch(/^k[0-7]$/);
      expect(op.value).toMatch(PRINTABLE);
      values.push(op.value);
    }
  }
  expect(values).toEqual(values.map((_, i) => `v${i + 1}`));

  expect(Number.isInteger(trace.crashBeforeDiskOp)).toBe(true);
  expect(trace.crashBeforeDiskOp).toBeGreaterThanOrEqual(0);
  expect(trace.crashBeforeDiskOp).toBeLessThanOrEqual(3 * trace.ops.length);

  expect(trace.crashDecisions).toHaveLength(8);
  for (const decision of trace.crashDecisions) {
    expect(["all", "none", "torn"]).toContain(decision.keep);
    if (decision.keep === "torn") {
      expect(decision.tornBytes).toBeGreaterThanOrEqual(1);
      expect(decision.tornBytes).toBeLessThanOrEqual(20);
    } else {
      expect(decision).not.toHaveProperty("tornBytes");
    }
  }
}

describe("generateTrace", () => {
  it("uses the agreed defaults", () => {
    expect(DEFAULT_GEN_CONFIG).toEqual({
      maxOps: 200,
      checkpointProbability: 0.1,
    });
  });

  it("is deterministic and valid for any seed and maxOps", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 0xffffffff }),
        fc.integer({ min: 1, max: 300 }),
        (seed, maxOps) => {
          const trace = generateTrace(seed, { maxOps });
          expect(generateTrace(seed, { maxOps })).toEqual(trace);
          expect(trace.seed).toBe(seed);
          expectValid(trace, maxOps);
        },
      ),
      { seed: 1, numRuns: 200 },
    );
  });

  it("gives different traces for different seeds", () => {
    expect(generateTrace(1).ops).not.toEqual(generateTrace(2).ops);
  });

  it("follows checkpointProbability", () => {
    const none = generateTrace(5, { checkpointProbability: 0 });
    expect(none.ops.every((op) => op.type === "put")).toBe(true);
    const all = generateTrace(5, { checkpointProbability: 1 });
    expect(all.ops.every((op) => op.type === "checkpoint")).toBe(true);
  });

  it("uses a strict checkpoint probability boundary", () => {
    const random = mulberry32(123);
    random();
    const boundary = random();
    const trace = generateTrace(123, {
      maxOps: 2,
      checkpointProbability: boundary,
    });

    expect(trace.ops[0]?.type).toBe("put");
  });

  it("keeps varied generated workloads valid and executable", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 0xffffffff }),
        fc.integer({ min: 1, max: 100 }),
        fc.constantFrom(0, 0.2, 0.5, 1),
        (seed, maxOps, checkpointProbability) => {
          const trace = generateTrace(seed, { maxOps, checkpointProbability });
          expectValid(trace, maxOps);
          expect(execute(trace, FIXED).result).toEqual({ passed: true });
        },
      ),
      { seed: 73, numRuns: 200 },
    );
  });

  it("generates workloads that pass with the fixed store across checkpoint rates", () => {
    for (const checkpointProbability of [0, 0.5, 1]) {
      for (let seed = 0; seed < 100; seed += 1) {
        const trace = generateTrace(seed, {
          maxOps: 6,
          checkpointProbability,
        });
        expect(execute(trace, FIXED).result).toEqual({ passed: true });
      }
    }
  });
});
