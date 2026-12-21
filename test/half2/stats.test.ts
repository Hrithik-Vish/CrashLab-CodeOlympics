import { describe, expect, it, vi } from "vitest";
import { execute } from "../../src/execute.js";
import { DEFAULT_GEN_CONFIG, generateTrace } from "../../src/generator.js";
import { collectStats } from "../../src/stats.js";
import type { BugFlags } from "../../src/types.js";

const BUGGY: BugFlags = {
  ackBeforeFsync: true,
  noCrcCheck: false,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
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

    const fullReport = collectStats(100, config, true);
    const noCrcBugs: BugFlags = {
      ...BUGGY,
      ackBeforeFsync: false,
      noCrcCheck: true,
    };
    let expectedNoCrc = 0;
    for (let seed = 0; seed < 100; seed += 1) {
      if (!execute(generateTrace(seed, config), noCrcBugs).result.passed) {
        expectedNoCrc += 1;
      }
    }
    expect(fullReport.bugs[1]?.failingSeeds).toBe(expectedNoCrc);

    const multiOpRows = fullReport.bugs.filter(
      (row) => row.minimalOps !== null && row.minimalOps > 1,
    );
    expect(multiOpRows.length).toBeGreaterThan(0);
    for (const row of multiOpRows) {
      expect(row.shrinkRatio).toBe(
        (row.originalOps ?? 0) / (row.minimalOps ?? 1),
      );
    }
  });

  it("uses default maxOps when config is omitted and computes elapsed wallTimeMs", () => {
    const now = vi
      .spyOn(performance, "now")
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(1025);
    try {
      const report = collectStats(1);
      expect(report.maxOps).toBe(DEFAULT_GEN_CONFIG.maxOps);
      expect(report.bugs[0]?.wallTimeMs).toBe(25);
    } finally {
      now.mockRestore();
    }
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
