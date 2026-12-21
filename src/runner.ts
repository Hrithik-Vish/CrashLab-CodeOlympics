import { execute } from "./execute.js";
import { type GenConfig, generateTrace } from "./generator.js";
import type {
  BugFlags,
  CrashDecision,
  CrashOutcome,
  ExecuteOutput,
  Trace,
  TraceV1,
} from "./types.js";

export interface FailureFound {
  seed: number;
  trace: Trace;
  output: ExecuteOutput;
}

export interface ExhaustiveFailure {
  trace: Trace;
  output: ExecuteOutput;
}

export interface ExhaustiveResult {
  crashPoints: number;
  cases: number;
  failure: ExhaustiveFailure | null;
}

function choicesFor(outcome: CrashOutcome): CrashDecision[] {
  const choices: CrashDecision[] = [{ keep: "all" }, { keep: "none" }];
  if (outcome.kind === "write") {
    if ((outcome.bytesTotal ?? 0) < 2) {
      choices.push({ keep: "torn", tornBytes: 1 });
    } else {
      for (
        let tornBytes = 1;
        tornBytes < (outcome.bytesTotal ?? 0);
        tornBytes += 1
      ) {
        choices.push({ keep: "torn", tornBytes });
      }
    }
  } else {
    choices.push({ keep: "torn" });
  }
  return choices;
}

export function enumerateCrashes(
  trace: TraceV1,
  bugs: BugFlags,
): ExhaustiveResult {
  if (trace.ops.length < 1 || trace.ops.length > 6) {
    throw new Error("EXHAUSTIVE_TRACE_SIZE: trace must contain 1 to 6 ops");
  }

  const uninterrupted = execute(
    {
      ...trace,
      crashBeforeDiskOp: Number.MAX_SAFE_INTEGER,
      crashDecisions: [],
    },
    bugs,
  );
  const diskOperationCount = uninterrupted.events.reduce(
    (max, event) =>
      "diskSeq" in event ? Math.max(max, event.diskSeq + 1) : max,
    0,
  );
  let cases = 0;
  let failure: ExhaustiveFailure | null = null;

  for (
    let crashBeforeDiskOp = 0;
    crashBeforeDiskOp <= diskOperationCount;
    crashBeforeDiskOp += 1
  ) {
    const baseTrace = {
      ...trace,
      crashBeforeDiskOp,
      crashDecisions: [],
    };
    const probe = execute(baseTrace, bugs);
    const crashEvent = probe.events.find((event) => event.type === "crash");
    if (crashEvent?.type !== "crash") {
      throw new Error("EXHAUSTIVE_TRACE_INVALID: missing crash event");
    }
    const outcomes = crashEvent.outcomes;
    const decisions: CrashDecision[] = [];

    const visit = (index: number): void => {
      if (index === outcomes.length) {
        const candidate = { ...baseTrace, crashDecisions: [...decisions] };
        const output = execute(candidate, bugs);
        cases += 1;
        if (failure === null && !output.result.passed) {
          failure = { trace: candidate, output };
        }
        return;
      }
      const outcome = outcomes[index];
      if (outcome === undefined) {
        throw new Error(`EXHAUSTIVE_TRACE_INVALID: missing outcome ${index}`);
      }
      for (const choice of choicesFor(outcome)) {
        decisions[index] = choice;
        visit(index + 1);
      }
    };
    visit(0);
  }

  return { crashPoints: diskOperationCount + 1, cases, failure };
}

// seedsTried counts every seed run, including the failing one.
export function findFailure(
  bugs: BugFlags,
  firstSeed: number,
  seedCount: number,
  config?: Partial<GenConfig>,
): { failure: FailureFound | null; seedsTried: number } {
  let seedsTried = 0;
  while (seedsTried < seedCount) {
    const seed = firstSeed + seedsTried;
    const trace = generateTrace(seed, config);
    const output = execute(trace, bugs);
    seedsTried += 1;
    if (!output.result.passed) {
      return { failure: { seed, trace, output }, seedsTried };
    }
  }
  return { failure: null, seedsTried };
}
