import { check } from "./checker.js";
import { CrashStopError, FakeDisk } from "./disk.js";
import { KvStore } from "./kv.js";
import type { BugFlags, ExecuteOutput, Trace } from "./types.js";

function isPrintableAscii(str: string): boolean {
  if (str.length < 1 || str.length > 64) {
    return false;
  }
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      return false;
    }
  }
  return true;
}

function validateTrace(trace: Trace): void {
  if (trace === null || typeof trace !== "object") {
    throw new Error("INVALID_TRACE: trace must be an object");
  }
  if (trace.traceVersion !== 1) {
    throw new Error("INVALID_TRACE: traceVersion must be 1");
  }
  if (
    trace.seed !== null &&
    (typeof trace.seed !== "number" ||
      !Number.isFinite(trace.seed) ||
      !Number.isInteger(trace.seed))
  ) {
    throw new Error("INVALID_TRACE: seed must be null or an integer");
  }
  if (
    !Number.isInteger(trace.crashBeforeDiskOp) ||
    trace.crashBeforeDiskOp < 0
  ) {
    throw new Error(
      "INVALID_TRACE: crashBeforeDiskOp must be a non-negative integer",
    );
  }
  if (!Array.isArray(trace.ops)) {
    throw new Error("INVALID_TRACE: ops must be an array");
  }
  for (let i = 0; i < trace.ops.length; i++) {
    const op = trace.ops[i];
    if (op === undefined || op === null || typeof op !== "object") {
      throw new Error(`INVALID_TRACE: op[${i}] is missing`);
    }
    if (op.type === "put") {
      if (typeof op.key !== "string" || !isPrintableAscii(op.key)) {
        throw new Error(
          `INVALID_TRACE: op[${i}].key must be 1-64 printable ASCII chars`,
        );
      }
      if (typeof op.value !== "string" || !isPrintableAscii(op.value)) {
        throw new Error(
          `INVALID_TRACE: op[${i}].value must be 1-64 printable ASCII chars`,
        );
      }
    } else if (op.type !== "checkpoint") {
      throw new Error(`INVALID_TRACE: op[${i}] has unknown type`);
    }
  }
  if (!Array.isArray(trace.crashDecisions)) {
    throw new Error("INVALID_TRACE: crashDecisions must be an array");
  }
  for (let i = 0; i < trace.crashDecisions.length; i++) {
    const decision = trace.crashDecisions[i];
    if (
      decision === undefined ||
      decision === null ||
      typeof decision !== "object" ||
      (decision.keep !== "all" &&
        decision.keep !== "none" &&
        decision.keep !== "torn")
    ) {
      throw new Error(
        `INVALID_TRACE: crashDecisions[${i}] has unknown keep type`,
      );
    }
    if (
      decision.tornBytes !== undefined &&
      (!Number.isFinite(decision.tornBytes) ||
        !Number.isInteger(decision.tornBytes) ||
        decision.tornBytes < 0)
    ) {
      throw new Error(
        `INVALID_TRACE: crashDecisions[${i}].tornBytes must be a non-negative integer`,
      );
    }
  }
}

export function execute(trace: Trace, bugs: BugFlags): ExecuteOutput {
  validateTrace(trace);

  const disk = new FakeDisk(trace.crashBeforeDiskOp);
  const store = new KvStore(disk, bugs);

  const startedPuts: Array<{ key: string; value: string }> = [];
  let inFlight: { key: string; value: string } | null = null;
  let ackCount = 0;

  for (let opIndex = 0; opIndex < trace.ops.length; opIndex++) {
    const op = trace.ops[opIndex];
    if (op === undefined) {
      throw new Error(`INVALID_TRACE: op[${opIndex}] is missing`);
    }
    disk.setOpIndex(opIndex);

    if (op.type === "put") {
      const put = { key: op.key, value: op.value };
      startedPuts.push(put);
      inFlight = put;
      const events = disk.getEvents();
      const eventStart = events.length;
      const acksBefore = ackCount;
      const countNewAcks = (): void => {
        for (let i = eventStart; i < events.length; i++) {
          if (events[i]?.type === "ack") {
            ackCount += 1;
          }
        }
      };
      try {
        store.put(op.key, op.value);
      } catch (err) {
        if (err instanceof CrashStopError) {
          countNewAcks();
          if (ackCount > acksBefore) {
            inFlight = null;
          }
          break;
        }
        throw err;
      }
      countNewAcks();
      inFlight = null;
    } else {
      try {
        store.checkpoint();
      } catch (err) {
        if (err instanceof CrashStopError) {
          break;
        }
        throw err;
      }
    }
  }

  disk.setOpIndex(null);
  disk.crash(trace.crashDecisions);

  // Recovery: build a new KvStore from durable disk state (Contract 8.2 step 5)
  const recoveryStore = new KvStore(disk, bugs);
  let recovered: Map<string, string> | null = null;
  let recoveryError: string | null = null;

  try {
    recovered = recoveryStore.recover();
    const stateObj = Object.fromEntries(recovered);
    disk.emitRecover(true, undefined, stateObj);
  } catch (err) {
    recoveryError = err instanceof Error ? err.message : String(err);
    disk.emitRecover(false, recoveryError);
  }

  const events = disk.getEvents();
  const result = check({
    events,
    startedPuts,
    inFlight,
    recovered,
    recoveryError,
  });

  return {
    events,
    result,
    crashedMidWorkload: disk.crashedMidWorkload,
  };
}
