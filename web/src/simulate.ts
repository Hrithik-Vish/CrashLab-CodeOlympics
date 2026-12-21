import type { Event, FileName } from "../../src/types.js";

// Rebuilds disk state after the first `upTo` events purely from the event log.
// No server call is needed.

export const FILES: readonly FileName[] = [
  "wal",
  "snapshot",
  "snapshot.tmp",
  "wal.tmp",
];

export interface Segment {
  id: string;
  bytes: string[];
  opIndex: number | null;
  // For a torn write: number of leading real bytes; trailing bytes are zeroed.
  tornAfter: number | null;
}

export interface PendingChange {
  id: string;
  kind: "write" | "truncate" | "rename";
  file: FileName;
  to?: FileName;
  segment?: Segment;
}

export interface DiskState {
  durable: Record<FileName, Segment[]>;
  exists: Record<FileName, boolean>;
  lost: Record<FileName, Segment[]>;
  pending: PendingChange[];
  acked: Record<string, string>;
  recovered: Record<string, string> | { error: string } | null;
  recoveryCount: number;
  crashCount: number;
}

function emptyLanes(): Record<FileName, Segment[]> {
  return {
    wal: [],
    snapshot: [],
    "snapshot.tmp": [],
    "wal.tmp": [],
  };
}

export function hexBytes(hex: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    out.push(hex.slice(i, i + 2));
  }
  return out;
}

export function simulate(events: readonly Event[], upTo: number): DiskState {
  const durable = emptyLanes();
  const exists: Record<FileName, boolean> = {
    wal: false,
    snapshot: false,
    "snapshot.tmp": false,
    "wal.tmp": false,
  };
  const lost = emptyLanes();
  let pending: PendingChange[] = [];
  const acked: Record<string, string> = {};
  let recovered: DiskState["recovered"] = null;
  let recoveryCount = 0;
  let crashCount = 0;

  const land = (change: PendingChange, segment?: Segment): void => {
    if (change.kind === "write") {
      const landed = segment ?? change.segment;
      if (landed !== undefined) {
        durable[change.file].push(landed);
        exists[change.file] = true;
      }
    } else if (change.kind === "truncate") {
      durable[change.file] = [];
      exists[change.file] = true;
    } else if (change.to !== undefined && exists[change.file]) {
      durable[change.to] = durable[change.file];
      exists[change.to] = true;
      durable[change.file] = [];
      exists[change.file] = false;
    }
  };

  for (let n = 0; n < upTo && n < events.length; n += 1) {
    const e = events[n];
    if (e === undefined) {
      break;
    }
    switch (e.type) {
      case "write":
        pending.push({
          id: `w-${e.i}`,
          kind: "write",
          file: e.file,
          segment: {
            id: `seg-${e.i}`,
            bytes: hexBytes(e.bytesHex),
            opIndex: e.opIndex,
            tornAfter: null,
          },
        });
        break;
      case "truncate":
        pending.push({ id: `t-${e.i}`, kind: "truncate", file: e.file });
        break;
      case "rename":
        pending.push({
          id: `r-${e.i}`,
          kind: "rename",
          file: e.from,
          to: e.to,
        });
        break;
      case "fsync": {
        const rest: PendingChange[] = [];
        for (const change of pending) {
          if (change.kind !== "rename" && change.file === e.file) {
            land(change);
          } else {
            rest.push(change);
          }
        }
        pending = rest;
        break;
      }
      case "fsyncDir": {
        const rest: PendingChange[] = [];
        for (const change of pending) {
          if (change.kind === "rename") {
            land(change);
          } else {
            rest.push(change);
          }
        }
        pending = rest;
        break;
      }
      case "ack":
        acked[e.key] = e.value;
        break;
      case "crash":
        crashCount += 1;
        pending.forEach((change, index) => {
          const outcome = e.outcomes.find((o) => o.pendingIndex === index);
          const how = outcome?.applied ?? "none";
          if (how === "all") {
            land(change);
          } else if (how === "torn" && change.segment !== undefined) {
            const kept = outcome?.bytesKept ?? 0;
            land(change, {
              ...change.segment,
              id: `${change.segment.id}-torn-${e.i}`,
              bytes: change.segment.bytes.map((b, i) => (i < kept ? b : "00")),
              tornAfter: kept,
            });
          } else if (change.segment !== undefined) {
            lost[change.file].push({
              ...change.segment,
              id: `${change.segment.id}-lost-${e.i}`,
            });
          }
        });
        pending = [];
        break;
      case "recover":
        recoveryCount += 1;
        recovered = e.ok
          ? (e.state ?? {})
          : { error: e.error ?? "recovery failed" };
        break;
    }
  }

  return {
    durable,
    exists,
    lost,
    pending,
    acked,
    recovered,
    recoveryCount,
    crashCount,
  };
}
