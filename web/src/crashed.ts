import type { BugFlags, Event, Trace } from "../../src/types.js";

export function deriveCrashedMidWorkload(
  trace: Trace,
  events: readonly Event[],
  bugs: BugFlags,
): boolean {
  if (trace.traceVersion === 2) {
    return trace.cycles.some((cycle) => {
      const diskOps = cycle.ops.reduce(
        (total, op) =>
          total +
          (op.type === "put"
            ? 2
            : bugs.snapshotInPlace
              ? 5
              : bugs.noDirFsyncAfterRename
                ? 6
                : 7),
        0,
      );
      return cycle.crashBeforeDiskOp < diskOps;
    });
  }

  const lastOpIndex = trace.ops.length - 1;
  if (lastOpIndex < 0 || !events.some((event) => event.type === "crash")) {
    return false;
  }
  const lastOperation = trace.ops[lastOpIndex];
  if (lastOperation === undefined) return false;
  const operationEvents = events.filter(
    (event) => event.opIndex === lastOpIndex,
  );

  if (lastOperation.type === "put") {
    const ackIndex = operationEvents.findIndex(
      (event) =>
        event.type === "ack" &&
        event.key === lastOperation.key &&
        event.value === lastOperation.value,
    );
    if (ackIndex < 0) return true;
    return (
      bugs.ackBeforeFsync &&
      !operationEvents
        .slice(ackIndex + 1)
        .some((event) => event.type === "fsync" && event.file === "wal")
    );
  }

  const lastEvent = operationEvents.at(-1);
  if (lastEvent === undefined) return true;
  if (bugs.truncateBeforeSnapshotDurable) {
    if (bugs.snapshotInPlace) {
      return lastEvent.type !== "fsync" || lastEvent.file !== "snapshot";
    }
    return bugs.noDirFsyncAfterRename
      ? lastEvent.type !== "rename"
      : lastEvent.type !== "fsyncDir";
  }
  return lastEvent.type !== "fsync" || lastEvent.file !== "wal";
}
