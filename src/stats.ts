import { execute } from "./execute.js";
import type { GenConfig } from "./generator.js";
import { DEFAULT_GEN_CONFIG, generateTrace } from "./generator.js";
import { getFiredRecoveryCrashCounts } from "./recovery-crash-counts.js";
import { findFailure } from "./runner.js";
import { shrink } from "./shrink.js";
import type {
  BugFlags,
  Event,
  FailureSignature,
  Trace,
  TraceV2,
} from "./types.js";

export type BugMode = "fixed" | keyof BugFlags;

export interface BugStats {
  bug: keyof BugFlags;
  failingSeeds: number | null;
  failureRate: number | null;
  firstFailingSeed: number | null;
  seedsToFirstFailure: number | null;
  signature: FailureSignature | null;
  originalOps: number | null;
  minimalOps: number | null;
  minimalTrace: Trace | null;
  shrinkRatio: number | null;
  shrinkExecutions: number | null;
  wallTimeMs: number;
}

export interface VersionStats {
  seeds: number;
  bugs: BugStats[];
}

export interface RecoveryCrashBoundaryStats {
  boundary: number;
  planned: number;
  firedByMode: Record<BugMode, number>;
}

export interface V2Coverage {
  tracesWithPlannedRecoveryCrash: number;
  tracesWithFiredRecoveryCrash: Record<BugMode, number>;
  tracesReachingWalRepair: Record<BugMode, number>;
  recoveryCrashesByBoundary: RecoveryCrashBoundaryStats[];
}

export interface StatsReport {
  statsVersion: 2;
  full: boolean;
  maxOps: number;
  versions: {
    v1: VersionStats;
    v2: VersionStats;
  };
  v2Coverage: V2Coverage;
}

const BUG_NAMES: readonly (keyof BugFlags)[] = [
  "ackBeforeFsync",
  "noCrcCheck",
  "truncateBeforeSnapshotDurable",
  "noDirFsyncAfterRename",
  "snapshotInPlace",
  "noWalTailRepair",
];
const BUG_MODES: readonly BugMode[] = ["fixed", ...BUG_NAMES];
const RECOVERY_BOUNDARIES = [0, 1, 2, 3, 4, 5] as const;

function countOps(trace: Trace): number {
  return trace.traceVersion === 1
    ? trace.ops.length
    : trace.cycles.reduce((total, cycle) => total + cycle.ops.length, 0);
}

function flagsForMode(mode: BugMode): BugFlags {
  const bugs: BugFlags = {
    ackBeforeFsync: false,
    noCrcCheck: false,
    truncateBeforeSnapshotDurable: false,
    noDirFsyncAfterRename: false,
    snapshotInPlace: false,
    noWalTailRepair: false,
  };
  if (mode !== "fixed") {
    bugs[mode] = true;
  }
  return bugs;
}

function countFailures(
  bugs: BugFlags,
  firstSeed: number,
  endSeed: number,
  config: Partial<GenConfig>,
): number {
  let count = 0;
  let next = firstSeed;
  while (next < endSeed) {
    const { failure } = findFailure(bugs, next, endSeed - next, config);
    if (failure === null) {
      break;
    }
    count += 1;
    next = failure.seed + 1;
  }
  return count;
}

function statsFor(
  bug: keyof BugFlags,
  seedCount: number,
  full: boolean,
  versionMode: "v1" | "v2",
  maxOps: number,
  checkpointProbability: number,
): BugStats {
  const bugs = flagsForMode(bug);
  const config = { maxOps, checkpointProbability, versionMode };
  const start = performance.now();
  const { failure, seedsTried } = findFailure(bugs, 0, seedCount, config);

  let failingSeeds: number | null = null;
  if (full) {
    failingSeeds =
      failure === null
        ? 0
        : 1 + countFailures(bugs, failure.seed + 1, seedCount, config);
  }

  const stats: BugStats = {
    bug,
    failingSeeds,
    failureRate: failingSeeds === null ? null : failingSeeds / seedCount,
    firstFailingSeed: null,
    seedsToFirstFailure: null,
    signature: null,
    originalOps: null,
    minimalOps: null,
    minimalTrace: null,
    shrinkRatio: null,
    shrinkExecutions: null,
    wallTimeMs: 0,
  };

  if (failure !== null && !failure.output.result.passed) {
    const { signature } = failure.output.result;
    const shrunk = shrink(failure.trace, bugs, signature);
    const originalOps = countOps(failure.trace);
    const minimalOps = countOps(shrunk.trace);
    stats.firstFailingSeed = failure.seed;
    stats.seedsToFirstFailure = seedsTried;
    stats.signature = signature;
    stats.originalOps = originalOps;
    stats.minimalOps = minimalOps;
    stats.minimalTrace = shrunk.trace;
    stats.shrinkRatio = minimalOps === 0 ? null : originalOps / minimalOps;
    stats.shrinkExecutions = shrunk.executions;
  }

  stats.wallTimeMs = Math.round(performance.now() - start);
  return stats;
}

