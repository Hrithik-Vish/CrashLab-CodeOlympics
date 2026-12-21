import type { CrashDecision, CrashOutcome, Event, FileName } from "./types.js";

type PendingOp =
  | { kind: "write"; file: FileName; bytes: Uint8Array }
  | { kind: "truncate"; file: FileName }
  | { kind: "rename"; from: FileName; to: FileName };

function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

export class CrashStopError extends Error {
  constructor() {
    super("CRASH_POINT_REACHED");
  }
}

export class FakeDisk {
  private durable = new Map<FileName, Uint8Array[]>();
  private pending: PendingOp[] = [];
  private events: Event[] = [];
  private nextDiskSeq = 0;
  private crashBeforeDiskOp: number | null;
  private currentOpIndex: number | null = null;
  public crashedMidWorkload = false;

  constructor(crashBeforeDiskOp: number | null = null) {
    this.crashBeforeDiskOp = crashBeforeDiskOp;
  }

  public setOpIndex(opIndex: number | null): void {
    this.currentOpIndex = opIndex;
  }

  public getDiskSeq(): number {
    return this.nextDiskSeq;
  }

  public setCrashBeforeDiskOp(crashBeforeDiskOp: number | null): void {
    this.crashBeforeDiskOp = crashBeforeDiskOp;
  }

  public getEvents(): Event[] {
    return this.events;
  }

