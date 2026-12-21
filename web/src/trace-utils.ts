import type { Op, Trace } from "../../src/types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOp(value: unknown): value is Op {
  return (
    isRecord(value) &&
    (value.type === "checkpoint" ||
      (value.type === "put" &&
        typeof value.key === "string" &&
        typeof value.value === "string"))
  );
}

function isCrashDecisions(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (decision) =>
        isRecord(decision) &&
        (decision.keep === "all" ||
          decision.keep === "none" ||
          decision.keep === "torn") &&
        (decision.tornBytes === undefined ||
          (typeof decision.tornBytes === "number" &&
            Number.isSafeInteger(decision.tornBytes) &&
            decision.tornBytes >= 0)),
    )
  );
}

function isCrashPoint(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isTrace(value: unknown): value is Trace {
  if (!isRecord(value)) return false;
  if (
    (value.seed !== null &&
      !(typeof value.seed === "number" && Number.isSafeInteger(value.seed))) ||
    (value.traceVersion !== 1 && value.traceVersion !== 2)
  ) {
    return false;
  }

  if (value.traceVersion === 1) {
    return (
      isCrashPoint(value.crashBeforeDiskOp) &&
      Array.isArray(value.ops) &&
      value.ops.length <= 200 &&
      value.ops.every(isOp) &&
      isCrashDecisions(value.crashDecisions)
    );
  }

  return (
    Array.isArray(value.cycles) &&
    value.cycles.length > 0 &&
    value.cycles.reduce(
      (total: number, cycle: unknown) =>
        total +
        (isRecord(cycle) && Array.isArray(cycle.ops) ? cycle.ops.length : 0),
      0,
    ) <= 200 &&
    value.cycles.every(
      (cycle) =>
        isRecord(cycle) &&
        Array.isArray(cycle.ops) &&
        cycle.ops.every(isOp) &&
        isCrashPoint(cycle.crashBeforeDiskOp) &&
        isCrashDecisions(cycle.crashDecisions) &&
        Array.isArray(cycle.recoveryCrashes) &&
        cycle.recoveryCrashes.every(
          (interruption) =>
            isRecord(interruption) &&
            isCrashPoint(interruption.crashBeforeDiskOp) &&
            isCrashDecisions(interruption.crashDecisions),
        ),
    )
  );
}

export function getTraceOps(trace: Trace): Op[] {
  return trace.traceVersion === 1
    ? trace.ops
    : trace.cycles.flatMap((cycle) => cycle.ops);
}

export function getTraceOpCount(trace: Trace): number {
  return trace.traceVersion === 1
    ? trace.ops.length
    : trace.cycles.reduce((total, cycle) => total + cycle.ops.length, 0);
}
