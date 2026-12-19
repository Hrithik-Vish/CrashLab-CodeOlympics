import { execute } from "./execute.js";
import type {
  BugFlags,
  CrashDecision,
  ExecuteOutput,
  FailureSignature,
  Trace,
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
  let executions = 0;
  let changed = false;
  // The seed no longer generates a shrunk trace, so it is cleared.
  let best: Trace = { ...trace, seed: null };
  let bestOutput: ExecuteOutput;

  // Without any budget the failure cannot even be confirmed.
  if (maxExecutions < 1) {
    return { trace: best, executions };
  }

  const exhausted = (): boolean => executions >= maxExecutions;

  // Runs the candidate; returns its output only if the signature is the same.
  const run = (candidate: Trace): ExecuteOutput | null => {
    if (exhausted()) {
      return null;
    }
    executions += 1;
    const output = execute(candidate, bugs);
    const { result } = output;
    return !result.passed && result.signature === signature ? output : null;
  };

  const attempt = (candidate: Trace): boolean => {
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
  const withoutOps = (start: number, end: number): Trace => {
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

  const withDecisions = (crashDecisions: CrashDecision[]): Trace => ({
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
