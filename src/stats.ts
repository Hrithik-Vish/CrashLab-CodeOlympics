import type { GenConfig } from "./generator.js";
import { DEFAULT_GEN_CONFIG } from "./generator.js";
import { findFailure } from "./runner.js";
import { shrink } from "./shrink.js";
import type { BugFlags, FailureSignature, Trace } from "./types.js";

// Format of out/stats.json, contract section 11.4.
export interface BugStats {
  bug: keyof BugFlags;
  failingSeeds: number | null;
  failureRate: number | null;
  firstFailingSeed: number | null;
  seedsToFirstFailure: number | null;
  signature: FailureSignature | null;
  originalOps: number | null;
  minimalOps: number | null;
  shrinkRatio: number | null;
  shrinkExecutions: number | null;
  wallTimeMs: number;
}

export interface StatsReport {
  statsVersion: 1;
  full: boolean;
  seeds: number;
  maxOps: number;
  bugs: BugStats[];
}

const BUG_NAMES: readonly (keyof BugFlags)[] = [
  "ackBeforeFsync",
  "noCrcCheck",
  "truncateBeforeSnapshotDurable",
  "noDirFsyncAfterRename",
  "snapshotInPlace",
  "noWalTailRepair",
];

function countOps(trace: Trace): number {
  return trace.traceVersion === 1
    ? trace.ops.length
    : trace.cycles.reduce((total, cycle) => total + cycle.ops.length, 0);
}

function countFailures(
  bugs: BugFlags,
  firstSeed: number,
  endSeed: number,
  config?: Partial<GenConfig>,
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
  config?: Partial<GenConfig>,
): BugStats {
  const bugs: BugFlags = {
    ackBeforeFsync: false,
    noCrcCheck: false,
    truncateBeforeSnapshotDurable: false,
    noDirFsyncAfterRename: false,
    snapshotInPlace: false,
    noWalTailRepair: false,
  };
  bugs[bug] = true;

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
    stats.shrinkRatio = minimalOps === 0 ? null : originalOps / minimalOps;
    stats.shrinkExecutions = shrunk.executions;
  }

  stats.wallTimeMs = Math.round(performance.now() - start);
  return stats;
}

export function collectStats(
  seedCount: number,
  config?: Partial<GenConfig>,
  full = false,
): StatsReport {
  return {
    statsVersion: 1,
    full,
    seeds: seedCount,
    maxOps: config?.maxOps ?? DEFAULT_GEN_CONFIG.maxOps,
    bugs: BUG_NAMES.map((bug) => statsFor(bug, seedCount, full, config)),
  };
}
