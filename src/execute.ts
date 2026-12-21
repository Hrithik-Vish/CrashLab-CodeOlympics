import { check } from "./checker.js";
import { CrashStopError, FakeDisk } from "./disk.js";
import { KvStore } from "./kv.js";
import type {
  BugFlags,
  Event,
  ExecuteOutput,
  Op,
  RecoveryCrash,
  Trace,
  TraceV1,
  TraceV2,
} from "./types.js";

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
  if (trace.traceVersion === 1) {
    validateTraceV1(trace);
    return;
  }
  if (trace.traceVersion === 2) {
    validateTraceV2(trace);
    return;
  }
  throw new Error("INVALID_TRACE: traceVersion must be 1 or 2");
}

function validateTraceV1(trace: TraceV1): void {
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

function validateTraceV2(trace: TraceV2): void {
  if (
    trace.seed !== null &&
    (typeof trace.seed !== "number" ||
      !Number.isFinite(trace.seed) ||
      !Number.isInteger(trace.seed))
  ) {
    throw new Error("INVALID_TRACE: seed must be null or an integer");
  }
  if (!Array.isArray(trace.cycles) || trace.cycles.length === 0) {
    throw new Error("INVALID_TRACE: cycles must be a non-empty array");
  }
  for (let cycleIndex = 0; cycleIndex < trace.cycles.length; cycleIndex += 1) {
    const cycle = trace.cycles[cycleIndex];
    if (cycle === undefined || cycle === null || typeof cycle !== "object") {
      throw new Error(`INVALID_TRACE: cycle[${cycleIndex}] is missing`);
    }
    validateOps(cycle.ops, `cycle[${cycleIndex}].ops`);
    validateCrashPoint(
      cycle.crashBeforeDiskOp,
      `cycle[${cycleIndex}].crashBeforeDiskOp`,
    );
    validateCrashDecisions(
      cycle.crashDecisions,
      `cycle[${cycleIndex}].crashDecisions`,
    );
    if (!Array.isArray(cycle.recoveryCrashes)) {
      throw new Error(
        `INVALID_TRACE: cycle[${cycleIndex}].recoveryCrashes must be an array`,
      );
    }
    for (
      let recoveryIndex = 0;
      recoveryIndex < cycle.recoveryCrashes.length;
      recoveryIndex += 1
    ) {
      const interruption = cycle.recoveryCrashes[recoveryIndex];
      if (
        interruption === undefined ||
        interruption === null ||
        typeof interruption !== "object"
      ) {
        throw new Error(
          `INVALID_TRACE: cycle[${cycleIndex}].recoveryCrashes[${recoveryIndex}] is missing`,
        );
      }
      validateCrashPoint(
        interruption.crashBeforeDiskOp,
        `cycle[${cycleIndex}].recoveryCrashes[${recoveryIndex}].crashBeforeDiskOp`,
      );
      validateCrashDecisions(
        interruption.crashDecisions,
        `cycle[${cycleIndex}].recoveryCrashes[${recoveryIndex}].crashDecisions`,
      );
    }
  }
}

function validateCrashPoint(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`INVALID_TRACE: ${name} must be a non-negative integer`);
  }
}

function validateOps(ops: Op[], name: string): void {
  if (!Array.isArray(ops)) {
    throw new Error(`INVALID_TRACE: ${name} must be an array`);
  }
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    if (op === undefined || op === null || typeof op !== "object") {
      throw new Error(`INVALID_TRACE: ${name}[${i}] is missing`);
    }
    if (op.type === "put") {
      if (typeof op.key !== "string" || !isPrintableAscii(op.key)) {
        throw new Error(
          `INVALID_TRACE: ${name}[${i}].key must be 1-64 printable ASCII chars`,
        );
      }
      if (typeof op.value !== "string" || !isPrintableAscii(op.value)) {
        throw new Error(
          `INVALID_TRACE: ${name}[${i}].value must be 1-64 printable ASCII chars`,
        );
      }
    } else if (op.type !== "checkpoint") {
      throw new Error(`INVALID_TRACE: ${name}[${i}] has unknown type`);
    }
  }
}

function validateCrashDecisions(
  crashDecisions: RecoveryCrash["crashDecisions"],
  name: string,
): void {
  if (!Array.isArray(crashDecisions)) {
    throw new Error(`INVALID_TRACE: ${name} must be an array`);
  }
  for (let i = 0; i < crashDecisions.length; i += 1) {
    const decision = crashDecisions[i];
    if (
      decision === undefined ||
      decision === null ||
      typeof decision !== "object" ||
      (decision.keep !== "all" &&
        decision.keep !== "none" &&
        decision.keep !== "torn")
    ) {
      throw new Error(`INVALID_TRACE: ${name}[${i}] has unknown keep type`);
    }
    if (
      decision.tornBytes !== undefined &&
      (!Number.isFinite(decision.tornBytes) ||
        !Number.isInteger(decision.tornBytes) ||
        decision.tornBytes < 0)
    ) {
      throw new Error(
        `INVALID_TRACE: ${name}[${i}].tornBytes must be a non-negative integer`,
      );
    }
  }
}

export function execute(trace: Trace, bugs: BugFlags): ExecuteOutput {
  validateTrace(trace);
  if (trace.traceVersion === 1) {
    return executeV1(trace, bugs);
  }
  return executeV2(trace, bugs);
}

