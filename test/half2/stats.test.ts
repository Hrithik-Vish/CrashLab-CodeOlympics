import { describe, expect, it } from "vitest";
import { execute } from "../../src/execute.js";
import { generateTrace } from "../../src/generator.js";
import { collectStats } from "../../src/stats.js";
import type { BugFlags } from "../../src/types.js";

const BUGGY: BugFlags = {
  ackBeforeFsync: true,
  noCrcCheck: false,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
  noWalTailRepair: false,
};

const config = { maxOps: 6 };

describe("collectStats", () => {
  it("lists all five bugs in contract order", () => {
    const report = collectStats(5, config);
    expect(report).toMatchObject({
      statsVersion: 1,
      full: false,
      seeds: 5,
      maxOps: 6,
    });
    expect(report.bugs.map((row) => row.bug)).toEqual(Object.keys(BUGGY));
  });

  it("measures the failure rate only in full mode", () => {
    let expected = 0;
    for (let seed = 0; seed < 100; seed += 1) {
      if (!execute(generateTrace(seed, config), BUGGY).result.passed) {
        expected += 1;
      }
    }
    const quick = collectStats(100, config).bugs[0];
    const full = collectStats(100, config, true).bugs[0];
    expect(quick).toMatchObject({ failingSeeds: null, failureRate: null });
    expect(full).toMatchObject({
      failingSeeds: expected,
      failureRate: expected / 100,
      firstFailingSeed: quick?.firstFailingSeed,
      seedsToFirstFailure: quick?.seedsToFirstFailure,
    });
    expect(quick?.shrinkRatio).toBe(
      (quick?.originalOps ?? 0) / (quick?.minimalOps ?? 1),
    );
  });

  it("reports null fields for a bug that never fails", () => {
    expect(
      collectStats(10, { maxOps: 1, checkpointProbability: 1 }, true).bugs[1],
    ).toMatchObject({
      bug: "noCrcCheck",
      failingSeeds: 0,
      failureRate: 0,
      firstFailingSeed: null,
      seedsToFirstFailure: null,
      signature: null,
      shrinkRatio: null,
      shrinkExecutions: null,
    });
  });
});
