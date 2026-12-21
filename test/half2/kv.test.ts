import { describe, expect, it } from "vitest";
import { CrashStopError, FakeDisk } from "../../src/disk.js";
import { KvStore } from "../../src/kv.js";
import type { BugFlags } from "../../src/types.js";

const ALL_OFF: BugFlags = {
  ackBeforeFsync: false,
  noCrcCheck: false,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
  noWalTailRepair: false,
};
const ACK_BEFORE_FSYNC: BugFlags = { ...ALL_OFF, ackBeforeFsync: true };

describe("KV store persistence", () => {
  it("clears cached state when a put is lost before fsync", () => {
    const disk = new FakeDisk(1);
    const store = new KvStore(disk, ACK_BEFORE_FSYNC);

    expect(() => store.put("k", "v")).toThrow(CrashStopError);
    disk.crash([]);

    expect(store.recover()).toEqual(new Map());
  });

  it("includes the acknowledged in-memory value in a checkpoint", () => {
    const disk = new FakeDisk();
    const store = new KvStore(disk, ACK_BEFORE_FSYNC);

    store.put("k", "v");
    store.checkpoint();
    disk.crash([]);

    expect(new KvStore(disk, ACK_BEFORE_FSYNC).recover()).toEqual(
      new Map([["k", "v"]]),
    );
  });
});
