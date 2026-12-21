import type { Event } from "../../src/types.js";

export function describeEvent(e: Event): string {
  switch (e.type) {
    case "write":
      return `${e.file}, ${e.bytesHex.length / 2} bytes`;
    case "fsync":
    case "truncate":
      return e.file;
    case "fsyncDir":
      return "directory";
    case "rename":
      return `${e.from} → ${e.to}`;
    case "ack":
      return `${e.key}=${e.value}`;
    case "crash":
      return e.outcomes.length === 0
        ? "nothing pending"
        : e.outcomes
            .map((o) => {
              const how =
                o.applied === "all"
                  ? "kept"
                  : o.applied === "none"
                    ? "dropped"
                    : `torn ${o.bytesKept ?? 0}/${o.bytesTotal ?? 0}`;
              return `${o.target} ${how}`;
            })
            .join(", ");
    case "recover": {
      if (!e.ok) {
        return e.error ?? "recovery failed";
      }
      const pairs = Object.entries(e.state ?? {});
      return pairs.length === 0
        ? "empty"
        : pairs.map(([k, v]) => `${k}=${v}`).join(", ");
    }
  }
}

// Flags an ack emitted before its preceding write was fsynced.
export function ackNote(events: readonly Event[], index: number): string {
  const e = events[index];
  if (e === undefined || e.type !== "ack") {
    return "";
  }
  for (let j = index - 1; j >= 0; j -= 1) {
    const previous = events[j];
    if (previous === undefined || previous.opIndex !== e.opIndex) {
      break;
    }
    if (previous.type === "fsync") {
      return "";
    }
    if (previous.type === "write") {
      return "acked while write was still pending";
    }
  }
  return "";
}
