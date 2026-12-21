import type { ExecuteOutput, TraceV2 } from "./types.js";

export function getFiredRecoveryCrashCounts(
  trace: TraceV2,
  output: ExecuteOutput,
): number[] {
  const counts: number[] = [];
  let eventIndex = 0;

  for (const cycle of trace.cycles) {
    while (
      eventIndex < output.events.length &&
      output.events[eventIndex]?.type !== "crash"
    ) {
      eventIndex += 1;
    }
    if (eventIndex >= output.events.length) {
      counts.push(0);
      continue;
    }

    eventIndex += 1;
    let fired = 0;
    while (
      eventIndex < output.events.length &&
      output.events[eventIndex]?.type !== "recover"
    ) {
      if (output.events[eventIndex]?.type === "crash") {
        fired += 1;
      }
      eventIndex += 1;
    }
    if (output.events[eventIndex]?.type === "recover") {
      eventIndex += 1;
    }
    if (fired > cycle.recoveryCrashes.length) {
      throw new Error("recovery-crash-counts: found unexpected crash events");
    }
    counts.push(fired);
  }
  return counts;
}
