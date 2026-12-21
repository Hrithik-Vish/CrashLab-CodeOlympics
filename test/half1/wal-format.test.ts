import { describe, expect, it } from "vitest";
import {
  decodeSnapshot,
  decodeWalRecords,
  encodeSnapshot,
  encodeWalRecord,
} from "../../src/wal-format.js";

describe("wal-format", () => {
  it("WAL round-trips multiple records", () => {
    const r1 = encodeWalRecord("k0", "v1");
    const r2 = encodeWalRecord("k1", "hello");
    const combined = new Uint8Array(r1.length + r2.length);
    combined.set(r1, 0);
    combined.set(r2, r1.length);

    expect(decodeWalRecords(combined)).toEqual([
      { key: "k0", value: "v1" },
      { key: "k1", value: "hello" },
    ]);
  });

  it("WAL stops replay on torn or CRC-damaged record", () => {
    const r1 = encodeWalRecord("k0", "v1");
    const r2 = encodeWalRecord("k1", "v2");
    const damaged = new Uint8Array(r1.length + r2.length);
    damaged.set(r1, 0);
    damaged.set(r2, r1.length);
    const damagedLastIndex = damaged.length - 1;
    damaged[damagedLastIndex] = (damaged[damagedLastIndex] ?? 0) ^ 0xff; // corrupt last byte of r2

    expect(decodeWalRecords(damaged)).toEqual([{ key: "k0", value: "v1" }]);
    expect(decodeWalRecords(damaged, { skipCrcCheck: true })).toHaveLength(2);

    const truncated = r1.subarray(0, r1.length - 1);
    expect(decodeWalRecords(truncated)).toEqual([]);
  });

  it("snapshot round-trips and rejects invalid bytes", () => {
    const map = new Map([
      ["b", "2"],
      ["a", "1"],
    ]);
    const encoded = encodeSnapshot(map);
    expect(decodeSnapshot(encoded)).toEqual(map);

    const corrupted = new Uint8Array(encoded);
    const corruptedLastIndex = corrupted.length - 1;
    corrupted[corruptedLastIndex] = (corrupted[corruptedLastIndex] ?? 0) ^ 1;
    expect(() => decodeSnapshot(corrupted)).toThrow("INVALID_SNAPSHOT");
    expect(() => decodeSnapshot(encoded.subarray(0, 5))).toThrow(
      "INVALID_SNAPSHOT",
    );
  });
});
