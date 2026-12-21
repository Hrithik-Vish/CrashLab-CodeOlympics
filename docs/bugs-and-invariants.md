# Bugs, Invariants, and Failure Signatures

CrashLab injects six switchable durability and recovery bugs into `KvStore` ([`src/kv.ts`](../src/kv.ts)) and validates every recovered state with `check()` ([`src/checker.ts`](../src/checker.ts)). All flags `false` is the fixed store.

## The Durability Invariant

From [contract.md §1.1](./contract.md#11-the-invariant-the-one-rule-that-is-checked):

> If the database acknowledged (`ack`) a `put`, then after every recovery the key MUST hold that value or the value of a later `put` that was in flight at that crash. No key or value may appear that no operation wrote. Once a recovery exposes a key/value, each later recovery MUST preserve it unless a later `put` for that key changes it. An unacked `put` may or may not survive its first crash; once a recovery has shown whether it survived, subsequent recoveries must not make it appear or disappear absent a later `put` for that key.

## Checker Rules and Failure Signatures

Rules are evaluated strictly in the order below; **the first rule that matches wins**. Within a rule, the lexicographically smallest offending key is returned.

| Order | Signature | Condition | `key` |
|---:|---|---|---|
| 1 | `RECOVERY_CRASHED` | Recovery threw an unplanned error (e.g. `INVALID_SNAPSHOT`). Planned v2 recovery interruptions are not errors. | `null` |
| 2 | `PHANTOM_KEY` | A recovered key is not in `startedKeys` (no `put` for that key ever started). | offending key |
| 3 | `CORRUPT_VALUE` | A recovered `(key, v)` has `v` not in `startedValues[key]` (that value was never written for that key). | offending key |
| 4 | `STALE_VALUE` | A recovered `(key, v)` differs from `lastAcked[key]` and does not match the in-flight `put`'s value for that key (nor, in v2, the previous recovery's value when no `put` for that key was acked since then). | offending key |
| 5 | `ACKED_KEY_LOST` | A key in `lastAcked` is missing from the recovered map. | offending key |
| 6 | *(PASS)* | None of rules 1–5 (or v2 continuity below) fired. | — |

### V2 Cross-Recovery Continuity Check

After rules 1–5 pass on a v2 cycle's recovery, `check()` compares the new recovered map against the previous successful recovery (`previousRecovered`):

- A previously present key must remain present with the same value, unless a `put` for that key started since the previous recovery wrote the new value.
- A previously absent key may only appear if a `put` for that key started since the previous recovery wrote that value.
- Any violation reports `STALE_VALUE` (lexicographically smallest key).

This rule catches durability regressions that only become visible across two crashes — such as an unacked write that appeared in recovery 1 disappearing in recovery 2, or a torn WAL tail hiding a later acknowledged record.

## The Six Planted Bugs

All flags live in `BugFlags` ([`src/types.ts`](../src/types.ts)). Older `TraceFile` JSONs (including [`demo/trace.json`](../demo/trace.json)) that omit `noWalTailRepair` treat it as `false`.

### 1. `ackBeforeFsync`

- **Correct `put`:** `write("wal")` → `fsync("wal")` → update map → `ack`.
- **With flag on:** `write("wal")` → update map → **`ack`** → `fsync("wal")`.
- **Why it breaks:** A crash between `ack` and `fsync` can drop or tear the buffered WAL record even though the caller was already told the write succeeded.
- **Typical signatures:** `ACKED_KEY_LOST` (first write to a key lost) or `STALE_VALUE` (newer write overwrote an earlier durable value, then disappeared).
- **Fixture:** [`fixtures/bug1-ack-before-fsync.json`](../fixtures/bug1-ack-before-fsync.json) (expects `ACKED_KEY_LOST` on `k0`).
- **Reproduce:**
  ```sh
  npx tsx src/cli.ts --bug ackBeforeFsync --seeds 10000
  ```

### 2. `noCrcCheck`

- **Correct `recover`:** Stop WAL replay if `crc32(payload) !== expectedCrc`.
- **With flag on:** Skips the CRC32 comparison during WAL replay (structural checks like header length, payload length, and `keyLen` still run).
- **Why it breaks:** A torn write preserves the record's byte length and zero-fills the unwritten tail (`0x00`). Without CRC verification, recovery accepts the zero-filled bytes as a real key/value record (or mutates an existing key's value).
- **Typical signatures:** `PHANTOM_KEY` (torn key bytes) or `CORRUPT_VALUE` (torn value bytes).
- **Fixture:** [`fixtures/bug2-no-crc-check.json`](../fixtures/bug2-no-crc-check.json) (expects `CORRUPT_VALUE` on `k0`).
- **Reproduce:**
  ```sh
  npx tsx src/cli.ts --bug noCrcCheck --seeds 10000
  ```

### 3. `truncateBeforeSnapshotDurable`

