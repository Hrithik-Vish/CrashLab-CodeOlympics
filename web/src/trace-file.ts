import type {
  BugFlags,
  CrashOutcome,
  Event,
  FailureSignature,
  TraceFile,
} from "../../src/types.js";
import { isTrace } from "./trace-utils.js";

const BUG_KEYS = [
  "ackBeforeFsync",
  "noCrcCheck",
  "truncateBeforeSnapshotDurable",
  "noDirFsyncAfterRename",
  "snapshotInPlace",
] as const satisfies readonly (keyof BugFlags)[];

const NEW_BUG_KEYS = [
  "noWalTailRepair",
] as const satisfies readonly (keyof BugFlags)[];

const FILE_NAMES = ["wal", "snapshot", "snapshot.tmp", "wal.tmp"] as const;

const FAILURE_SIGNATURES = [
  "ACKED_KEY_LOST",
  "STALE_VALUE",
  "CORRUPT_VALUE",
  "PHANTOM_KEY",
  "RECOVERY_CRASHED",
] as const satisfies readonly FailureSignature[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function isBugFlags(value: unknown): value is BugFlags {
  return (
    isRecord(value) &&
    BUG_KEYS.every((key) => typeof value[key] === "boolean") &&
    NEW_BUG_KEYS.every(
      (key) => value[key] === undefined || typeof value[key] === "boolean",
    )
  );
}

function isCrashOutcome(value: unknown): value is CrashOutcome {
  return (
    isRecord(value) &&
    isInteger(value.pendingIndex) &&
    (value.kind === "write" ||
      value.kind === "truncate" ||
      value.kind === "rename") &&
    typeof value.target === "string" &&
    (value.applied === "all" ||
      value.applied === "none" ||
      value.applied === "torn") &&
    (value.bytesKept === undefined ||
      (isInteger(value.bytesKept) && value.bytesKept >= 0)) &&
    (value.bytesTotal === undefined ||
      (isInteger(value.bytesTotal) && value.bytesTotal >= 0))
  );
}

function isEvent(value: unknown): value is Event {
  if (
    !isRecord(value) ||
    !isInteger(value.i) ||
    !(value.opIndex === null || isInteger(value.opIndex))
  ) {
    return false;
  }
  switch (value.type) {
    case "write":
      return (
        isInteger(value.diskSeq) &&
        FILE_NAMES.includes(value.file as (typeof FILE_NAMES)[number]) &&
        typeof value.bytesHex === "string" &&
        /^(?:[0-9a-f]{2})*$/i.test(value.bytesHex)
      );
    case "fsync":
    case "truncate":
      return (
        isInteger(value.diskSeq) &&
        FILE_NAMES.includes(value.file as (typeof FILE_NAMES)[number])
      );
    case "rename":
      return (
        isInteger(value.diskSeq) &&
        FILE_NAMES.includes(value.from as (typeof FILE_NAMES)[number]) &&
        FILE_NAMES.includes(value.to as (typeof FILE_NAMES)[number])
      );
    case "fsyncDir":
      return isInteger(value.diskSeq);
    case "ack":
      return typeof value.key === "string" && typeof value.value === "string";
    case "crash":
      return (
        Array.isArray(value.outcomes) && value.outcomes.every(isCrashOutcome)
      );
    case "recover":
      return (
        typeof value.ok === "boolean" &&
        (value.error === undefined || typeof value.error === "string") &&
        (value.state === undefined ||
          (isRecord(value.state) &&
            Object.values(value.state).every(
              (item) => typeof item === "string",
            )))
      );
    default:
      return false;
  }
}

function isResult(value: unknown): value is TraceFile["result"] {
  if (!isRecord(value)) return false;
  if (value.passed === true) return true;
  return (
    value.passed === false &&
    FAILURE_SIGNATURES.includes(
      value.signature as (typeof FAILURE_SIGNATURES)[number],
    ) &&
    (value.key === null || typeof value.key === "string") &&
    typeof value.message === "string"
  );
}

export function isTraceFile(value: unknown): value is TraceFile {
  if (
    !isRecord(value) ||
    value.fileVersion !== 1 ||
    !isBugFlags(value.bugs) ||
    !(value.seed === null || isInteger(value.seed)) ||
    !isTrace(value.original) ||
    !(value.minimal === null || isTrace(value.minimal)) ||
    !Array.isArray(value.events) ||
    !value.events.every(isEvent) ||
    !isResult(value.result) ||
    !isRecord(value.stats)
  ) {
    return false;
  }
  const stats = value.stats;
  return (
    isInteger(stats.seedsTried) &&
    stats.seedsTried >= 0 &&
    isInteger(stats.shrinkExecutions) &&
    stats.shrinkExecutions >= 0 &&
    isInteger(stats.originalOps) &&
    stats.originalOps >= 0 &&
    (stats.minimalOps === null ||
      (isInteger(stats.minimalOps) && stats.minimalOps >= 0))
  );
}

export function normalizeTraceFile(file: TraceFile): TraceFile {
  return {
    ...file,
    bugs: {
      ...file.bugs,
      noWalTailRepair: file.bugs.noWalTailRepair ?? false,
    },
  };
}

export function parseTraceFile(value: unknown): TraceFile | null {
  if (!isTraceFile(value)) return null;
  return normalizeTraceFile(value);
}
