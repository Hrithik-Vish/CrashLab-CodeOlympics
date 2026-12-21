import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { execute } from "../../src/execute.js";
import { DEFAULT_GEN_CONFIG, generateTrace } from "../../src/generator.js";
import { mulberry32 } from "../../src/prng.js";
import { getFiredRecoveryCrashCounts } from "../../src/recovery-crash-counts.js";
import type { BugFlags, Trace } from "../../src/types.js";

const PRINTABLE = /^[\x20-\x7e]{1,64}$/;
const FIXED: BugFlags = {
  ackBeforeFsync: false,
  noCrcCheck: false,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
  noWalTailRepair: false,
};

function expectValid(trace: Trace, maxOps: number): void {
  const cycles =
    trace.traceVersion === 1
      ? [
          {
            ops: trace.ops,
            crashBeforeDiskOp: trace.crashBeforeDiskOp,
            crashDecisions: trace.crashDecisions,
            recoveryCrashes: [],
          },
        ]
      : trace.cycles;
  const ops = cycles.flatMap((cycle) => cycle.ops);
  expect(ops.length).toBeGreaterThanOrEqual(
    Math.max(trace.traceVersion === 2 ? 2 : 1, Math.ceil(maxOps / 2)),
  );
  expect(ops.length).toBeLessThanOrEqual(maxOps);
  const values: string[] = [];
  for (const op of ops) {
    if (op.type === "put") {
      expect(op.key).toMatch(/^k[0-7]$/);
      expect(op.value).toMatch(PRINTABLE);
      values.push(op.value);
    }
  }
  expect(values).toEqual(values.map((_, i) => `v${i + 1}`));

  for (const cycle of cycles) {
    expect(Number.isInteger(cycle.crashBeforeDiskOp)).toBe(true);
    expect(cycle.crashBeforeDiskOp).toBeGreaterThanOrEqual(0);
    const maxDiskOps = cycle.ops.reduce(
      (total, op) => total + (op.type === "put" ? 2 : 7),
      0,
    );
    expect(cycle.crashBeforeDiskOp).toBeLessThanOrEqual(
      trace.traceVersion === 1 ? 3 * cycle.ops.length : maxDiskOps,
    );

    for (const decision of cycle.crashDecisions) {
      expect(["all", "none", "torn"]).toContain(decision.keep);
      if (decision.keep === "torn") {
        expect(decision.tornBytes).toBeGreaterThanOrEqual(1);
        expect(decision.tornBytes).toBeLessThanOrEqual(20);
      } else {
        expect(decision).not.toHaveProperty("tornBytes");
      }
    }
    for (const interruption of cycle.recoveryCrashes) {
      expect(interruption.crashBeforeDiskOp).toBeGreaterThanOrEqual(0);
      expect(interruption.crashBeforeDiskOp).toBeLessThanOrEqual(5);
      for (const decision of interruption.crashDecisions) {
        expect(["all", "none", "torn"]).toContain(decision.keep);
        if (decision.keep === "torn") {
          expect(decision.tornBytes).toBeGreaterThanOrEqual(1);
          expect(decision.tornBytes).toBeLessThanOrEqual(20);
        }
      }
    }
  }
}