function executeV1(trace: TraceV1, bugs: BugFlags): ExecuteOutput {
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
  disk.setCrashBeforeDiskOp(null);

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

function lastAckedValues(events: readonly Event[]): Map<string, string> {
  const acked = new Map<string, string>();
  for (const event of events) {
    if (event.type === "ack") {
      acked.set(event.key, event.value);
    }
  }
  return acked;
}

export function executeV2(trace: TraceV2, bugs: BugFlags): ExecuteOutput {
  const disk = new FakeDisk();
  const startedPuts: Array<{ key: string; value: string }> = [];
  let store = new KvStore(disk, bugs);
  let previousRecovered: Map<string, string> | undefined;
  let previousAcked = new Map<string, string>();
  let previousStartedPutCount = 0;
  let crashedMidWorkload = false;
  let result: ExecuteOutput["result"] = { passed: true };
  let nextOpIndex = 0;

  for (let cycleIndex = 0; cycleIndex < trace.cycles.length; cycleIndex += 1) {
    const cycle = trace.cycles[cycleIndex];
    if (cycle === undefined) {
      throw new Error(`INVALID_TRACE: cycle[${cycleIndex}] is missing`);
    }
    const cycleOpStart = nextOpIndex;
    nextOpIndex += cycle.ops.length;
    let inFlight: { key: string; value: string } | null = null;
    const cycleStartDiskSeq = disk.getDiskSeq();
    disk.setCrashBeforeDiskOp(cycleStartDiskSeq + cycle.crashBeforeDiskOp);

    for (
      let cycleOpIndex = 0;
      cycleOpIndex < cycle.ops.length;
      cycleOpIndex += 1
    ) {
      const op = cycle.ops[cycleOpIndex];
      if (op === undefined) {
        throw new Error(`INVALID_TRACE: cycle op[${cycleOpIndex}] is missing`);
      }
      disk.setOpIndex(cycleOpStart + cycleOpIndex);

      if (op.type === "put") {
        const put = { key: op.key, value: op.value };
        startedPuts.push(put);
        inFlight = put;
        const events = disk.getEvents();
        const eventStart = events.length;
        try {
          store.put(op.key, op.value);
          inFlight = null;
        } catch (error) {
          if (!(error instanceof CrashStopError)) {
            throw error;
          }
          const acknowledged = events
            .slice(eventStart)
            .some((event) => event.type === "ack");
          if (acknowledged) {
            inFlight = null;
          }
          crashedMidWorkload = true;
          break;
        }
      } else {
        try {
          store.checkpoint();
        } catch (error) {
          if (!(error instanceof CrashStopError)) {
            throw error;
          }
          crashedMidWorkload = true;
          break;
        }
      }
    }

    disk.setOpIndex(null);
    disk.setCrashBeforeDiskOp(null);
    disk.crash(cycle.crashDecisions);

    let interruptionIndex = 0;
    let recovered: Map<string, string> | null = null;
    let recoveryError: string | null = null;
    let completedBeforeUnreachedCrash = false;
    let recoveryStore = new KvStore(disk, bugs);
    while (interruptionIndex < cycle.recoveryCrashes.length) {
      const interruption = cycle.recoveryCrashes[interruptionIndex];
      if (interruption === undefined) {
        throw new Error(
          `INVALID_TRACE: recovery interruption[${interruptionIndex}] is missing`,
        );
      }
      const recoveryStartDiskSeq = disk.getDiskSeq();
      disk.setCrashBeforeDiskOp(
        recoveryStartDiskSeq + interruption.crashBeforeDiskOp,
      );
      recoveryStore = new KvStore(disk, bugs);

      try {
        recovered = recoveryStore.recover();
      } catch (error) {
        if (error instanceof CrashStopError) {
          disk.setCrashBeforeDiskOp(null);
          disk.crash(interruption.crashDecisions);
          interruptionIndex += 1;
          continue;
        }
        disk.setCrashBeforeDiskOp(null);
        recoveryError = error instanceof Error ? error.message : String(error);
        break;
      }

      const recoveryDiskOps = disk.getDiskSeq() - recoveryStartDiskSeq;
      if (interruption.crashBeforeDiskOp > recoveryDiskOps) {
        completedBeforeUnreachedCrash = true;
        interruptionIndex = cycle.recoveryCrashes.length;
        break;
      }
      if (interruption.crashBeforeDiskOp === recoveryDiskOps) {
        disk.setCrashBeforeDiskOp(null);
        disk.crash(interruption.crashDecisions);
        interruptionIndex += 1;
        continue;
      }

      throw new Error("INVALID_TRACE: recovery crash point was not reached");
    }

    if (recoveryError === null && !completedBeforeUnreachedCrash) {
      disk.setCrashBeforeDiskOp(null);
      recoveryStore = new KvStore(disk, bugs);
      try {
        recovered = recoveryStore.recover();
      } catch (error) {
        recoveryError = error instanceof Error ? error.message : String(error);
      }
    }
    if (recovered !== null) {
      disk.emitRecover(true, undefined, Object.fromEntries(recovered));
    } else {
      disk.emitRecover(false, recoveryError ?? "Recovery failed");
    }

    const events = disk.getEvents();
    const recoveryResult = check({
      events,
      startedPuts,
      inFlight,
      recovered,
      recoveryError,
      ...(previousRecovered === undefined ? {} : { previousRecovered }),
      previousAcked,
      putsSincePreviousRecovery: startedPuts.slice(previousStartedPutCount),
    });
    if (result.passed && !recoveryResult.passed) {
      result = recoveryResult;
    }
    if (recovered === null) {
      return { events, result, crashedMidWorkload };
    }

    previousRecovered = new Map(recovered);
    previousAcked = lastAckedValues(events);
    previousStartedPutCount = startedPuts.length;
    store = recoveryStore;
  }

  return { events: disk.getEvents(), result, crashedMidWorkload };
}