function hasWalRepair(events: readonly Event[]): boolean {
  return events.some((event) => {
    if (
      event.type === "write" ||
      event.type === "truncate" ||
      event.type === "fsync"
    ) {
      return event.file === "wal.tmp";
    }
    return (
      event.type === "rename" &&
      (event.from === "wal.tmp" || event.to === "wal.tmp")
    );
  });
}

function emptyBoundaryCounts(): Record<BugMode, number> {
  return {
    fixed: 0,
    ackBeforeFsync: 0,
    noCrcCheck: 0,
    truncateBeforeSnapshotDurable: 0,
    noDirFsyncAfterRename: 0,
    snapshotInPlace: 0,
    noWalTailRepair: 0,
  };
}

function collectV2Coverage(
  seedCount: number,
  maxOps: number,
  checkpointProbability: number,
): V2Coverage {
  const coverage: V2Coverage = {
    tracesWithPlannedRecoveryCrash: 0,
    tracesWithFiredRecoveryCrash: emptyBoundaryCounts(),
    tracesReachingWalRepair: emptyBoundaryCounts(),
    recoveryCrashesByBoundary: RECOVERY_BOUNDARIES.map((boundary) => ({
      boundary,
      planned: 0,
      firedByMode: emptyBoundaryCounts(),
    })),
  };

  for (let seed = 0; seed < seedCount; seed += 1) {
    const trace = generateV2Trace(seed, maxOps, checkpointProbability);
    const planned = trace.cycles.flatMap((cycle) => cycle.recoveryCrashes);
    if (planned.length > 0) {
      coverage.tracesWithPlannedRecoveryCrash += 1;
    }
    for (const recoveryCrash of planned) {
      const boundary =
        coverage.recoveryCrashesByBoundary[recoveryCrash.crashBeforeDiskOp];
      if (boundary === undefined) {
        throw new Error(
          `stats: invalid recovery boundary ${recoveryCrash.crashBeforeDiskOp}`,
        );
      }
      boundary.planned += 1;
    }

    for (const mode of BUG_MODES) {
      const bugs = flagsForMode(mode);
      const output = execute(trace, bugs);
      const firedRecoveryCrashes = getFiredRecoveryCrashCounts(trace, output);
      const firedBoundaries = trace.cycles.flatMap((cycle, cycleIndex) =>
        cycle.recoveryCrashes.slice(0, firedRecoveryCrashes[cycleIndex] ?? 0),
      );
      if (firedBoundaries.length > 0) {
        coverage.tracesWithFiredRecoveryCrash[mode] += 1;
      }
      for (const recoveryCrash of firedBoundaries) {
        const boundary =
          coverage.recoveryCrashesByBoundary[recoveryCrash.crashBeforeDiskOp];
        if (boundary === undefined) {
          throw new Error(
            `stats: invalid fired recovery boundary ${recoveryCrash.crashBeforeDiskOp}`,
          );
        }
        boundary.firedByMode[mode] += 1;
      }
      if (hasWalRepair(output.events)) {
        coverage.tracesReachingWalRepair[mode] += 1;
      }
    }
  }
  return coverage;
}

function generateV2Trace(
  seed: number,
  maxOps: number,
  checkpointProbability: number,
): TraceV2 {
  const trace = generateTrace(seed, {
    maxOps,
    checkpointProbability,
    versionMode: "v2",
  });
  if (trace.traceVersion !== 2) {
    throw new Error("stats: forced v2 generator returned a v1 trace");
  }
  return trace;
}

export function collectStats(
  seedCount: number,
  config?: Partial<GenConfig>,
  full = false,
): StatsReport {
  const maxOps = config?.maxOps ?? DEFAULT_GEN_CONFIG.maxOps;
  const checkpointProbability =
    config?.checkpointProbability ?? DEFAULT_GEN_CONFIG.checkpointProbability;
  if (maxOps < 2) {
    throw new Error("INVALID_STATS_CONFIG: maxOps must be at least 2");
  }

  return {
    statsVersion: 2,
    full,
    maxOps,
    versions: {
      v1: {
        seeds: seedCount,
        bugs: BUG_NAMES.map((bug) =>
          statsFor(bug, seedCount, full, "v1", maxOps, checkpointProbability),
        ),
      },
      v2: {
        seeds: seedCount,
        bugs: BUG_NAMES.map((bug) =>
          statsFor(bug, seedCount, full, "v2", maxOps, checkpointProbability),
        ),
      },
    },
    v2Coverage: collectV2Coverage(seedCount, maxOps, checkpointProbability),
  };
}
