// ===== Names =====
export type FileName = "wal" | "snapshot" | "snapshot.tmp";

// ===== Workload =====
// key:   1-64 chars, printable ASCII (0x20-0x7E)
// value: 1-64 chars, printable ASCII (0x20-0x7E)
export type Op =
  | { type: "put"; key: string; value: string }
  | { type: "checkpoint" };

// ===== Crash description =====
export type CrashKeep = "all" | "none" | "torn";

export interface CrashDecision {
  keep: CrashKeep;
  tornBytes?: number; // used only when keep === "torn" and the pending op is a write
}

// ===== Trace: the complete, explicit description of one run =====
export interface Trace {
  traceVersion: 1;
  seed: number | null; // seed that generated it; null if hand-written
  ops: Op[];
  crashBeforeDiskOp: number; // integer >= 0 (section 8.2)
  crashDecisions: CrashDecision[]; // index i applies to the i-th pending op at crash time
}

// ===== Bugs (true = bug is ACTIVE; all false = correct database) =====
export interface BugFlags {
  ackBeforeFsync: boolean;
  noCrcCheck: boolean;
  truncateBeforeSnapshotDurable: boolean;
  noDirFsyncAfterRename: boolean;
  snapshotInPlace: boolean;
}

// ===== Failures =====
export type FailureSignature =
  | "ACKED_KEY_LOST"
  | "STALE_VALUE"
  | "CORRUPT_VALUE"
  | "PHANTOM_KEY"
  | "RECOVERY_CRASHED";

export type Result =
  | { passed: true }
  | {
      passed: false;
      signature: FailureSignature;
      key: string | null; // offending key; null for RECOVERY_CRASHED
      message: string; // human-readable; NOT used for logic
    };

// ===== Events (the log the UI will replay) =====
export interface CrashOutcome {
  pendingIndex: number;
  kind: "write" | "truncate" | "rename";
  target: string; // file name, or "from->to" for rename
  applied: "all" | "none" | "torn";
  bytesKept?: number; // writes only
  bytesTotal?: number; // writes only
}

interface EventBase {
  i: number; // 0-based index over ALL events in this run, no gaps
  opIndex: number | null; // index into trace.ops that caused it; null for crash/recover
}

export type Event =
  | (EventBase & { type: "write"; diskSeq: number; file: FileName; bytesHex: string })
  | (EventBase & { type: "fsync"; diskSeq: number; file: FileName })
  | (EventBase & { type: "rename"; diskSeq: number; from: FileName; to: FileName })
  | (EventBase & { type: "fsyncDir"; diskSeq: number })
  | (EventBase & { type: "truncate"; diskSeq: number; file: FileName })
  | (EventBase & { type: "ack"; key: string; value: string })
  | (EventBase & { type: "crash"; outcomes: CrashOutcome[] })
  | (EventBase & { type: "recover"; ok: boolean; error?: string; state?: Record<string, string> });

// ===== execute() output =====
export interface ExecuteOutput {
  events: Event[];
  result: Result;
  crashedMidWorkload: boolean; // true if the crash fired before the last op finished
}

// ===== Saved file for the UI / demo (section 11) =====
export interface TraceFile {
  fileVersion: 1;
  bugs: BugFlags;
  seed: number | null;
  original: Trace;
  minimal: Trace | null; // null if shrinking was not run
  events: Event[]; // events of `minimal` if present, else of `original`
  result: Result; // result of that same run
  stats: {
    seedsTried: number;
    shrinkExecutions: number;
    originalOps: number;
    minimalOps: number | null;
  };
}
```[cite: 4]

---

### 2. `src/disk.ts`

```ts
import type { CrashDecision, CrashOutcome, Event, FileName } from "./types.js";

type PendingOp =
  | { kind: "write"; file: FileName; bytes: Uint8Array }
  | { kind: "truncate"; file: FileName }
  | { kind: "rename"; from: FileName; to: FileName };

export class CrashBeforeDiskOpError extends Error {
  public readonly diskSeq: number;

  public constructor(diskSeq: number) {
    super(`CRASH_BEFORE_DISK_OP_${diskSeq}`);
    this.name = "CrashBeforeDiskOpError";
    this.diskSeq = diskSeq;
  }
}

export class FakeDisk {
  private readonly durable = new Map<FileName, Uint8Array>();
  private pending: PendingOp[] = [];
  private diskSeq = 0;
  private eventSeq = 0;
  private currentOpIndex: number | null = null;
  private readonly crashBeforeDiskOp: number;
  private crashed = false;
  private readonly events: Event[] = [];

