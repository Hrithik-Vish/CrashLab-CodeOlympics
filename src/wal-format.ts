import { crc32 } from "node:zlib";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: false });

export function encodeWalRecord(key: string, value: string): Uint8Array {
  const keyBytes = textEncoder.encode(key);
  const valBytes = textEncoder.encode(value);
  const payloadLen = 2 + keyBytes.length + valBytes.length;
  const record = new Uint8Array(8 + payloadLen);
  const view = new DataView(record.buffer, record.byteOffset, record.byteLength);

  const payload = new Uint8Array(payloadLen);
  const payloadView = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  payloadView.setUint16(0, keyBytes.length, true);
  payload.set(keyBytes, 2);
  payload.set(valBytes, 2 + keyBytes.length);

  const checksum = crc32(payload) >>> 0;
  view.setUint32(0, payloadLen, true);
  view.setUint32(4, checksum, true);
  record.set(payload, 8);
  return record;
}

export function decodeWalRecords(
  walBytes: Uint8Array,
  options: { ignoreCrc: boolean },
): Array<{ key: string; value: string }> {
  const records: Array<{ key: string; value: string }> = [];
  let offset = 0;

  while (offset + 8 <= walBytes.length) {
    const view = new DataView(
      walBytes.buffer,
      walBytes.byteOffset + offset,
      walBytes.byteLength - offset,
    );
    const payloadLen = view.getUint32(0, true);
    const expectedCrc = view.getUint32(4, true);

    if (offset + 8 + payloadLen > walBytes.length) {
      break;
    }

    const payload = walBytes.subarray(offset + 8, offset + 8 + payloadLen);
    if (!options.ignoreCrc) {
      const actualCrc = crc32(payload) >>> 0;
      if (actualCrc !== expectedCrc) {
        break;
      }
    }

    if (payloadLen < 2) {
      break;
    }

    const payloadView = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const keyLen = payloadView.getUint16(0, true);
    if (2 + keyLen > payloadLen) {
      break;
    }

    const key = textDecoder.decode(payload.subarray(2, 2 + keyLen));
    const value = textDecoder.decode(payload.subarray(2 + keyLen));
    records.push({ key, value });
    offset += 8 + payloadLen;
  }

  return records;
}

export function encodeSnapshot(entries: Map<string, string>): Uint8Array {
  const sortedKeys = Array.from(entries.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const encodedEntries: Array<{ keyBytes: Uint8Array; valBytes: Uint8Array }> = [];
  let bodyLen = 0;

  for (const key of sortedKeys) {
    const val = entries.get(key) ?? "";
    const keyBytes = textEncoder.encode(key);
    const valBytes = textEncoder.encode(val);
    encodedEntries.push({ keyBytes, valBytes });
    bodyLen += 2 + keyBytes.length + 4 + valBytes.length;
  }

  const body = new Uint8Array(bodyLen);
  const bodyView = new DataView(body.buffer, body.byteOffset, body.byteLength);
  let pos = 0;
  for (const item of encodedEntries) {
    bodyView.setUint16(pos, item.keyBytes.length, true);
    pos += 2;
    body.set(item.keyBytes, pos);
    pos += item.keyBytes.length;
    bodyView.setUint32(pos, item.valBytes.length, true);
    pos += 4;
    body.set(item.valBytes, pos);
    pos += item.valBytes.length;
  }

  const checksum = crc32(body) >>> 0;
  const out = new Uint8Array(12 + bodyLen);
  const outView = new DataView(out.buffer, out.byteOffset, out.byteLength);
  outView.setUint32(0, bodyLen, true);
  outView.setUint32(4, checksum, true);
  outView.setUint32(8, encodedEntries.length, true);
  out.set(body, 12);
  return out;
}

export function decodeSnapshot(bytes: Uint8Array): Map<string, string> {
  if (bytes.length < 12) {
    throw new Error("INVALID_SNAPSHOT");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bodyLen = view.getUint32(0, true);
  const expectedCrc = view.getUint32(4, true);
  const count = view.getUint32(8, true);

  if (bytes.length !== 12 +