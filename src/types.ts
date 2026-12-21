// ===== Names =====
export type FileName = "wal" | "snapshot" | "snapshot.tmp" | "wal.tmp";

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
export interface TraceV1 {
  traceVersion: 1;
  seed: number | null; // seed that generated it; null if hand-written
  ops: Op[];
  crashBeforeDiskOp: number; // integer >= 0 (section 8.2)
  crashDecisions: CrashDecision[]; // index i applies to the i-th pending op at crash time
}

export interface RecoveryCrash {
  crashBeforeDiskOp: number;
  crashDecisions: CrashDecision[];
}

export interface TraceCycle {
  ops: Op[];
  crashBeforeDiskOp: number;
  crashDecisions: CrashDecision[];
  recoveryCrashes: RecoveryCrash[];
}

export interface TraceV2 {
  traceVersion: 2;
  seed: number | null;
  cycles: TraceCycle[];
}

export type Trace = TraceV1 | TraceV2;

// ===== Bugs (true = bug is ACTIVE; all false = correct database) =====
export interface BugFlags {
  ackBeforeFsync: boolean;
  noCrcCheck: boolean;
  truncateBeforeSnapshotDurable: boolean;
  noDirFsyncAfterRename: boolean;
  snapshotInPlace: boolean;
  noWalTailRepair: boolean;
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
  opIndex: number | null; // index in flattened workload ops; null for crash/recover
}

export type Event =
  | (EventBase & {
      type: "write";
      diskSeq: number;
      file: FileName;
      bytesHex: string;
    })
  | (EventBase & { type: "fsync"; diskSeq: number; file: FileName })
  | (EventBase & {
      type: "rename";
      diskSeq: number;
      from: FileName;
      to: FileName;
    })
  | (EventBase & { type: "fsyncDir"; diskSeq: number })
  | (EventBase & { type: "truncate"; diskSeq: number; file: FileName })
  | (EventBase & { type: "ack"; key: string; value: string })
  | (EventBase & { type: "crash"; outcomes: CrashOutcome[] })
  | (EventBase & {
      type: "recover";
      ok: boolean;
      error?: string;
      state?: Record<string, string>;
    });

// ===== execute() output =====
export interface ExecuteOutput {
  events: Event[];
  result: Result;
  crashedMidWorkload: boolean; // true if a workload op, not recovery, was interrupted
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
    originalOps: number; // total workload ops across cycles
    minimalOps: number | null;
  };
}