  public readDurable(file: FileName): Uint8Array | undefined {
    const chunks = this.durable.get(file);
    if (chunks === undefined) {
      return undefined;
    }
    const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
    const data = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      data.set(chunk, offset);
      offset += chunk.length;
    }
    return data;
  }

  public emitAck(key: string, value: string): void {
    this.events.push({
      i: this.events.length,
      opIndex: this.currentOpIndex,
      type: "ack",
      key,
      value,
    });
  }

  public emitRecover(
    ok: boolean,
    error?: string,
    state?: Record<string, string>,
  ): void {
    const event: Event = {
      i: this.events.length,
      opIndex: null,
      type: "recover",
      ok,
    };
    if (error !== undefined) {
      event.error = error;
    }
    if (state !== undefined) {
      event.state = state;
    }
    this.events.push(event);
  }

  public write(file: FileName, bytes: Uint8Array): void {
    this.checkCrashPoint();
    const copy = new Uint8Array(bytes);
    const diskSeq = this.nextDiskSeq++;
    this.pending.push({ kind: "write", file, bytes: copy });
    this.events.push({
      i: this.events.length,
      opIndex: this.currentOpIndex,
      type: "write",
      diskSeq,
      file,
      bytesHex: bytesToHex(copy),
    });
  }

  public truncate(file: FileName): void {
    this.checkCrashPoint();
    const diskSeq = this.nextDiskSeq++;
    this.pending.push({ kind: "truncate", file });
    this.events.push({
      i: this.events.length,
      opIndex: this.currentOpIndex,
      type: "truncate",
      diskSeq,
      file,
    });
  }

  public rename(from: FileName, to: FileName): void {
    this.checkCrashPoint();
    const diskSeq = this.nextDiskSeq++;
    this.pending.push({ kind: "rename", from, to });
    this.events.push({
      i: this.events.length,
      opIndex: this.currentOpIndex,
      type: "rename",
      diskSeq,
      from,
      to,
    });
  }

  public fsync(file: FileName): void {
    this.checkCrashPoint();
    const diskSeq = this.nextDiskSeq++;
    const remaining: PendingOp[] = [];
    for (const op of this.pending) {
      if ((op.kind === "write" || op.kind === "truncate") && op.file === file) {
        this.applyOp(op);
      } else {
        remaining.push(op);
      }
    }
    this.pending = remaining;
    this.events.push({
      i: this.events.length,
      opIndex: this.currentOpIndex,
      type: "fsync",
      diskSeq,
      file,
    });
  }

  public fsyncDir(): void {
    this.checkCrashPoint();
    const diskSeq = this.nextDiskSeq++;
    const remaining: PendingOp[] = [];
    for (const op of this.pending) {
      if (op.kind === "rename") {
        this.applyOp(op);
      } else {
        remaining.push(op);
      }
    }
    this.pending = remaining;
    this.events.push({
      i: this.events.length,
      opIndex: this.currentOpIndex,
      type: "fsyncDir",
      diskSeq,
    });
  }

  public crash(decisions: readonly CrashDecision[]): CrashOutcome[] {
    const outcomes: CrashOutcome[] = [];

    for (let idx = 0; idx < this.pending.length; idx++) {
      const op = this.pending[idx];
      if (op === undefined) {
        continue;
      }
      const decision = decisions[idx] ?? { keep: "none" };

      if (op.kind === "write") {
        const total = op.bytes.length;
        if (decision.keep === "all") {
          this.applyWrite(op.file, op.bytes);
          outcomes.push({
            pendingIndex: idx,
            kind: "write",
            target: op.file,
            applied: "all",
            bytesKept: total,
            bytesTotal: total,
          });
        } else if (decision.keep === "torn") {
          if (total < 2) {
            outcomes.push({
              pendingIndex: idx,
              kind: "write",
              target: op.file,
              applied: "none",
              bytesKept: 0,
              bytesTotal: total,
            });
          } else {
            const rawK = decision.tornBytes ?? 1;
            const k = Math.min(Math.max(rawK, 1), total - 1);
            const tornBytes = new Uint8Array(total);
            tornBytes.set(op.bytes.subarray(0, k), 0);
            this.applyWrite(op.file, tornBytes);
            outcomes.push({
              pendingIndex: idx,
              kind: "write",
              target: op.file,
              applied: "torn",
              bytesKept: k,
              bytesTotal: total,
            });
          }
        } else {
          outcomes.push({
            pendingIndex: idx,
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
            pendingIndex: idx,
            kind: "truncate",
            target: op.file,
            applied: "all",
          });
        } else {
          outcomes.push({
            pendingIndex: idx,
            kind: "truncate",
            target: op.file,
            applied: "none",
          });
        }
      } else {
        const target = `${op.from}->${op.to}`;
        if (decision.keep === "all") {
          this.applyRename(op.from, op.to);
          outcomes.push({
            pendingIndex: idx,
            kind: "rename",
            target,
            applied: "all",
          });
        } else {
          outcomes.push({
            pendingIndex: idx,
            kind: "rename",
            target,
            applied: "none",
          });
        }
      }
    }

    this.pending = [];
    this.events.push({
      i: this.events.length,
      opIndex: null,
      type: "crash",
      outcomes,
    });
    return outcomes;
  }

  private checkCrashPoint(): void {
    if (
      this.crashBeforeDiskOp !== null &&
      this.nextDiskSeq === this.crashBeforeDiskOp
    ) {
      this.crashedMidWorkload = true;
      throw new CrashStopError();
    }
  }

  private applyOp(op: PendingOp): void {
    if (op.kind === "write") {
      this.applyWrite(op.file, op.bytes);
    } else if (op.kind === "truncate") {
      this.applyTruncate(op.file);
    } else {
      this.applyRename(op.from, op.to);
    }
  }

  private applyWrite(file: FileName, bytes: Uint8Array): void {
    const chunks = this.durable.get(file);
    if (chunks === undefined) {
      this.durable.set(file, [new Uint8Array(bytes)]);
    } else {
      chunks.push(new Uint8Array(bytes));
    }
  }

  private applyTruncate(file: FileName): void {
    this.durable.set(file, []);
  }

  private applyRename(from: FileName, to: FileName): void {
    const existing = this.durable.get(from);
    if (existing !== undefined) {
      this.durable.set(to, existing);
      this.durable.delete(from);
    }
  }
}
