import { describe, expect, it } from "vitest";
import { CrashStopError, FakeDisk } from "../../src/disk.js";

describe("FakeDisk", () => {
  it("fsync makes only that file's pending writes/truncates durable", () => {
    const disk = new FakeDisk();
    disk.write("wal", new Uint8Array([1, 2, 3]));
    disk.write("snapshot.tmp", new Uint8Array([4, 5]));
    disk.rename("snapshot.tmp", "snapshot");

    disk.fsync("wal");
    expect(disk.readDurable("wal")).toEqual(new Uint8Array([1, 2, 3]));
    expect(disk.readDurable("snapshot.tmp")).toBeUndefined();
    expect(disk.readDurable("snapshot")).toBeUndefined();

    disk.crash([]);
    expect(disk.readDurable("wal")).toEqual(new Uint8Array([1, 2, 3]));
    expect(disk.readDurable("snapshot")).toBeUndefined();
  });

  it("fsyncDir makes only pending renames durable", () => {
    const disk = new FakeDisk();
    disk.write("snapshot.tmp", new Uint8Array([9, 8]));
    disk.fsync("snapshot.tmp");
    disk.write("wal", new Uint8Array([1]));
    disk.rename("snapshot.tmp", "snapshot");

    disk.fsyncDir();
    expect(disk.readDurable("snapshot")).toEqual(new Uint8Array([9, 8]));
    expect(disk.readDurable("snapshot.tmp")).toBeUndefined();
    expect(disk.readDurable("wal")).toBeUndefined();

    disk.fsync("wal");
    expect(disk.readDurable("wal")).toEqual(new Uint8Array([1]));
  });

  it("records directory fsync as a sequenced event", () => {
    const disk = new FakeDisk();

    disk.fsyncDir();

    expect(disk.getDiskSeq()).toBe(1);
    expect(disk.getEvents()).toEqual([
      { i: 0, opIndex: null, type: "fsyncDir", diskSeq: 0 },
    ]);
  });

  it("appends synced writes in order and truncates prior chunks", () => {
    const disk = new FakeDisk();
    disk.write("wal", new Uint8Array([1]));
    disk.fsync("wal");
    disk.write("wal", new Uint8Array([2]));
    disk.write("wal", new Uint8Array([3]));
    disk.fsync("wal");

    expect(disk.readDurable("wal")).toEqual(new Uint8Array([1, 2, 3]));
    disk.truncate("wal");
    disk.write("wal", new Uint8Array([4]));
    disk.fsync("wal");
    expect(disk.readDurable("wal")).toEqual(new Uint8Array([4]));
  });

  it("crash handles none, all, and torn writes with clamping and zero-filled tail", () => {
    const disk = new FakeDisk();
    disk.write("wal", new Uint8Array([10, 20, 30, 40]));
    disk.write("wal", new Uint8Array([50, 60, 70, 80]));
    disk.write("wal", new Uint8Array([99])); // L < 2 -> forced to none

    const outcomes = disk.crash([
      { keep: "torn", tornBytes: 99 }, // clamped to L - 1 = 3
      { keep: "all" },
      { keep: "torn", tornBytes: 1 },
    ]);

    expect(outcomes).toEqual([
      {
        pendingIndex: 0,
        kind: "write",
        target: "wal",
        applied: "torn",
        bytesKept: 3,
        bytesTotal: 4,
      },
      {
        pendingIndex: 1,
        kind: "write",
        target: "wal",
        applied: "all",
        bytesKept: 4,
        bytesTotal: 4,
      },
      {
        pendingIndex: 2,
        kind: "write",
        target: "wal",
        applied: "none",
        bytesKept: 0,
        bytesTotal: 1,
      },
    ]);

    expect(disk.readDurable("wal")).toEqual(
      new Uint8Array([10, 20, 30, 0, 50, 60, 70, 80]),
    );
  });

  it("handles truncate, rename, default tornBytes, clamping at 0, and clears pending ops on crash", () => {
    const disk = new FakeDisk();
    disk.write("wal", new Uint8Array([1, 2, 3, 4]));
    disk.write("snapshot.tmp", new Uint8Array([5, 6]));
    disk.fsync("wal");
    disk.fsync("snapshot.tmp");

    disk.truncate("wal");
    disk.rename("snapshot.tmp", "snapshot");
    expect(disk.crash([{ keep: "none" }, { keep: "none" }])).toEqual([
      { pendingIndex: 0, kind: "truncate", target: "wal", applied: "none" },
      {
        pendingIndex: 1,
        kind: "rename",
        target: "snapshot.tmp->snapshot",
        applied: "none",
      },
    ]);
    expect(disk.readDurable("wal")).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(disk.readDurable("snapshot")).toBeUndefined();
    expect(disk.crash([])).toEqual([]);

    // Rename of missing source file is a no-op; truncate all clears durable bytes
    disk.rename("snapshot", "snapshot.tmp");
    disk.truncate("wal");
    expect(disk.crash([{ keep: "all" }, { keep: "all" }])).toEqual([
      {
        pendingIndex: 0,
        kind: "rename",
        target: "snapshot->snapshot.tmp",
        applied: "all",
      },
      { pendingIndex: 1, kind: "truncate", target: "wal", applied: "all" },
    ]);
    expect(disk.readDurable("wal")).toEqual(new Uint8Array([]));

    // Rename all moves durable file; torn write with total === 2 and tornBytes omitted/0 clamps to 1
    disk.rename("snapshot.tmp", "snapshot");
    disk.write("wal", new Uint8Array([7, 8]));
    disk.write("wal", new Uint8Array([9, 10]));
    disk.write("wal", new Uint8Array([11, 12])); // missing decision -> none
    const outcomes = disk.crash([
      { keep: "all" },
      { keep: "torn" },
      { keep: "torn", tornBytes: 0 },
    ]);
    expect(outcomes).toEqual([
      {
        pendingIndex: 0,
        kind: "rename",
        target: "snapshot.tmp->snapshot",
        applied: "all",
      },
      {
        pendingIndex: 1,
        kind: "write",
        target: "wal",
        applied: "torn",
        bytesKept: 1,
        bytesTotal: 2,
      },
      {
        pendingIndex: 2,
        kind: "write",
        target: "wal",
        applied: "torn",
        bytesKept: 1,
        bytesTotal: 2,
      },
      {
        pendingIndex: 3,
        kind: "write",
        target: "wal",
        applied: "none",
        bytesKept: 0,
        bytesTotal: 2,
      },
    ]);
    expect(disk.readDurable("snapshot.tmp")).toBeUndefined();
    expect(disk.readDurable("snapshot")).toEqual(new Uint8Array([5, 6]));
    expect(disk.readDurable("wal")).toEqual(new Uint8Array([7, 0, 9, 0]));
  });

  it("defensively copies written bytes and records sequence, opIndex, ack, and recover events", () => {
    const disk = new FakeDisk();
    expect(disk.getDiskSeq()).toBe(0);

    const payload = new Uint8Array([1, 2, 3]);
    disk.setOpIndex(4);
    disk.write("wal", payload);
    payload[0] = 99;
    disk.fsync("wal");
    disk.emitAck("k0", "v1");
    disk.setOpIndex(null);
    disk.emitRecover(false, "INVALID_SNAPSHOT");
    disk.emitRecover(true, undefined, { k0: "v1" });

    expect(disk.getDiskSeq()).toBe(2);
    expect(disk.readDurable("wal")).toEqual(new Uint8Array([1, 2, 3]));
    expect(disk.getEvents()).toEqual([
      {
        i: 0,
        opIndex: 4,
        type: "write",
        diskSeq: 0,
        file: "wal",
        bytesHex: "010203",
      },
      { i: 1, opIndex: 4, type: "fsync", diskSeq: 1, file: "wal" },
      { i: 2, opIndex: 4, type: "ack", key: "k0", value: "v1" },
      {
        i: 3,
        opIndex: null,
        type: "recover",
        ok: false,
        error: "INVALID_SNAPSHOT",
      },
      { i: 4, opIndex: null, type: "recover", ok: true, state: { k0: "v1" } },
    ]);
  });

  it("throws CrashStopError at the exact configured crashBeforeDiskOp", () => {
    const disk = new FakeDisk(1);
    disk.write("wal", new Uint8Array([1]));
    expect(disk.crashedMidWorkload).toBe(false);
    expect(() => disk.fsync("wal")).toThrow(CrashStopError);
    expect(disk.crashedMidWorkload).toBe(true);
    expect(disk.getDiskSeq()).toBe(1);
  });
});
