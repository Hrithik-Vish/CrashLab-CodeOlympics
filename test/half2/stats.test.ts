import { describe, expect, it } from "vitest";
import { execute } from "../../src/execute.js";
import { generateTrace } from "../../src/generator.js";
import { collectStats } from "../../src/stats.js";
import type { BugFlags } from "../../src/types.js";

const BUGS: readonly (keyof BugFlags)[] = [
  "ackBeforeFsync",
  "noCrcCheck",
  "truncateBeforeSnapshotDurable",
  "noDirFsyncAfterRename",
  "snapshotInPlace",
  "noWalTailRepair",
];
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
  it("reports separate forced v1 and v2 cohorts", () => {
    const report = collectStats(5, config);
    expect(report).toMatchObject({
      statsVersion: 2,
      full: false,
      maxOps: 6,
      versions: {
        v1: { seeds: 5 },
        v2: { seeds: 5 },
      },
    });
    expect(report.versions.v1.bugs.map((row) => row.bug)).toEqual(BUGS);
    expect(report.versions.v2.bugs.map((row) => row.bug)).toEqual(BUGS);
  });

  it("counts failures within each forced cohort only in full mode", () => {
    const seedCount = 100;
    const expected = (versionMode: "v1" | "v2") => {
      let count = 0;
      for (let seed = 0; seed < seedCount; seed += 1) {
        if (
          !execute(generateTrace(seed, { ...config, versionMode }), BUGGY)
            .result.passed
        ) {
          count += 1;
        }
      }
      return count;
    };

    const quick = collectStats(seedCount, config);
    const full = collectStats(seedCount, config, true);
    const quickV1 = quick.versions.v1.bugs[0];
    const quickV2 = quick.versions.v2.bugs[0];
    const fullV1 = full.versions.v1.bugs[0];
    const fullV2 = full.versions.v2.bugs[0];

    expect(quickV1).toMatchObject({ failingSeeds: null, failureRate: null });
    expect(quickV2).toMatchObject({ failingSeeds: null, failureRate: null });
    expect(fullV1).toMatchObject({
      failingSeeds: expected("v1"),
      failureRate: expected("v1") / seedCount,
      firstFailingSeed: quickV1?.firstFailingSeed,
      seedsToFirstFailure: quickV1?.seedsToFirstFailure,
    });
    expect(fullV2).toMatchObject({
      failingSeeds: expected("v2"),
      failureRate: expected("v2") / seedCount,
      firstFailingSeed: quickV2?.firstFailingSeed,
      seedsToFirstFailure: quickV2?.seedsToFirstFailure,
    });
    expect(quickV1?.minimalTrace).not.toBeNull();
    expect(quickV2?.minimalTrace).not.toBeNull();
  });

  it("reports recovery plans, fired boundaries, and repair coverage", () => {
    const report = collectStats(50, config);
    const coverage = report.v2Coverage;

    expect(report.versions.v2.seeds).toBe(50);
    expect(coverage.tracesWithPlannedRecoveryCrash).toBeGreaterThan(0);
    expect(
      coverage.recoveryCrashesByBoundary.map((row) => row.boundary),
    ).toEqual([0, 1, 2, 3, 4, 5]);
    expect(
      coverage.recoveryCrashesByBoundary.reduce(
        (total, row) => total + row.planned,
        0,
      ),
    ).toBeGreaterThanOrEqual(coverage.tracesWithPlannedRecoveryCrash);
    expect(coverage.tracesWithFiredRecoveryCrash.fixed).toBeGreaterThan(0);
    expect(coverage.tracesReachingWalRepair.fixed).toBeGreaterThan(0);
  });

  it("reports null first-failure fields when a bug does not fail", () => {
    const ackBeforeFsync = collectStats(
      10,
      { maxOps: 2, checkpointProbability: 1 },
      true,
    ).versions.v2.bugs[0];
    expect(ackBeforeFsync).toMatchObject({
      bug: "ackBeforeFsync",
      failingSeeds: 0,
      failureRate: 0,
      firstFailingSeed: null,
      seedsToFirstFailure: null,
      signature: null,
      minimalTrace: null,
      shrinkRatio: null,
      shrinkExecutions: null,
    });
  });
});
