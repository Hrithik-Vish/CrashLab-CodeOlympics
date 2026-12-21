import { describe, expect, it } from "vitest";
import { execute } from "../../src/execute.js";
import { generateTrace } from "../../src/generator.js";
import { enumerateCrashes, findFailure } from "../../src/runner.js";
import { shrink } from "../../src/shrink.js";
import type { BugFlags } from "../../src/types.js";

const FIXED: BugFlags = {
  ackBeforeFsync: false,
  noCrcCheck: false,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
  noWalTailRepair: false,
};
const BUGGY: BugFlags = { ...FIXED, ackBeforeFsync: true };
const NO_TAIL_REPAIR: BugFlags = { ...FIXED, noWalTailRepair: true };

describe("findFailure", () => {
  it("returns the failing seed with its trace and output", () => {
    const { failure } = findFailure(BUGGY, 0, 100);
    expect(failure).not.toBeNull();
    if (failure === null) {
      return;
    }
    expect(failure.trace).toEqual(generateTrace(failure.seed));
    expect(failure.output).toEqual(execute(failure.trace, BUGGY));
    expect(failure.output.result.passed).toBe(false);
  });

  it("stops at the first failing seed and counts it", () => {
    const config = { maxOps: 4 };
    const { failure, seedsTried } = findFailure(BUGGY, 10, 1000, config);
    expect(failure).not.toBeNull();
    if (failure === null) {
      return;
    }
    expect(seedsTried).toBe(failure.seed - 10 + 1);
    for (let seed = 10; seed < failure.seed; seed += 1) {
      const output = execute(generateTrace(seed, config), BUGGY);
      expect(output.result.passed).toBe(true);
    }
    expect(findFailure(BUGGY, failure.seed, 5, config).seedsTried).toBe(1);
  });

  it("tries every seed when nothing fails", () => {
    expect(findFailure(FIXED, 0, 50)).toEqual({
      failure: null,
      seedsTried: 50,
    });
    expect(findFailure(BUGGY, 0, 0)).toEqual({ failure: null, seedsTried: 0 });
  });

  it("finds no failures with all bug flags off over 2000 seeds", () => {
    expect(findFailure(FIXED, 0, 2000)).toEqual({
      failure: null,
      seedsTried: 2000,
    });
  });

  it("finds every active bug within the seed budget", () => {
    for (const bug of Object.keys(FIXED) as Array<keyof BugFlags>) {
      const flags = { ...FIXED, [bug]: true };
      expect(findFailure(flags, 0, 10000).failure, bug).not.toBeNull();
    }
  });

  it("finds and minimizes a randomized v2 noWalTailRepair failure", () => {
    const config = { maxOps: 200, versionMode: "v2" as const };
    const { failure, seedsTried } = findFailure(NO_TAIL_REPAIR, 0, 500, config);

    expect(seedsTried).toBeGreaterThan(0);
    expect(failure).not.toBeNull();
    if (failure === null) {
      return;
    }

    const result = failure.output.result;
    expect(result.passed).toBe(false);
    if (result.passed) {
      return;
    }
    const minimal = shrink(failure.trace, NO_TAIL_REPAIR, result.signature);
    expect(minimal.trace.traceVersion).toBe(2);
    if (minimal.trace.traceVersion === 2) {
      expect(execute(minimal.trace, NO_TAIL_REPAIR).result).toMatchObject({
        passed: false,
        signature: result.signature,
      });
      expect(
        minimal.trace.cycles.reduce(
          (total, cycle) => total + cycle.ops.length,
          0,
        ),
      ).toBeLessThanOrEqual(
        failure.trace.traceVersion === 2
          ? failure.trace.cycles.reduce(
              (total, cycle) => total + cycle.ops.length,
              0,
            )
          : 0,
      );
    }
  });
});

describe("enumerateCrashes", () => {
  const trace = {
    traceVersion: 1 as const,
    seed: 1,
    ops: [{ type: "put" as const, key: "k0", value: "v1" }],
    crashBeforeDiskOp: 0,
    crashDecisions: [],
  };

  it("passes every crash point and legal torn-write prefix with the fixed store", () => {
    const result = enumerateCrashes(trace, FIXED);
    expect(result.failure).toBeNull();
    expect(result.crashPoints).toBe(3);
    expect(result.cases).toBe(17);
  });

  it("finds a failure among the exhaustive crash choices when a bug is active", () => {
    const result = enumerateCrashes(trace, BUGGY);
    expect(result.failure?.output.result).toMatchObject({
      passed: false,
      signature: "ACKED_KEY_LOST",
    });
  });

  it("includes the torn choice for non-write operations", () => {
    const checkpoint = {
      ...trace,
      ops: [{ type: "checkpoint" as const }],
    };
    const result = enumerateCrashes(checkpoint, FIXED);
    expect(result.crashPoints).toBe(8);
    expect(result.cases).toBe(52);
  });

  it("requires a 1-6 op trace", () => {
    expect(() => enumerateCrashes({ ...trace, ops: [] }, FIXED)).toThrow(
      "EXHAUSTIVE_TRACE_SIZE: trace must contain 1 to 6 ops",
    );
    expect(() =>
      enumerateCrashes(
        {
          ...trace,
          ops: Array.from({ length: 7 }, () => ({
            type: "put" as const,
            key: "k0",
            value: "v1",
          })),
        },
        FIXED,
      ),
    ).toThrow("EXHAUSTIVE_TRACE_SIZE: trace must contain 1 to 6 ops");
  });
});