describe("generateTrace", () => {
  it("uses the agreed defaults", () => {
    expect(DEFAULT_GEN_CONFIG).toEqual({
      maxOps: 200,
      checkpointProbability: 0.1,
      versionMode: "mixed",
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

  it("keeps forced v1 generation deterministic", () => {
    for (let seed = 0; seed < 100; seed += 1) {
      const trace = generateTrace(seed, { maxOps: 6, versionMode: "v1" });
      expect(trace.traceVersion).toBe(1);
      expect(generateTrace(seed, { maxOps: 6, versionMode: "v1" })).toEqual(
        trace,
      );
    }
  });

  it("rejects forced v2 generation when fewer than two ops are allowed", () => {
    expect(() => generateTrace(0, { maxOps: 1, versionMode: "v2" })).toThrow(
      "INVALID_GEN_CONFIG",
    );
  });

  it("generates varied randomized v2 cycles and recovery interruptions", () => {
    const cycleCounts = new Set<number>();
    const workloadCrashPoints = new Set<number>();
    const recoveryCrashCounts = new Set<number>();
    const recoveryBoundaries = new Set<number>();
    const recoveryDecisionKeeps = new Set<string>();
    const tornLengths = new Set<number>();
    const workloads = new Set<string>();

    for (let seed = 0; seed < 500; seed += 1) {
      const trace = generateTrace(seed, { maxOps: 12, versionMode: "v2" });
      expect(trace.traceVersion).toBe(2);
      if (trace.traceVersion !== 2) {
        continue;
      }
      expectValid(trace, 12);
      expect(trace.cycles.length).toBeGreaterThanOrEqual(2);
      expect(trace.cycles.length).toBeLessThanOrEqual(6);
      cycleCounts.add(trace.cycles.length);
      workloads.add(JSON.stringify(trace.cycles.map((cycle) => cycle.ops)));
      for (const cycle of trace.cycles) {
        workloadCrashPoints.add(cycle.crashBeforeDiskOp);
        recoveryCrashCounts.add(cycle.recoveryCrashes.length);
        for (const decision of cycle.crashDecisions) {
          if (decision.keep === "torn") {
            tornLengths.add(decision.tornBytes ?? 1);
          }
        }
        for (const interruption of cycle.recoveryCrashes) {
          recoveryBoundaries.add(interruption.crashBeforeDiskOp);
          for (const decision of interruption.crashDecisions) {
            recoveryDecisionKeeps.add(decision.keep);
            if (decision.keep === "torn") {
              tornLengths.add(decision.tornBytes ?? 1);
            }
          }
        }
      }
      const output = execute(trace, FIXED);
      expect(output.result).toEqual({ passed: true });
      expect(getFiredRecoveryCrashCounts(trace, output)).toEqual(
        trace.cycles.map((cycle) => cycle.recoveryCrashes.length),
      );
    }

    expect(cycleCounts.size).toBeGreaterThan(1);
    expect(workloadCrashPoints.size).toBeGreaterThan(10);
    expect(recoveryCrashCounts.size).toBeGreaterThan(1);
    expect([...recoveryBoundaries].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(recoveryDecisionKeeps).toEqual(new Set(["all", "none", "torn"]));
    expect(tornLengths.size).toBeGreaterThan(1);
    expect(workloads.size).toBeGreaterThan(100);
  });

  it("gives different traces for different seeds", () => {
    expect(generateTrace(1)).not.toEqual(generateTrace(2));
  });

  it("follows checkpointProbability", () => {
    for (const versionMode of ["v1", "v2"] as const) {
      const none = generateTrace(5, { checkpointProbability: 0, versionMode });
      const noneOps =
        none.traceVersion === 1
          ? none.ops
          : none.cycles.flatMap((cycle) => cycle.ops);
      expect(noneOps.every((op) => op.type === "put")).toBe(true);

      const all = generateTrace(5, {
        checkpointProbability: 1,
        versionMode,
      });
      const allOps =
        all.traceVersion === 1
          ? all.ops
          : all.cycles.flatMap((cycle) => cycle.ops);
      expect(allOps.every((op) => op.type === "checkpoint")).toBe(true);
    }
  });

  it("uses a strict checkpoint probability boundary", () => {
    const random = mulberry32(123);
    random();
    const boundary = random();
    const trace = generateTrace(123, {
      maxOps: 2,
      checkpointProbability: boundary,
      versionMode: "v1",
    });

    expect(trace.traceVersion).toBe(1);
    if (trace.traceVersion === 1) {
      expect(trace.ops[0]?.type).toBe("put");
    }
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
