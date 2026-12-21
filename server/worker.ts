import { parentPort, workerData } from "node:worker_threads";
import { execute } from "../src/execute.js";
import { findFailure } from "../src/runner.js";
import { shrink } from "../src/shrink.js";
import { failureStory } from "../src/story.js";
import type { BugFlags, Trace } from "../src/types.js";

type WorkerRequest =
  | {
      kind: "search";
      bugs: BugFlags;
      firstSeed: number;
      seedCount: number;
      maxOps: number;
    }
  | { kind: "shrink"; trace: Trace; bugs: BugFlags };

type WorkerResponse =
  | { ok: true; value: unknown }
  | { ok: false; status: number; error: string };

const port = parentPort;
if (port === null) {
  throw new Error("Worker must be started by the API server");
}

function run(request: WorkerRequest): unknown {
  if (request.kind === "search") {
    const { failure, seedsTried } = findFailure(
      request.bugs,
      request.firstSeed,
      request.seedCount,
      { maxOps: request.maxOps },
    );
    return {
      failure,
      seedsTried,
      story:
        failure !== null && !failure.output.result.passed
          ? failureStory(
              failure.trace,
              failure.output.events,
              failure.output.result,
              failure.output.crashedMidWorkload,
            )
          : null,
    };
  }

  const original = execute(request.trace, request.bugs);
  if (original.result.passed) {
    throw Object.assign(new Error("Trace passes with the selected bugs"), {
      status: 400,
    });
  }

  const shrunk = shrink(request.trace, request.bugs, original.result.signature);
  const output = execute(shrunk.trace, request.bugs);
  if (output.result.passed) {
    throw new Error("Shrinking produced a trace that no longer fails");
  }
  return {
    trace: shrunk.trace,
    executions: shrunk.executions,
    output,
    story: failureStory(
      shrunk.trace,
      output.events,
      output.result,
      output.crashedMidWorkload,
    ),
  };
}

try {
  const value = run(workerData as WorkerRequest);
  port.postMessage({ ok: true, value } satisfies WorkerResponse);
} catch (error) {
  const status =
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 400
      ? 400
      : 500;
  port.postMessage({
    ok: false,
    status,
    error: error instanceof Error ? error.message : String(error),
  } satisfies WorkerResponse);
}
