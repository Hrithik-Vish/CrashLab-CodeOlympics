import { crc32 } from "node:zlib";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const aByte = a[i];
    const bByte = b[i];
    if (aByte !== bByte) {
      return (aByte ?? 0) - (bByte ?? 0);
    }
  }
  return a.length - b.length;
}

// ===== WAL Format (Contract 9.3) =====
// [payloadLen u32 LE][crc u32 LE][payload]
// payload = [keyLen u16 LE][key bytes (UTF-8)][value bytes (UTF-8)]

export function encodeWalRecord(key: string, value: string): Uint8Array {
  const keyBytes = encoder.encode(key);
  const valueBytes = encoder.encode(value);
  const payloadLen = 2 + keyBytes.length + valueBytes.length;

  const buf = new Uint8Array(8 + payloadLen);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // Build payload first so we can compute crc32(payload)
  view.setUint16(8, keyBytes.length, true);
  buf.set(keyBytes, 10);
  buf.set(valueBytes, 10 + keyBytes.length);

  const payload = buf.subarray(8, 8 + payloadLen);
  const checksum = crc32(payload) >>> 0;

  view.setUint32(0, payloadLen, true);
  view.setUint32(4, checksum, true);

  return buf;
}

export interface WalDecodeResult {
  records: Array<{ key: string; value: string }>;
  validLength: number;
  hasInvalidTail: boolean;
}

export function decodeWalRecords(
  walBytes: Uint8Array,
  options?: { skipCrcCheck?: boolean },
): Array<{ key: string; value: string }> {
  return decodeWalRecordsWithValidLength(walBytes, options).records;
}

export function decodeWalRecordsWithValidLength(
  walBytes: Uint8Array,
  options?: { skipCrcCheck?: boolean },
): WalDecodeResult {
  const skipCrcCheck = options?.skipCrcCheck ?? false;
  const records: Array<{ key: string; value: string }> = [];
  const view = new DataView(
    walBytes.buffer,
    walBytes.byteOffset,
    walBytes.byteLength,
  );

  let offset = 0;
  while (offset < walBytes.length) {
    // 2a. Fewer than 8 bytes remain: stop.
    if (walBytes.length - offset < 8) {
      break;
    }

    // 2b. Read payloadLen, crc. Fewer than 8 + payloadLen bytes remain: stop.
    const payloadLen = view.getUint32(offset, true);
    const expectedCrc = view.getUint32(offset + 4, true);
    if (walBytes.length - offset < 8 + payloadLen) {
      break;
    }

    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + payloadLen;
    const payload = walBytes.subarray(payloadStart, payloadEnd);

    // 2c. CRC check (skipped when noCrcCheck bug flag is active)
    if (!skipCrcCheck) {
      const actualCrc = crc32(payload) >>> 0;
      if (actualCrc !== expectedCrc) {
        break;
      }
    }

    // 2d. Read keyLen. If 2 + keyLen > payloadLen: stop.
    if (payloadLen < 2) {
      break;
    }
    const keyLen = view.getUint16(payloadStart, true);
    if (2 + keyLen > payloadLen) {
      break;
    }

    // 2e. Decode key and value as UTF-8 (non-fatal).
    const keyBytes = payload.subarray(2, 2 + keyLen);
    const valueBytes = payload.subarray(2 + keyLen);
    const key = decoder.decode(keyBytes);
    const value = decoder.decode(valueBytes);

    records.push({ key, value });
    offset += 8 + payloadLen;
  }

  return {
    records,
    validLength: offset,
    hasInvalidTail: offset < walBytes.length,
  };
}

// ===== Snapshot Format (Contract 9.4) =====
// [bodyLen u32 LE][crc u32 LE][count u32 LE][body]
// body = entries sorted by key ascending (byte order); each entry =
//        [keyLen u16 LE][key bytes][valueLen u32 LE][value bytes]

export function encodeSnapshot(
  entries: ReadonlyMap<string, string>,
): Uint8Array {
  const encodedEntries = Array.from(entries.entries()).map(([key, value]) => ({
    keyBytes: encoder.encode(key),
    valueBytes: encoder.encode(value),
  }));

  encodedEntries.sort((a, b) => compareBytes(a.keyBytes, b.keyBytes));

  let bodyLen = 0;
  for (const entry of encodedEntries) {
    bodyLen += 2 + entry.keyBytes.length + 4 + entry.valueBytes.length;
  }

  const buf = new Uint8Array(12 + bodyLen);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  let offset = 12;
  for (const entry of encodedEntries) {
    view.setUint16(offset, entry.keyBytes.length, true);
    offset += 2;
    buf.set(entry.keyBytes, offset);
    offset += entry.keyBytes.length;
    view.setUint32(offset, entry.valueBytes.length, true);
    offset += 4;
    buf.set(entry.valueBytes, offset);
    offset += entry.valueBytes.length;
  }

  const body = buf.subarray(12, 12 + bodyLen);
  const checksum = crc32(body) >>> 0;

  view.setUint32(0, bodyLen, true);
  view.setUint32(4, checksum, true);
  view.setUint32(8, encodedEntries.length, true);

  return buf;
}

export function decodeSnapshot(bytes: Uint8Array): Map<string, string> {
  if (bytes.length < 12) {
    throw new Error("INVALID_SNAPSHOT");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bodyLen = view.getUint32(0, true);
  const expectedCrc = view.getUint32(4, true);
  const count = view.getUint32(8, true);

  if (bytes.length !== 12 + bodyLen) {
    throw new Error("INVALID_SNAPSHOT");
  }

  const body = bytes.subarray(12, 12 + bodyLen);
  const actualCrc = crc32(body) >>> 0;
  if (actualCrc !== expectedCrc) {
    throw new Error("INVALID_SNAPSHOT");
  }

  const map = new Map<string, string>();
  let offset = 0;

  for (let i = 0; i < count; i++) {
    if (bodyLen - offset < 2) {
      throw new Error("INVALID_SNAPSHOT");
    }
    const keyLen = view.getUint16(12 + offset, true);
    offset += 2;

    if (bodyLen - offset < keyLen + 4) {
      throw new Error("INVALID_SNAPSHOT");
    }
    const keyBytes = body.subarray(offset, offset + keyLen);
    offset += keyLen;

    const valueLen = view.getUint32(12 + offset, true);
    offset += 4;

    if (bodyLen - offset < valueLen) {
      throw new Error("INVALID_SNAPSHOT");
    }
    const valueBytes = body.subarray(offset, offset + valueLen);
    offset += valueLen;

    map.set(decoder.decode(keyBytes), decoder.decode(valueBytes));
  }

  if (offset !== bodyLen) {
    throw new Error("INVALID_SNAPSHOT");
  }

  return map;
}
