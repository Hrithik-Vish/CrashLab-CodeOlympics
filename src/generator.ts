import { mulberry32 } from "./prng.js";
import type { CrashDecision, CrashKeep, Op, Trace } from "./types.js";

export interface GenConfig {
  maxOps: number;
  checkpointProbability: number;
}

export const DEFAULT_GEN_CONFIG: GenConfig = {
  maxOps: 200,
  checkpointProbability: 0.1,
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
  const random = mulberry32(seed);
  const intBetween = (min: number, max: number): number =>
    min + Math.floor(random() * (max - min + 1));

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
