import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  decodeSnapshot,
  decodeWalRecords,
  decodeWalRecordsWithValidLength,
  encodeSnapshot,
  encodeWalRecord,
} from "../../src/wal-format.js";

function frameWalRecord(
  payload: Uint8Array,
  payloadLen = payload.length,
): Uint8Array {
  const buf = new Uint8Array(8 + payload.length);
  const view = new DataView(buf.buffer);
  view.setUint32(0, payloadLen, true);
  view.setUint32(4, crc32(payload) >>> 0, true);
  buf.set(payload, 8);
  return buf;
}

function frameSnapshot(
  count: number,
  body: Uint8Array,
  bodyLen = body.length,
): Uint8Array {
  const buf = new Uint8Array(12 + body.length);
  const view = new DataView(buf.buffer);
  view.setUint32(0, bodyLen, true);
  view.setUint32(4, crc32(body) >>> 0, true);
  view.setUint32(8, count, true);
  buf.set(body, 12);
  return buf;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function readSnapshotKeys(bytes: Uint8Array): string[] {
  const decoder = new TextDecoder();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(8, true);
  const keys: string[] = [];
  let offset = 12;
  for (let i = 0; i < count; i += 1) {
    const keyLen = view.getUint16(offset, true);
    offset += 2;
    keys.push(decoder.decode(bytes.subarray(offset, offset + keyLen)));
    offset += keyLen;
    const valueLen = view.getUint32(offset, true);
    offset += 4 + valueLen;
  }
  return keys;
}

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

    // Fewer than 8 trailing bytes after a valid record (offset > 0)
    const trailingShort = concatBytes(
      r1,
      new Uint8Array([1, 2, 3, 4, 5, 6, 7]),
    );
    expect(decodeWalRecords(trailingShort)).toEqual([
      { key: "k0", value: "v1" },
    ]);

    // Truncated payload after a valid record (offset > 0)
    const fakeHeader = new Uint8Array(8 + 5);
    new DataView(fakeHeader.buffer).setUint32(0, 10, true);
    expect(decodeWalRecords(concatBytes(r1, fakeHeader))).toEqual([
      { key: "k0", value: "v1" },
    ]);

    const incompleteWithValidPrefixCrc = frameWalRecord(
      new Uint8Array([1, 0, 65, 1, 0, 0, 0, 66]),
      9,
    );
    expect(
      decodeWalRecordsWithValidLength(incompleteWithValidPrefixCrc),
    ).toEqual({
      records: [],
      validLength: 0,
      hasInvalidTail: true,
    });

    // Valid CRC but payloadLen < 2 stops replay
    const tinyPayload = frameWalRecord(new Uint8Array([1]));
    expect(decodeWalRecords(concatBytes(r1, tinyPayload))).toEqual([
      { key: "k0", value: "v1" },
    ]);

    // Valid CRC with payloadLen === 2 (empty key and value) is accepted
    const emptyEntry = frameWalRecord(new Uint8Array([0, 0]));
    expect(decodeWalRecords(emptyEntry)).toEqual([{ key: "", value: "" }]);

    // Valid CRC with 2 + keyLen > payloadLen stops replay
    const badKeyLen = frameWalRecord(new Uint8Array([2, 0, 65]));
    expect(decodeWalRecords(concatBytes(r1, badKeyLen))).toEqual([
      { key: "k0", value: "v1" },
    ]);

    // Valid CRC with 2 + keyLen === payloadLen (empty value) is accepted
    const emptyVal = frameWalRecord(new Uint8Array([1, 0, 65]));
    expect(decodeWalRecords(emptyVal)).toEqual([{ key: "A", value: "" }]);
  });

  it("snapshot encodes entries sorted by key bytes ascending", () => {
    const map = new Map([
      ["z", "1"],
      ["ab", "2"],
      ["aa", "3"],
      ["a", "4"],
      ["b", "5"],
    ]);
    const encoded = encodeSnapshot(map);
    expect(readSnapshotKeys(encoded)).toEqual(["a", "aa", "ab", "b", "z"]);
    expect(decodeSnapshot(encoded)).toEqual(map);
  });

  it("snapshot round-trips and rejects invalid bytes", () => {
    const map = new Map([
      ["b", "2"],
      ["a", "1"],
    ]);
    const encoded = encodeSnapshot(map);
    expect(decodeSnapshot(encoded)).toEqual(map);

    // Empty value boundary (bodyLen - offset === keyLen + 4)
    const emptyValueMap = new Map([["a", ""]]);
    expect(decodeSnapshot(encodeSnapshot(emptyValueMap))).toEqual(
      emptyValueMap,
    );

    const corrupted = new Uint8Array(encoded);
    const corruptedLastIndex = corrupted.length - 1;
    corrupted[corruptedLastIndex] = (corrupted[corruptedLastIndex] ?? 0) ^ 1;
    expect(() => decodeSnapshot(corrupted)).toThrow("INVALID_SNAPSHOT");
    expect(() => decodeSnapshot(encoded.subarray(0, 5))).toThrow(
      "INVALID_SNAPSHOT",
    );

    // Trailing byte violates bytes.length === 12 + bodyLen
    const withTrailing = concatBytes(encoded, new Uint8Array([0]));
    expect(() => decodeSnapshot(withTrailing)).toThrow("INVALID_SNAPSHOT");

    // Helper: valid entry ("a" -> "b") = [1,0,'a',1,0,0,0,'b'] (8 bytes)
    const validEntry = new Uint8Array([1, 0, 97, 1, 0, 0, 0, 98]);

    // bodyLen - offset < 2 (with offset > 0)
    expect(() =>
      decodeSnapshot(
        frameSnapshot(2, concatBytes(validEntry, new Uint8Array([0]))),
      ),
    ).toThrow("INVALID_SNAPSHOT");

    // bodyLen - offset < keyLen + 4 (with offset > 0)
    expect(() =>
      decodeSnapshot(
        frameSnapshot(2, concatBytes(validEntry, new Uint8Array([1, 0, 98]))),
      ),
    ).toThrow("INVALID_SNAPSHOT");

    // bodyLen - offset < valueLen (with offset > 0)
    expect(() =>
      decodeSnapshot(
        frameSnapshot(
          2,
          concatBytes(validEntry, new Uint8Array([1, 0, 98, 5, 0, 0, 0, 1, 2])),
        ),
      ),
    ).toThrow("INVALID_SNAPSHOT");

    // offset !== bodyLen (unconsumed trailing byte inside body)
    expect(() => decodeSnapshot(frameSnapshot(0, new Uint8Array([0])))).toThrow(
      "INVALID_SNAPSHOT",
    );
  });
});