- **Correct `checkpoint`:** Write/sync/rename/`fsyncDir` `snapshot.tmp` → `snapshot`, **then** `truncate("wal")` → `fsync("wal")`.
- **With flag on:** Runs `truncate("wal")` → `fsync("wal")` **first**, then writes the snapshot.
- **Why it breaks:** A crash after the WAL is truncated but before the new snapshot is durably renamed leaves an empty WAL alongside the old (or missing) snapshot.
- **Typical signatures:** `ACKED_KEY_LOST` or `STALE_VALUE`.
- **Fixture:** [`fixtures/bug3-truncate-before-snapshot-durable.json`](../fixtures/bug3-truncate-before-snapshot-durable.json) (expects `ACKED_KEY_LOST` on `k0`).
- **Reproduce:**
  ```sh
  npx tsx src/cli.ts --bug truncateBeforeSnapshotDurable --seeds 10000
  ```

### 4. `noDirFsyncAfterRename`

- **Correct `checkpoint`:** `rename("snapshot.tmp", "snapshot")` → **`fsyncDir()`** → `truncate("wal")` → `fsync("wal")`.
- **With flag on:** Skips `fsyncDir()` after renaming `snapshot.tmp` to `snapshot`. (Does **not** skip `fsyncDir()` during WAL tail repair.)
- **Why it breaks:** The rename stays in `pending` until a later crash drops it, while `truncate("wal")` and `fsync("wal")` can already make the WAL empty on disk. After recovery, the new snapshot is gone (still sitting at `snapshot.tmp`, which recovery ignores) and the WAL has already been wiped.
- **Typical signatures:** `ACKED_KEY_LOST` or `STALE_VALUE`.
- **Fixture:** [`fixtures/bug4-no-dir-fsync-after-rename.json`](../fixtures/bug4-no-dir-fsync-after-rename.json) (expects `ACKED_KEY_LOST` on `k0`).
- **Reproduce:**
  ```sh
  npx tsx src/cli.ts --bug noDirFsyncAfterRename --seeds 10000
  ```

### 5. `snapshotInPlace`

- **Correct `checkpoint`:** Writes to `snapshot.tmp`, fsyncs it, atomically renames to `snapshot`, and calls `fsyncDir()`.
- **With flag on:** Directly runs `truncate("snapshot")` → `write("snapshot")` → `fsync("snapshot")`, skipping temp file and rename.
- **Why it breaks:** A crash with a torn write (or after `truncate("snapshot")` is kept without the write completing) leaves a corrupted or truncated `snapshot` file on disk. Recovery rejects it with `INVALID_SNAPSHOT`.
- **Typical signature:** `RECOVERY_CRASHED`.
- **Fixture:** [`fixtures/bug5-snapshot-in-place.json`](../fixtures/bug5-snapshot-in-place.json) (expects `RECOVERY_CRASHED`, `key: null`).
- **Reproduce:**
  ```sh
  npx tsx src/cli.ts --bug snapshotInPlace --seeds 10000
  ```

### 6. `noWalTailRepair`

- **Correct `recover`:** When WAL replay stops at an invalid tail, copies the valid prefix `[0, validLength)` into `wal.tmp`, fsyncs it, renames `wal.tmp` → `wal`, and calls `fsyncDir()`.
- **With flag on:** Ignores the invalid tail during replay, but leaves the corrupt bytes at the end of `wal` without emitting repair disk ops.
- **Why it breaks (v2 only):** In a single-crash v1 trace, leaving the tail behind is harmless because nothing appends afterward. In a v2 multi-cycle trace, cycle 2 appends new acknowledged `put` records **after** the damaged tail. On the next recovery, replay hits the old torn record and stops early — silently losing every acknowledged write appended after it.
- **Typical signatures:** `STALE_VALUE` or `ACKED_KEY_LOST`.
- **Coverage / test:** Tested in [`test/half1/wal-tail-recovery.test.ts`](../test/half1/wal-tail-recovery.test.ts) (no JSON file in `fixtures/`). First randomized v2 failure (seed `5`) and its minimized 3-op trace are recorded in [RESULTS.md](./RESULTS.md#randomized-v2-nowaltailrepair-failure).
- **Reproduce:**
  ```sh
  npx tsx src/cli.ts --bug noWalTailRepair --seed 5
  ```

## Interactions Between Flags

- When multiple flags are enabled simultaneously, all variants apply together.
- If both `truncateBeforeSnapshotDurable` and `snapshotInPlace` are `true`, `checkpoint()` truncates and fsyncs `wal` first, then overwrites `snapshot` in place.
- `noDirFsyncAfterRename` applies only to checkpoint renames; WAL tail repair still calls `fsyncDir()` unless `noWalTailRepair` is `true`.

## Detection Rates Snapshot

Per [RESULTS.md](./RESULTS.md) (forced `v1` and `v2` cohorts, 10,000 seeds each, `maxOps: 200`):

| Bug flag | v1 failure rate | v2 failure rate |
|---|---:|---:|
| `ackBeforeFsync` | 26.53% | 99.17% |
| `noCrcCheck` | 23.94% | 98.80% |
| `truncateBeforeSnapshotDurable` | 22.40% | 16.40% |
| `noDirFsyncAfterRename` | 13.48% | 85.45% |
| `snapshotInPlace` | 4.05% | 3.42% |
| `noWalTailRepair` | 0.00% | 44.82% |

See [RESULTS.md](./RESULTS.md) for exact first failing seeds, minimized op counts, signatures, and v2 recovery-boundary coverage.
