import { describe, expect, it } from "vitest";
import { FakeDisk } from "../../src/disk.js";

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
});
