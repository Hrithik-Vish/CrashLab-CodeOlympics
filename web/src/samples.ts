import sample01 from "../../samples/traces/01-ack-before-fsync-v1.json";
import sample02 from "../../samples/traces/02-no-crc-check-v1.json";
import sample03 from "../../samples/traces/03-truncate-before-snapshot-v1.json";
import sample04 from "../../samples/traces/04-no-dir-fsync-after-rename-v1.json";
import sample05 from "../../samples/traces/05-snapshot-in-place-v1.json";
import sample06 from "../../samples/traces/06-no-wal-tail-repair-v2.json";
import sample07 from "../../samples/traces/07-recovery-interruption-fixed-v2.json";
import sample08 from "../../samples/traces/08-unshrunk-ack-before-fsync-v1.json";
import sample09 from "../../samples/traces/09-phantom-key-no-crc-v1.json";
import type { TraceFile } from "../../src/types.js";
import { normalizeTraceFile } from "./trace-file.js";

export interface SampleTraceEntry {
  id: string;
  fileName: string;
  title: string;
  version: "v1" | "v2";
  outcome: "PASS" | string;
  passed: boolean;
  bugLabel: string;
  opsSummary: string;
  description: string;
  nextStep: string;
  suggestShrink?: boolean;
  traceFile: TraceFile;
}