  public constructor(crashBeforeDiskOp: number) {
    this.crashBeforeDiskOp = crashBeforeDiskOp;
  }

  public setOpIndex(opIndex: number | null): void {
    this.currentOpIndex = opIndex;
  }

  public getDiskSeq(): number {
    return this.diskSeq;
  }

  public hasCrashed(): boolean {
    return this.crashed;
  }

  public getEvents(): Event[] {
    return this.events;
  }

  public recordAck(key: string, value: string): void {
    if (this.crashed) {
      return;
    }
    this.events.push({
      i: this.eventSeq++,
      opIndex: this.currentOpIndex,
      type: "ack",
      key,
      value,
    });
  }

  public getDurableFile(file: FileName): Uint8Array | undefined {
    const existing = this.durable.get(file);
    return existing ? new Uint8Array(existing) : undefined;
  }

  public write(file: FileName, bytes: Uint8Array): void {
    this.checkCrashGate();
    const seq = this.diskSeq++;
    const copy = new Uint8Array(bytes);
    this.pending.push({ kind: "write", file, bytes: copy });
    this.events.push({
      i: this.eventSeq++,
      opIndex: this.currentOpIndex,
      type: "write",
      diskSeq: seq,
      file,
      bytesHex: bytesToHex(copy),
    });
  }

  public truncate(file: FileName): void {
    this.checkCrashGate();
    const seq = this.diskSeq++;
    this.pending.push({ kind: "truncate", file });
    this.events.push({
      i: this.eventSeq++,
      opIndex: this.currentOpIndex,
      type: "truncate",
      diskSeq: seq,
      file,
    });
  }

  public rename(from: FileName, to: FileName): void {
    this.checkCrashGate();
    const seq = this.diskSeq++;
    this.pending.push({ kind: "rename", from, to });
    this.events.push({
      i: this.eventSeq++,
      opIndex: this.currentOpIndex,
      type: "rename",
      diskSeq: seq,
      from,
      to,
    });
  }

  public fsync(file: FileName): void {
    this.checkCrashGate();
    const seq = this.diskSeq++;
    const remaining: PendingOp[] = [];
    for (const op of this.pending) {
      if (op.kind === "write" && op.file === file) {
        this.applyWrite(op.file, op.bytes);
      } else if (op.kind === "truncate" && op.file === file) {
        this.applyTruncate(op.file);
      } else {
        remaining.push(op);
      }
    }
    this.pending = remaining;
    this.events.push({
      i: this.eventSeq++,
      opIndex: this.currentOpIndex,
      type: "fsync",
      diskSeq: seq,
      file,
    });
  }

  public fsyncDir(): void {
    this.checkCrashGate();
    const seq = this.diskSeq++;
    const remaining: PendingOp[] = [];
    for (const op of this.pending) {
      if (op.kind === "rename") {
        this.applyRename(op.from, op.to);
      } else {
        remaining.push(op);
      }
    }
    this.pending = remaining;
    this.events.push({
      i: this.eventSeq++,
      opIndex: this.currentOpIndex,
      type: "fsyncDir",
      diskSeq: seq,
    });
  }

  public crash(decisions: CrashDecision[]): void {
    this.crashed = true;
    const outcomes: CrashOutcome[] = [];

    for (let i = 0; i < this.pending.length; i++) {
      const op = this.pending[i];
      const decision: CrashDecision = decisions[i] ?? { keep: "none" };

      if (op.kind === "write") {
        const total = op.bytes.length;
        if (decision.keep === "all") {
          this.applyWrite(op.file, op.bytes);
          outcomes.push({
            pendingIndex: i,
            kind: "write",
            target: op.file,
            applied: "all",
            bytesKept: total,
            bytesTotal: total,
          });
        } else if (decision.keep === "torn" && total >= 2) {
          const rawK = decision.tornBytes ?? 1;
          const k = Math.min(Math.max(rawK, 1), total - 1);
          const tornBuf = new Uint8Array(total);
          tornBuf.set(op.bytes.subarray(0, k), 0);
          this.applyWrite(op.file, tornBuf);
          outcomes.push({
            pendingIndex: i,
            kind: "write",
            target: op.file,
            applied: "torn",
            bytesKept: k,
            bytesTotal: total,
          });
        } else {
          outcomes.push({
            pendingIndex: i,
            kind: "write",
            target: op.file,
            applied: "none",
            bytesKept: 0,
            bytesTotal: total,
          });
        }
      } else if (op.kind === "truncate") {
        if (decision.keep === "all") {
          this.applyTruncate(op.file);
          outcomes.push({
            pendingIndex: i,
            kind: "truncate",
            target: op.file,