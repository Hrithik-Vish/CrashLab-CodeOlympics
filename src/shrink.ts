import { execute } from "./execute.js";
import type {
  BugFlags,
  CrashDecision,
  ExecuteOutput,
  FailureSignature,
  Trace,
  TraceCycle,
  TraceV1,
  TraceV2,
} from "./types.js";

export interface ShrinkResult {
  trace: Trace;
  executions: number;
}

const DEFAULT_MAX_EXECUTIONS = 5000;

export function shrink(
  trace: Trace,
  bugs: BugFlags,
  signature: FailureSignature,
  maxExecutions: number = DEFAULT_MAX_EXECUTIONS,
): ShrinkResult {
  return shrinkDispatch(trace, bugs, signature, maxExecutions);
}

function shrinkDispatch(
  trace: Trace,
  bugs: BugFlags,
  signature: FailureSignature,
  maxExecutions: number,
): ShrinkResult {
  if (trace.traceVersion === 2) {
    return shrinkV2(trace, bugs, signature, maxExecutions);
  }

  let executions = 0;
  let changed = false;
  // The seed no longer generates a shrunk trace, so it is cleared.
  let best: TraceV1 = { ...trace, seed: null };
  let bestOutput: ExecuteOutput;

  // Without any budget the failure cannot even be confirmed.
  if (maxExecutions < 1) {
    return { trace: best, executions };
  }

  function shrinkV2(
    trace: TraceV2,
    bugs: BugFlags,
    signature: FailureSignature,
    maxExecutions: number,
  ): ShrinkResult {
    let executions = 0;
    let changed = false;
    let best: TraceV2 = { ...trace, seed: null };

    if (maxExecutions < 1) {
      return { trace: best, executions };
    }

    const exhausted = (): boolean => executions >= maxExecutions;
    const run = (candidate: TraceV2): ExecuteOutput | null => {
      if (exhausted()) {
        return null;
      }
      executions += 1;
      const output = execute(candidate, bugs);
      return !output.result.passed && output.result.signature === signature
        ? output
        : null;
    };
    const attempt = (candidate: TraceV2): boolean => {
      const output = run(candidate);
      if (output === null) {
        return false;
      }
      best = candidate;
      changed = true;
      return true;
    };

    const first = run(best);
    if (first === null) {
      throw new Error(`shrink: trace does not fail with ${signature}`);
    }
    const shrinkOps = (): void => {
      for (
        let cycleIndex = 0;
        cycleIndex < best.cycles.length;
        cycleIndex += 1
      ) {
        let chunks = 2;
        while ((best.cycles[cycleIndex]?.ops.length ?? 0) > 0 && !exhausted()) {
          const cycle = best.cycles[cycleIndex];
          if (cycle === undefined) {
            break;
          }
          const length = cycle.ops.length;
          const size = Math.ceil(length / chunks);
          let removed = false;
          for (let start = 0; start < length && !removed; start += size) {
            let candidate = best;
            for (
              let opIndex = Math.min(start + size, length) - 1;
              opIndex >= start;
              opIndex -= 1
            ) {
              candidate = removeOpFromTrace(candidate, cycleIndex, opIndex);
            }
            removed = attempt(candidate);
          }
          if (removed) {
            chunks = Math.max(chunks - 1, 2);
          } else if (size === 1) {
            break;
          } else {
            chunks = Math.min(chunks * 2, length);
          }
        }
      }
    };

    const shrinkCrashPlans = (): void => {
      for (
        let cycleIndex = 0;
        cycleIndex < best.cycles.length && !exhausted();
        cycleIndex += 1
      ) {
        const cycle = best.cycles[cycleIndex];
        if (cycle === undefined) {
          continue;
        }
        for (let kept = 0; kept < cycle.crashDecisions.length; kept += 1) {
          const candidate = replaceCycle(best, cycleIndex, {
            ...cycle,
            crashDecisions: cycle.crashDecisions.slice(0, kept),
          });
          if (attempt(candidate)) {
            break;
          }
        }
        for (
          let decisionIndex = 0;
          decisionIndex < cycle.crashDecisions.length;
          decisionIndex += 1
        ) {
          const decision = cycle.crashDecisions[decisionIndex];
          if (decision?.keep === "none") {
            continue;
          }
          const crashDecisions = [...cycle.crashDecisions];
          crashDecisions[decisionIndex] = { keep: "none" };
          attempt(replaceCycle(best, cycleIndex, { ...cycle, crashDecisions }));
        }
        for (
          let recoveryIndex = 0;
          recoveryIndex < cycle.recoveryCrashes.length;
          recoveryIndex += 1
        ) {
          attempt(
            replaceCycle(best, cycleIndex, {
              ...cycle,
              recoveryCrashes: cycle.recoveryCrashes.filter(
                (_, index) => index !== recoveryIndex,
              ),
            }),
          );
        }
        for (
          let recoveryIndex = 0;
          recoveryIndex < cycle.recoveryCrashes.length;
          recoveryIndex += 1
        ) {
          const recoveryCrash = cycle.recoveryCrashes[recoveryIndex];
          if (recoveryCrash === undefined) {
            continue;
          }
          for (
            let kept = 0;
            kept < recoveryCrash.crashDecisions.length;
            kept += 1
          ) {
            const recoveryCrashes = [...cycle.recoveryCrashes];
            recoveryCrashes[recoveryIndex] = {
              ...recoveryCrash,
              crashDecisions: recoveryCrash.crashDecisions.slice(0, kept),
            };
            if (
              attempt(
                replaceCycle(best, cycleIndex, { ...cycle, recoveryCrashes }),
              )
            ) {
              break;
            }
          }
          for (
            let decisionIndex = 0;
            decisionIndex < recoveryCrash.crashDecisions.length;
            decisionIndex += 1
          ) {
            const decision = recoveryCrash.crashDecisions[decisionIndex];
            if (decision?.keep === "none") {
              continue;
            }
            const recoveryCrashes = [...cycle.recoveryCrashes];
            const crashDecisions = [...recoveryCrash.crashDecisions];
            crashDecisions[decisionIndex] = { keep: "none" };
            recoveryCrashes[recoveryIndex] = {
              ...recoveryCrash,
              crashDecisions,
            };
            attempt(
              replaceCycle(best, cycleIndex, { ...cycle, recoveryCrashes }),
            );
          }
        }
      }
    };

    const simplifyValues = (): void => {
      for (
        let cycleIndex = 0;
        cycleIndex < best.cycles.length;
        cycleIndex += 1
      ) {
        const cycle = best.cycles[cycleIndex];
        if (cycle === undefined) {
          continue;
        }
        for (const key of new Set(
          cycle.ops.flatMap((op) =>
            op.type === "put" && op.key !== "k0" ? [op.key] : [],
          ),
        )) {
          attempt(
            replaceCycle(best, cycleIndex, {
              ...cycle,
              ops: cycle.ops.map((op) =>
                op.type === "put" && op.key === key ? { ...op, key: "k0" } : op,
              ),
            }),
          );
        }
        for (let opIndex = 0; opIndex < cycle.ops.length; opIndex += 1) {
          const op = cycle.ops[opIndex];
          if (op?.type !== "put" || op.value === "v") {
            continue;
          }
          const ops = [...cycle.ops];
          ops[opIndex] = { ...op, value: "v" };
          attempt(replaceCycle(best, cycleIndex, { ...cycle, ops }));
        }
        for (
          let decisionIndex = 0;
          decisionIndex < cycle.crashDecisions.length;
          decisionIndex += 1
        ) {
          const decision = cycle.crashDecisions[decisionIndex];
          if (decision?.keep === "torn" && decision.tornBytes !== 1) {
            const crashDecisions = [...cycle.crashDecisions];
            crashDecisions[decisionIndex] = { keep: "torn", tornBytes: 1 };
            attempt(
              replaceCycle(best, cycleIndex, { ...cycle, crashDecisions }),
            );
          }
        }
        for (
          let recoveryIndex = 0;
          recoveryIndex < cycle.recoveryCrashes.length;
          recoveryIndex += 1
        ) {
          const recoveryCrash = cycle.recoveryCrashes[recoveryIndex];
          if (recoveryCrash === undefined) {
            continue;
          }
          for (
            let decisionIndex = 0;
            decisionIndex < recoveryCrash.crashDecisions.length;
            decisionIndex += 1
          ) {
            const decision = recoveryCrash.crashDecisions[decisionIndex];
            if (decision?.keep !== "torn" || decision.tornBytes === 1) {
              continue;
            }
            const recoveryCrashes = [...cycle.recoveryCrashes];
            const crashDecisions = [...recoveryCrash.crashDecisions];
            crashDecisions[decisionIndex] = { keep: "torn", tornBytes: 1 };
            recoveryCrashes[recoveryIndex] = {
              ...recoveryCrash,
              crashDecisions,
            };
            attempt(
              replaceCycle(best, cycleIndex, { ...cycle, recoveryCrashes }),
            );
          }
        }
      }
    };

    const lowerCrashPoints = (): void => {
      for (
        let cycleIndex = 0;
        cycleIndex < best.cycles.length;
        cycleIndex += 1
      ) {
        let low = 0;
        let high = best.cycles[cycleIndex]?.crashBeforeDiskOp ?? 0;
        while (low < high && !exhausted()) {
          const middle = Math.floor((low + high) / 2);
          const cycle = best.cycles[cycleIndex];
          if (cycle === undefined) {
            break;
          }
          if (
            attempt(
              replaceCycle(best, cycleIndex, {
                ...cycle,
                crashBeforeDiskOp: middle,
              }),
            )
          ) {
            high = middle;
          } else {
            low = middle + 1;
          }
        }
        const cycle = best.cycles[cycleIndex];
        if (cycle === undefined) {
          continue;
        }
        for (
          let recoveryIndex = 0;
          recoveryIndex < cycle.recoveryCrashes.length && !exhausted();
          recoveryIndex += 1
        ) {
          let recoveryLow = 0;
          let recoveryHigh =
            cycle.recoveryCrashes[recoveryIndex]?.crashBeforeDiskOp ?? 0;
          while (recoveryLow < recoveryHigh && !exhausted()) {
            const middle = Math.floor((recoveryLow + recoveryHigh) / 2);
            const recoveryCrashes = [...cycle.recoveryCrashes];
            const recoveryCrash = recoveryCrashes[recoveryIndex];
            if (recoveryCrash === undefined) {
              break;
            }
            recoveryCrashes[recoveryIndex] = {
              ...recoveryCrash,
              crashBeforeDiskOp: middle,
            };
            if (
              attempt(
                replaceCycle(best, cycleIndex, { ...cycle, recoveryCrashes }),
              )
            ) {
              recoveryHigh = middle;
            } else {
              recoveryLow = middle + 1;
            }
          }
        }
      }
    };

    do {
      changed = false;
      shrinkOps();
      shrinkCrashPlans();
      simplifyValues();
      lowerCrashPoints();
    } while (changed && !exhausted());

    return { trace: best, executions };
  }

  function replaceCycle(
    trace: TraceV2,
    cycleIndex: number,
    cycle: TraceCycle,
  ): TraceV2 {
    return {
      ...trace,
      cycles: trace.cycles.map((current, index) =>
        index === cycleIndex ? cycle : current,
      ),
    };
  }

  function removeOpFromTrace(
    trace: TraceV2,
    cycleIndex: number,
    opIndex: number,
  ): TraceV2 {
    const cycle = trace.cycles[cycleIndex];
    if (cycle === undefined) {
      return trace;
    }
    return replaceCycle(trace, cycleIndex, {
      ...cycle,
      ops: cycle.ops.filter((_, index) => index !== opIndex),
    });
  }

  const exhausted = (): boolean => executions >= maxExecutions;

  // Runs the candidate; returns its output only if the signature is the same.
  const run = (candidate: TraceV1): ExecuteOutput | null => {
    if (exhausted()) {
      return null;
    }
    executions += 1;
    const output = execute(candidate, bugs);
    const { result } = output;
    return !result.passed && result.signature === signature ? output : null;
  };

  const attempt = (candidate: TraceV1): boolean => {
    const output = run(candidate);
    if (output === null) {
      return false;
    }
    best = candidate;
    bestOutput = output;
    changed = true;
    return true;
  };

  const first = run(best);
  if (first === null) {
    throw new Error(`shrink: trace does not fail with ${signature}`);
  }
  bestOutput = first;

  // Removes ops [start, end) and moves the crash point back by the number of
  // disk ops those ops ran before it.
  const withoutOps = (start: number, end: number): TraceV1 => {
    const ranBeforeCrash = bestOutput.events.filter(
      (event) =>
        "diskSeq" in event &&
        event.diskSeq < best.crashBeforeDiskOp &&
        event.opIndex !== null &&
        event.opIndex >= start &&
        event.opIndex < end,
    ).length;
    return {
      ...best,
      ops: [...best.ops.slice(0, start), ...best.ops.slice(end)],
      crashBeforeDiskOp: best.crashBeforeDiskOp - ranBeforeCrash,
    };
  };

  // ddmin: remove ever smaller chunks of ops.
  const shrinkOps = (): void => {
    let chunks = 2;
    while (best.ops.length > 0 && !exhausted()) {
      const length = best.ops.length;
      const size = Math.ceil(length / chunks);
      let removed = false;
      for (let start = 0; start < length && !removed; start += size) {
        removed = attempt(withoutOps(start, Math.min(start + size, length)));
      }
      if (removed) {
        chunks = Math.max(chunks - 1, 2);
      } else if (size === 1) {
        return;
      } else {
        chunks = Math.min(chunks * 2, length);
      }
    }
  };

  const withDecisions = (crashDecisions: CrashDecision[]): TraceV1 => ({
    ...best,
    crashDecisions,
  });

  const shrinkDecisions = (): void => {
    // Drop as many trailing entries as possible.
    const length = best.crashDecisions.length;
    for (let kept = 0; kept < length; kept += 1) {
      if (attempt(withDecisions(best.crashDecisions.slice(0, kept)))) {
        break;
      }
    }
    for (let i = 0; i < best.crashDecisions.length; i += 1) {
      if (best.crashDecisions[i]?.keep !== "none") {
        const next = [...best.crashDecisions];
        next[i] = { keep: "none" };
        attempt(withDecisions(next));
      }
    }
  };

  const simplifyTrace = (): void => {
    const keys = new Set(
      best.ops.flatMap((op) =>
        op.type === "put" && op.key !== "k0" ? [op.key] : [],
      ),
    );
    for (const key of keys) {
      attempt({
        ...best,
        ops: best.ops.map((op) =>
          op.type === "put" && op.key === key ? { ...op, key: "k0" } : op,
        ),
      });
    }

    for (let i = 0; i < best.ops.length; i += 1) {
      const op = best.ops[i];
      if (op?.type === "put" && op.value !== "v") {
        const ops = [...best.ops];
        ops[i] = { ...op, value: "v" };
        attempt({ ...best, ops });
      }
    }

    for (let i = 0; i < best.crashDecisions.length; i += 1) {
      const decision = best.crashDecisions[i];
      if (decision?.keep === "torn" && decision.tornBytes !== 1) {
        const crash = bestOutput.events.find((event) => event.type === "crash");
        const outcome =
          crash?.type === "crash"
            ? crash.outcomes.find((item) => item.pendingIndex === i)
            : undefined;
        const bytesTotal =
          outcome?.kind === "write" ? (outcome.bytesTotal ?? 0) : 0;
        const upper =
          bytesTotal >= 2
            ? Math.min(decision.tornBytes ?? 1, bytesTotal - 1)
            : 1;
        const candidates = Array.from(
          new Set([
            upper,
            Math.floor((upper * 3) / 4),
            Math.floor(upper / 2),
            1,
          ]),
        ).filter((value) => value < (decision.tornBytes ?? 1));
        for (const tornBytes of candidates) {
          const crashDecisions = [...best.crashDecisions];
          crashDecisions[i] = { keep: "torn", tornBytes };
          attempt(withDecisions(crashDecisions));
        }
      }
    }
  };

  // Binary search for a lower crash point. Failing is not monotonic in the
  // crash point, so this is a heuristic; every accepted value has been run.
  const lowerCrashPoint = (): void => {
    let low = 0;
    let high = best.crashBeforeDiskOp;
    while (low < high && !exhausted()) {
      const middle = Math.floor((low + high) / 2);
      if (attempt({ ...best, crashBeforeDiskOp: middle })) {
        high = middle;
      } else {
        low = middle + 1;
      }
    }
  };

  do {
    changed = false;
    shrinkOps();
    shrinkDecisions();
    simplifyTrace();
    lowerCrashPoint();
  } while (changed && !exhausted());

  return { trace: best, executions };
}
