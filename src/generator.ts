import { mulberry32 } from "./prng.js";
import type {
  CrashDecision,
  CrashKeep,
  Op,
  Trace,
  TraceV1,
  TraceV2,
} from "./types.js";

export interface GenConfig {
  maxOps: number;
  checkpointProbability: number;
  versionMode: "mixed" | "v1" | "v2";
}

export const DEFAULT_GEN_CONFIG: GenConfig = {
  maxOps: 200,
  checkpointProbability: 0.1,
  versionMode: "mixed",
};

const KEY_COUNT = 8;
const DECISION_COUNT = 8;
const MAX_TORN_BYTES = 20;
const KEEPS: readonly CrashKeep[] = ["all", "none", "torn"];

export function generateTrace(
  seed: number,
  config?: Partial<GenConfig>,
): Trace {
  const maxOps = config?.maxOps ?? DEFAULT_GEN_CONFIG.maxOps;
  const checkpointProbability =
    config?.checkpointProbability ?? DEFAULT_GEN_CONFIG.checkpointProbability;
  const versionMode = config?.versionMode ?? DEFAULT_GEN_CONFIG.versionMode;
  const random = mulberry32(seed);
  const intBetween = (min: number, max: number): number =>
    min + Math.floor(random() * (max - min + 1));

  if (versionMode === "v2" && maxOps < 2) {
    throw new Error("INVALID_GEN_CONFIG: v2 traces require maxOps >= 2");
  }
  if (
    versionMode === "v2" ||
    (versionMode === "mixed" && maxOps >= 2 && random() < 0.5)
  ) {
    return generateV2(seed, maxOps, checkpointProbability, random, intBetween);
  }

  return generateV1(seed, maxOps, checkpointProbability, random, intBetween);
}

function generateV1(
  seed: number,
  maxOps: number,
  checkpointProbability: number,
  random: () => number,
  intBetween: (min: number, max: number) => number,
): TraceV1 {
  // Between half of maxOps and maxOps, so that default traces are long.
  const opCount = intBetween(Math.ceil(maxOps / 2), maxOps);
  const ops: Op[] = [];
  let valueCounter = 0;
  for (let i = 0; i < opCount; i += 1) {
    if (random() < checkpointProbability) {
      ops.push({ type: "checkpoint" });
    } else {
      valueCounter += 1;
      ops.push({
        type: "put",
        key: `k${intBetween(0, KEY_COUNT - 1)}`,
        value: `v${valueCounter}`,
      });
    }
  }

  const maxCrashPoint = 3 * ops.length;
  const checkpointTargets = new Set<number>();
  const walTargets = new Set<number>();
  let possibleDiskSeqs = new Set([0]);
  for (const op of ops) {
    const nextDiskSeqs = new Set<number>();
    for (const diskSeq of possibleDiskSeqs) {
      if (op.type === "put") {
        walTargets.add(diskSeq + 1);
        nextDiskSeqs.add(diskSeq + 2);
      } else {
        for (const diskOps of [5, 6, 7]) {
          for (let offset = 0; offset <= diskOps; offset += 1) {
            checkpointTargets.add(diskSeq + offset);
          }
          nextDiskSeqs.add(diskSeq + diskOps);
        }
      }
    }
    possibleDiskSeqs = nextDiskSeqs;
  }
  const validCheckpointTargets = Array.from(checkpointTargets).filter(
    (point) => point <= maxCrashPoint,
  );
  const validWalTargets = Array.from(walTargets).filter(
    (point) => point <= maxCrashPoint,
  );
  const targetRoll = random();
  const walTargetThreshold = checkpointTargets.size > 0 ? 0.65 : 0.15;
  const crashBeforeDiskOp =
    validCheckpointTargets.length > 0 && targetRoll < 0.5
      ? (validCheckpointTargets[
          intBetween(0, validCheckpointTargets.length - 1)
        ] ?? intBetween(0, maxCrashPoint))
      : validWalTargets.length > 0 && targetRoll < walTargetThreshold
        ? (validWalTargets[intBetween(0, validWalTargets.length - 1)] ??
          intBetween(0, maxCrashPoint))
        : intBetween(0, maxCrashPoint);
  const tearWalWrite =
    validWalTargets.includes(crashBeforeDiskOp) && random() < 0.75;

  const crashDecisions: CrashDecision[] = [];
  for (let i = 0; i < DECISION_COUNT; i += 1) {
    const keep =
      i === 0 && tearWalWrite
        ? "torn"
        : (KEEPS[intBetween(0, KEEPS.length - 1)] as CrashKeep);
    crashDecisions.push(
      keep === "torn"
        ? { keep, tornBytes: intBetween(1, MAX_TORN_BYTES) }
        : { keep },
    );
  }

  return { traceVersion: 1, seed, ops, crashBeforeDiskOp, crashDecisions };
}