export const SAMPLE_TRACES: readonly SampleTraceEntry[] = [
  {
    id: "08-unshrunk-ack-before-fsync",
    fileName: "08-unshrunk-ack-before-fsync-v1.json",
    title: "Live shrink demo (seed 2)",
    version: "v1",
    outcome: "STALE_VALUE",
    passed: false,
    bugLabel: "ackBeforeFsync",
    opsSummary: "174 ops (unshrunk)",
    description:
      "A full 174-operation generated workload where acknowledging before fsync drops a write and recovers a stale value for k3. Because it is unshrunk, it is ideal for testing CrashLab's reducer end to end.",
    nextStep:
      "Open in Replay to see the raw failure, then run Shrink to collapse it to a tiny minimal trace and Compare against the fixed store.",
    suggestShrink: true,
    traceFile: normalizeTraceFile(sample08 as unknown as TraceFile),
  },
  {
    id: "06-no-wal-tail-repair",
    fileName: "06-no-wal-tail-repair-v2.json",
    title: "Torn tail hides later write",
    version: "v2",
    outcome: "STALE_VALUE",
    passed: false,
    bugLabel: "noWalTailRepair",
    opsSummary: "169 → 3 ops (2 cycles)",
    description:
      "Multi-cycle trace from seed 5 (minimized). Cycle 1 leaves a torn WAL record unrepaired; cycle 2 appends a new acknowledged write after it, which recovery stops before reading.",
    nextStep:
      "Open in Replay to trace both recovery cycles, then run Compare to watch the fixed store repair the tail via wal.tmp and pass.",
    traceFile: normalizeTraceFile(sample06 as unknown as TraceFile),
  },
  {
    id: "07-recovery-interruption-fixed",
    fileName: "07-recovery-interruption-fixed-v2.json",
    title: "Fixed store survives repair crashes",
    version: "v2",
    outcome: "PASS",
    passed: true,
    bugLabel: "None (all bugs off)",
    opsSummary: "3 ops (2 cycles)",
    description:
      "Exercises the fixed store on a torn WAL tail followed by two crashes during recovery's copy-on-write wal.tmp repair (one tearing wal.tmp, one dropping the rename before fsyncDir).",
    nextStep:
      "Open in Replay to step through each wal.tmp retry and confirm the final recovered state preserves all acknowledged data.",
    traceFile: normalizeTraceFile(sample07 as unknown as TraceFile),
  },
  {
    id: "01-ack-before-fsync",
    fileName: "01-ack-before-fsync-v1.json",
    title: "Ack before fsync",
    version: "v1",
    outcome: "ACKED_KEY_LOST",
    passed: false,
    bugLabel: "ackBeforeFsync",
    opsSummary: "2 ops",
    description:
      "The minimal classic durability bug: put k0=v1 is acknowledged before fsync('wal'), then power is lost right before the fsync, dropping the pending write.",
    nextStep:
      "Step through the 4 events in Replay, then click Compare to see the fixed store wait for fsync before acknowledging.",
    traceFile: normalizeTraceFile(sample01 as unknown as TraceFile),
  },
  {
    id: "02-no-crc-check",
    fileName: "02-no-crc-check-v1.json",
    title: "Torn WAL corrupt value",
    version: "v1",
    outcome: "CORRUPT_VALUE",
    passed: false,
    bugLabel: "noCrcCheck",
    opsSummary: "1 op",
    description:
      "A single WAL write is torn at 12 bytes, zero-filling the end of the value. With CRC32 checks skipped, recovery accepts the corrupted payload instead of stopping replay.",
    nextStep:
      "Inspect the crash event's byte view in Replay, then run Compare to watch CRC32 reject the torn record.",
    traceFile: normalizeTraceFile(sample02 as unknown as TraceFile),
  },
  {
    id: "09-phantom-key-no-crc",
    fileName: "09-phantom-key-no-crc-v1.json",
    title: "Torn WAL phantom key",
    version: "v1",
    outcome: "PHANTOM_KEY",
    passed: false,
    bugLabel: "noCrcCheck",
    opsSummary: "1 op",
    description:
      "A single WAL write is torn at 11 bytes right inside the key bytes. Without CRC32 validation, recovery invents a phantom key that no workload operation ever wrote.",
    nextStep:
      "Open in Replay to inspect the torn key bytes, then Compare against the fixed store.",
    traceFile: normalizeTraceFile(sample09 as unknown as TraceFile),
  },
  {
    id: "03-truncate-before-snapshot",
    fileName: "03-truncate-before-snapshot-v1.json",
    title: "Truncate WAL too early",
    version: "v1",
    outcome: "ACKED_KEY_LOST",
    passed: false,
    bugLabel: "truncateBeforeSnapshotDurable",
    opsSummary: "2 ops",
    description:
      "Checkpoint truncates and syncs the WAL before writing snapshot.tmp. A crash after the truncation wipes the only durable copy of k0=v1.",
    nextStep:
      "Step through the checkpoint events in Replay and Compare to see the safe snapshot-first order.",
    traceFile: normalizeTraceFile(sample03 as unknown as TraceFile),
  },
  {
    id: "04-no-dir-fsync-after-rename",
    fileName: "04-no-dir-fsync-after-rename-v1.json",
    title: "Missing directory fsync",
    version: "v1",
    outcome: "ACKED_KEY_LOST",
    passed: false,
    bugLabel: "noDirFsyncAfterRename",
    opsSummary: "2 ops",
    description:
      "Checkpoint renames snapshot.tmp to snapshot without calling fsyncDir(). The rename remains pending and is dropped on crash after the WAL has already been emptied.",
    nextStep:
      "Open in Replay to see the dropped rename outcome, then Compare to see fsyncDir() persist the rename.",
    traceFile: normalizeTraceFile(sample04 as unknown as TraceFile),
  },
  {
    id: "05-snapshot-in-place",
    fileName: "05-snapshot-in-place-v1.json",
    title: "In-place snapshot torn",
    version: "v1",
    outcome: "RECOVERY_CRASHED",
    passed: false,
    bugLabel: "snapshotInPlace",
    opsSummary: "4 ops",
    description:
      "Checkpoint overwrites the live snapshot file directly without a temp file or atomic rename. A torn write leaves an unreadable snapshot and crashes recovery with INVALID_SNAPSHOT.",
    nextStep:
      "Open in Replay to inspect the recovery failure, then Compare against atomic snapshot.tmp replacement.",
    traceFile: normalizeTraceFile(sample05 as unknown as TraceFile),
  },
];
