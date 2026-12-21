import type { Event, Result, Trace } from "./types.js";

function describeEvent(event: Event): string | null {
  switch (event.type) {
    case "write":
      return `${event.file} written`;
    case "fsync":
      return `fsynced ${event.file}`;
    case "truncate":
      return `truncated ${event.file}`;
    case "rename":
      return `renamed ${event.from} to ${event.to}`;
    case "fsyncDir":
      return "directory fsynced";
    case "ack":
      return `acked ${event.key}=${event.value}`;
    case "crash":
    case "recover":
      return null;
  }
}

function describeCrashOutcome(
  outcome: Extract<Event, { type: "crash" }>["outcomes"][number],
): string {
  if (outcome.applied === "torn") {
    return `${outcome.target} torn (${outcome.bytesKept}/${outcome.bytesTotal} bytes kept)`;
  }
  return `${outcome.target} ${outcome.applied === "all" ? "kept" : "dropped"}`;
}

export function failureStory(
  trace: Trace,
  events: readonly Event[],
  failure: Extract<Result, { passed: false }>,
  crashedMidWorkload: boolean,
): string {
  if (trace.traceVersion === 2) {
    return failureStoryV2(trace, events, failure, crashedMidWorkload);
  }

  const steps: string[] = [];
  for (let opIndex = 0; opIndex < trace.ops.length; opIndex += 1) {
    const op = trace.ops[opIndex];
    if (op === undefined) {
      continue;
    }
    const opEvents = events.filter((event) => event.opIndex === opIndex);
    if (opEvents.length === 0) {
      continue;
    }
    steps.push(op.type === "put" ? `put ${op.key}=${op.value}` : "checkpoint");
    for (const event of opEvents) {
      const description = describeEvent(event);
      if (description !== null) {
        steps.push(description);
      }
    }
  }

  const crash = events.find((event) => event.type === "crash");
  if (!crashedMidWorkload) {
    steps.push("crash after the last operation");
  } else {
    const previousDiskOp = events
      .filter(
        (event) =>
          "diskSeq" in event && event.diskSeq < trace.crashBeforeDiskOp,
      )
      .at(-1);
    if (
      previousDiskOp?.type === "write" &&
      previousDiskOp.diskSeq + 1 === trace.crashBeforeDiskOp
    ) {
      steps.push(`crash before fsync(${previousDiskOp.file})`);
    } else {
      steps.push(`crash before disk op ${trace.crashBeforeDiskOp}`);
    }
  }
  if (crash?.type === "crash") {
    steps.push(...crash.outcomes.map(describeCrashOutcome));
  }

  const recovery = events.find((event) => event.type === "recover");
  if (recovery?.type === "recover") {
    if (recovery.ok) {
      const state = Object.entries(recovery.state ?? {})
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => `${key}=${value}`);
      steps.push(
        `recovered state ${state.length === 0 ? "empty" : state.join(", ")}`,
      );
    } else {
      steps.push(`recovery failed: ${recovery.error ?? "unknown error"}`);
    }
  }
  const key = failure.key ?? "database";
  const description =
    failure.signature === "ACKED_KEY_LOST"
      ? `${key} lost after recovery (it was acknowledged)`
      : failure.signature === "STALE_VALUE"
        ? `${key} recovered with a stale value`
        : failure.signature === "CORRUPT_VALUE"
          ? `${key} recovered with a corrupt value`
          : failure.signature === "PHANTOM_KEY"
            ? `${key} appeared without a write`
            : `recovery crashed: ${failure.message}`;
  steps.push(`failure ${failure.signature}: ${description}`);
  return steps.join(" → ");
}

function failureStoryV2(
  trace: Extract<Trace, { traceVersion: 2 }>,
  events: readonly Event[],
  failure: Extract<Result, { passed: false }>,
  crashedMidWorkload: boolean,
): string {
  const steps: string[] = [];
  let opIndex = 0;
  for (const cycle of trace.cycles) {
    for (const op of cycle.ops) {
      const opEvents = events.filter((event) => event.opIndex === opIndex);
      if (opEvents.length > 0) {
        steps.push(
          op.type === "put" ? `put ${op.key}=${op.value}` : "checkpoint",
        );
        for (const event of opEvents) {
          const description = describeEvent(event);
          if (description !== null) {
            steps.push(description);
          }
        }
      }
      opIndex += 1;
    }
  }

  for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
    const event = events[eventIndex];
    if (event === undefined) {
      continue;
    }
    if (event.type === "crash") {
      const previousDiskOp = events
        .slice(0, eventIndex)
        .filter((prior) => "diskSeq" in prior)
        .at(-1);
      steps.push(
        previousDiskOp?.type === "write"
          ? `crash before fsync(${previousDiskOp.file})`
          : "crash",
      );
      steps.push(...event.outcomes.map(describeCrashOutcome));
    } else if (event.type === "recover") {
      if (event.ok) {
        const state = Object.entries(event.state ?? {})
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, value]) => `${key}=${value}`);
        steps.push(
          `recovered state ${state.length === 0 ? "empty" : state.join(", ")}`,
        );
      } else {
        steps.push(`recovery failed: ${event.error ?? "unknown error"}`);
      }
    }
  }

  if (crashedMidWorkload) {
    steps.push("a workload operation was interrupted by a crash");
  }
  const key = failure.key ?? "database";
  const description =
    failure.signature === "ACKED_KEY_LOST"
      ? `${key} lost after recovery (it was acknowledged)`
      : failure.signature === "STALE_VALUE"
        ? `${key} recovered with a stale value`
        : failure.signature === "CORRUPT_VALUE"
          ? `${key} recovered with a corrupt value`
          : failure.signature === "PHANTOM_KEY"
            ? `${key} appeared without a write`
            : `recovery crashed: ${failure.message}`;
  steps.push(`failure ${failure.signature}: ${description}`);
  return steps.join(" → ");
}