function randomCrashDecisions(
  intBetween: (min: number, max: number) => number,
): CrashDecision[] {
  const count = intBetween(0, DECISION_COUNT);
  return Array.from({ length: count }, () => {
    const keep = KEEPS[intBetween(0, KEEPS.length - 1)] as CrashKeep;
    return keep === "torn"
      ? { keep, tornBytes: intBetween(1, MAX_TORN_BYTES) }
      : { keep };
  });
}

function generateV2(
  seed: number,
  maxOps: number,
  checkpointProbability: number,
  random: () => number,
  intBetween: (min: number, max: number) => number,
): TraceV2 {
  const totalOps = intBetween(Math.max(2, Math.ceil(maxOps / 2)), maxOps);
  const cycleCount = intBetween(2, Math.min(6, totalOps));
  const opsPerCycle = Array.from({ length: cycleCount }, () => 1);
  for (let remaining = totalOps - cycleCount; remaining > 0; remaining -= 1) {
    const index = intBetween(0, cycleCount - 1);
    const current = opsPerCycle[index];
    if (current === undefined) {
      throw new Error("generator: selected cycle is missing");
    }
    opsPerCycle[index] = current + 1;
  }

  let valueCounter = 0;
  const cycles = opsPerCycle.map((opCount) => {
    const ops: Op[] = [];
    for (let index = 0; index < opCount; index += 1) {
      if (random() < checkpointProbability) {
        ops.push({ type: "checkpoint" });
      } else {
        valueCounter += 1;
        ops.push({
          type: "put",
          key: `k${intBetween(0, KEY_COUNT - 1)}`,
          value: `v${valueCounter}`,
        });
      }
    }

    const maxDiskOps = ops.reduce(
      (total, op) => total + (op.type === "put" ? 2 : 7),
      0,
    );
    const recoveryCrashCount = intBetween(0, 3);
    const putIndexes = ops.flatMap((op, index) =>
      op.type === "put" ? [index] : [],
    );
    const repairRequired = recoveryCrashCount > 0 && putIndexes.length > 0;
    let crashBeforeDiskOp = intBetween(0, maxDiskOps);
    const crashDecisions = randomCrashDecisions(intBetween);
    if (repairRequired) {
      const putIndex = putIndexes[intBetween(0, putIndexes.length - 1)] ?? 0;
      const diskOpsBeforePut = ops
        .slice(0, putIndex)
        .reduce((total, op) => total + (op.type === "put" ? 2 : 7), 0);
      crashBeforeDiskOp = diskOpsBeforePut + 1;
      crashDecisions[0] = {
        keep: "torn",
        tornBytes: intBetween(1, MAX_TORN_BYTES),
      };
    }

    let repairPending = repairRequired;
    const recoveryCrashes = Array.from({ length: recoveryCrashCount }, () => {
      const crashBeforeDiskOp = repairPending ? intBetween(0, 5) : 0;
      const crashDecisions = randomCrashDecisions(intBetween);
      if (repairPending && crashBeforeDiskOp === 4) {
        crashDecisions[0] = { keep: "none" };
      }
      if (crashBeforeDiskOp === 5) {
        repairPending = false;
      }
      return { crashBeforeDiskOp, crashDecisions };
    });

    return {
      ops,
      crashBeforeDiskOp,
      crashDecisions,
      recoveryCrashes,
    };
  });

  return { traceVersion: 2, seed, cycles };
}
