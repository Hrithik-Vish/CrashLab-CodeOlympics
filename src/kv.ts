import type { FakeDisk } from "./disk.js";
import type { BugFlags } from "./types.js";
import {
  decodeSnapshot,
  decodeWalRecordsWithValidLength,
  encodeSnapshot,
  encodeWalRecord,
} from "./wal-format.js";

export class KvStore {
  private readonly disk: FakeDisk;
  private readonly bugs: BugFlags;
  private readonly state = new Map<string, string>();

  constructor(disk: FakeDisk, bugs: BugFlags) {
    this.disk = disk;
    this.bugs = bugs;
  }

  public put(key: string, value: string): void {
    const record = encodeWalRecord(key, value);

    if (this.bugs.ackBeforeFsync) {
      // Bug 1: write, update map, ack, then fsync
      this.disk.write("wal", record);
      this.state.set(key, value);
      this.disk.emitAck(key, value);
      this.disk.fsync("wal");
    } else {
      // Correct version (Contract 9.5): write, fsync, update map, ack
      this.disk.write("wal", record);
      this.disk.fsync("wal");
      this.state.set(key, value);
      this.disk.emitAck(key, value);
    }
  }

  public checkpoint(): void {
    const snapshotBytes = encodeSnapshot(this.state);

    const writeSnapshot = (): void => {
      if (this.bugs.snapshotInPlace) {
        // Bug 5 (Contract 9.6): overwrite snapshot in place (no tmp, no rename)
        this.disk.truncate("snapshot");
        this.disk.write("snapshot", snapshotBytes);
        this.disk.fsync("snapshot");
      } else {
        this.disk.truncate("snapshot.tmp");
        this.disk.write("snapshot.tmp", snapshotBytes);
        this.disk.fsync("snapshot.tmp");
        this.disk.rename("snapshot.tmp", "snapshot");
        if (!this.bugs.noDirFsyncAfterRename) {
          // Bug 4 skips fsyncDir
          this.disk.fsyncDir();
        }
      }
    };

    const truncateWal = (): void => {
      this.disk.truncate("wal");
      this.disk.fsync("wal");
    };

    if (this.bugs.truncateBeforeSnapshotDurable) {
      // Bug 3 (Contract 9.6): steps 6 and 7 run first, then snapshot steps
      truncateWal();
      writeSnapshot();
    } else {
      // Correct version (Contract 9.6): snapshot steps 1..5, then steps 6..7
      writeSnapshot();
      truncateWal();
    }
  }

  public recover(): Map<string, string> {
    this.state.clear();

    // 1. Snapshot (Contract 9.7): missing means no snapshot; invalid throws INVALID_SNAPSHOT
    const snapshotBytes = this.disk.readDurable("snapshot");
    if (snapshotBytes !== undefined) {
      const loaded = decodeSnapshot(snapshotBytes);
      for (const [k, v] of loaded.entries()) {
        this.state.set(k, v);
      }
    }

    // 2. WAL replay (Contract 9.7): ignore snapshot.tmp
    const walBytes = this.disk.readDurable("wal");
    if (walBytes !== undefined && walBytes.length > 0) {
      const replay = decodeWalRecordsWithValidLength(walBytes, {
        skipCrcCheck: this.bugs.noCrcCheck,
      });
      for (const record of replay.records) {
        this.state.set(record.key, record.value);
      }
      if (replay.hasInvalidTail && !this.bugs.noWalTailRepair) {
        const validPrefix = walBytes.subarray(0, replay.validLength);
        this.disk.truncate("wal.tmp");
        this.disk.write("wal.tmp", validPrefix);
        this.disk.fsync("wal.tmp");
        this.disk.rename("wal.tmp", "wal");
        this.disk.fsyncDir();
      }
    }

    return new Map(this.state);
  }
}
