# CrashLab Architecture

This document explains how CrashLab is structured and how a seeded trace flows through simulation, crash injection, recovery, invariant checking, shrinking, and the web interface. For the binding formal specification (exact RFC 2119 rules, types, and decision log), see [contract.md](./contract.md).

## High-Level Design

CrashLab runs entirely in memory inside Node.js — nothing actually crashes on disk. It is split into two strictly separated halves connected by a single pure function (`execute`) and shared types ([`src/types.ts`](../src/types.ts)):

```mermaid
flowchart LR
  subgraph H2["Half 2 — Test Machinery"]
    PRNG["prng.ts (mulberry32)"]
    GEN["generator.ts (v1 / v2 / mixed)"]
    RUN["runner.ts (findFailure / enumerateCrashes)"]
    SHR["shrink.ts (v1 ddmin / v2 cycle + op reducer)"]
    STAT["stats.ts (v1/v2 cohorts + coverage)"]
    STORY["story.ts (plain-words narrative)"]
    CLI["cli.ts"]
  end

  subgraph H1["Half 1 — System Under Test"]
    EXEC["execute.ts (validate + v1/v2 loop)"]
    DISK["disk.ts (FakeDisk)"]
    KV["kv.ts (KvStore + 6 bug flags)"]
    FMT["wal-format.ts (WAL & snapshot codecs)"]
    CHK["checker.ts (rules 1-6 + v2 continuity)"]
  end

  subgraph APP["Web Stack"]
    SRV["server/ (HTTP API + worker thread)"]
    WEB["web/ (React + Vite SPA)"]
  end

  PRNG --> GEN
  GEN --> RUN
  GEN --> STAT
  GEN --> CLI
  RUN --> EXEC
  SHR --> EXEC
  STAT --> EXEC
  CLI --> RUN
  CLI --> SHR
  CLI --> STAT
  CLI --> STORY

  EXEC --> DISK
  EXEC --> KV
  EXEC --> CHK
  KV --> DISK
  KV --> FMT

  WEB -->|"fetch /api/*"| SRV
  SRV --> EXEC
  SRV --> RUN
  SRV --> SHR
  SRV --> STORY
```

- **Determinism boundary:** Randomness exists only in [`src/generator.ts`](../src/generator.ts) via `mulberry32` ([`src/prng.ts`](../src/prng.ts)). Inside Half 1 (`disk.ts`, `wal-format.ts`, `kv.ts`, `checker.ts`, `execute.ts`), there is no `Math.random()`, clock access, `node:fs`, `process.env`, or network I/O.
- **No-mutation purity:** `execute(trace, bugs)` creates a fresh `FakeDisk` and `KvStore` per call, validates the trace (`INVALID_TRACE: ...` on violation), and never mutates its arguments.
- **Module inventory:**
  - Half 1: `src/disk.ts`, `src/wal-format.ts`, `src/kv.ts`, `src/checker.ts`, `src/execute.ts`
  - Half 2: `src/prng.ts`, `src/generator.ts`, `src/runner.ts`, `src/shrink.ts`, `src/stats.ts`, `src/recovery-crash-counts.ts`, `src/story.ts`, `src/cli.ts`
  - Shared: `src/types.ts`

## Fake Disk Model (`src/disk.ts`)

`FakeDisk` models four file names (`wal`, `snapshot`, `snapshot.tmp`, `wal.tmp`) with two separate layers:

- **`durable`**: map from `FileName` to chunk arrays (`Uint8Array[]`). Absent key means the file does not exist.
- **`pending`**: issue-ordered list of buffered operations: `write(file, bytes)`, `truncate(file)`, or `rename(from, to)`.

### Disk Operations and `diskSeq`

Only the five disk calls below increment the 0-based `diskSeq` counter and check `crashBeforeDiskOp` **before** executing:

| Call | Effect on `pending` / `durable` |
|---|---|
| `write(file, bytes)` | Copies bytes and appends `{ kind: "write", file, bytes }` to `pending`. |
| `truncate(file)` | Appends `{ kind: "truncate", file }` to `pending`. |
| `rename(from, to)` | Appends `{ kind: "rename", from, to }` to `pending`. |
| `fsync(file)` | Applies all pending `write`/`truncate` operations targeting `file` to `durable` in issue order, removing them from `pending`. Renames are untouched. |
| `fsyncDir()` | Applies all pending `rename` operations to `durable` in issue order, removing them from `pending`. |

`ack`, `crash`, and `recover` events are not disk ops and carry no `diskSeq`.

### Crash Resolution

When `diskSeq === crashBeforeDiskOp`, `FakeDisk` throws `CrashStopError` before running that disk op. `execute()` then calls `disk.crash(decisions)`:

1. Iterates through `pending` in issue order. Entry `i` uses `decisions[i]` (defaulting to `{ keep: "none" }` if absent; extra entries beyond `pending.length` are ignored).
2. **`keep: "all"`** applies the pending op fully to `durable`.
3. **`keep: "none"`** skips the pending op.
4. **`keep: "torn"`**:
   - For a `write` of length `L`: if `L < 2`, treated as `"none"`. Otherwise `k = clamp(tornBytes ?? 1, 1, L - 1)`, writing `L` bytes where the first `k` bytes are the original data and the remaining `L - k` bytes are `0x00`.
   - For `truncate` or `rename`: treated as `"none"`.
5. Clears `pending` and emits a `crash` event whose `outcomes` include `bytesKept` and `bytesTotal` on every write outcome (and omit both on `truncate`/`rename`).

Because each pending op is resolved independently, the model captures dropped writes, torn writes, and out-of-order survival across crashes.

## Binary Formats (`src/wal-format.ts`)

Both formats use little-endian integers and unsigned 32-bit CRC32 from `node:zlib`.

### WAL Record (`wal`)

Each `put` appends one record with a single `disk.write("wal", record)` call:

```text
+------------------+------------------+------------------------------------------+
| payloadLen (u32) |    crc (u32)     |                 payload                  |
|    4 bytes LE    |    4 bytes LE    |            payloadLen bytes              |
+------------------+------------------+------------------------------------------+
                                      |
                                      v
                        +---------------+---------------+------------------------+
                        | keyLen (u16)  |   key bytes   |      value bytes       |
                        |  2 bytes LE   |     UTF-8     |         UTF-8          |
                        +---------------+---------------+------------------------+
```

- `payloadLen = 2 + keyBytes.length + valueBytes.length`
- `crc = crc32(payload) >>> 0`
- Record length = `8 + payloadLen` bytes.
- `decodeWalRecordsWithValidLength()` stops at the first incomplete header, truncated payload, CRC mismatch (unless `noCrcCheck` is enabled), `payloadLen < 2`, or `2 + keyLen > payloadLen`, returning `{ records, validLength, hasInvalidTail }`.

### Snapshot (`snapshot`)

```text
+------------------+------------------+------------------+-----------------------+
|  bodyLen (u32)   |    crc (u32)     |   count (u32)    |         body          |
|    4 bytes LE    |    4 bytes LE    |    4 bytes LE    |     bodyLen bytes     |
+------------------+------------------+------------------+-----------------------+
```

Each entry in `body` (sorted ascending by raw UTF-8 key bytes) is:

```text
[keyLen u16 LE][key bytes][valueLen u32 LE][value bytes]
```

- `crc = crc32(body) >>> 0`
- A missing `snapshot` file is valid (empty initial state).
- An existing `snapshot` is valid iff `length >= 12`, `length === 12 + bodyLen`, CRC matches, and `body` parses into exactly `count` entries consuming exactly `bodyLen` bytes. Otherwise `decodeSnapshot()` throws `Error("INVALID_SNAPSHOT")`.

## Key-Value Store and Recovery (`src/kv.ts`)

### Correct Operation Sequences

- **`put(key, value)` (2 disk ops):**
  1. `write("wal", record)`
  2. `fsync("wal")`
  3. Update in-memory map
  4. Emit `ack`
- **`checkpoint()` (7 disk ops):**
  1. `truncate("snapshot.tmp")`
  2. `write("snapshot.tmp", snapshotBytes)`
  3. `fsync("snapshot.tmp")`
  4. `rename("snapshot.tmp", "snapshot")`
  5. `fsyncDir()`
  6. `truncate("wal")`
  7. `fsync("wal")`
- **`recover()` (0 disk ops if WAL is clean; 5 disk ops if invalid WAL tail requires repair):**
  1. Load durable `snapshot` if present (throws `INVALID_SNAPSHOT` if invalid).
  2. Replay durable `wal` from offset 0, stopping at the first invalid/incomplete record.
  3. If `hasInvalidTail` is true and `noWalTailRepair` is false, durably replace `wal` with its valid prefix `[0, validLength)` copy-on-write:
     1. `truncate("wal.tmp")`
     2. `write("wal.tmp", validPrefix)`
     3. `fsync("wal.tmp")`
     4. `rename("wal.tmp", "wal")`
     5. `fsyncDir()`

`snapshot.tmp` and `wal.tmp` are ignored by recovery. Because WAL tail repair writes to `wal.tmp` and atomically renames over `wal`, crashing at any repair boundary leaves either the old `wal` or the repaired valid prefix — never losing a complete valid WAL record.

Note: `noDirFsyncAfterRename` only affects checkpoint renames; WAL tail repair always calls `fsyncDir()`.

For how each of the six bug flags alters these sequences, see [bugs-and-invariants.md](./bugs-and-invariants.md).

## Trace Execution: V1 vs V2 (`src/execute.ts`)

`execute()` dispatches on `trace.traceVersion`:

- **TraceV1 (single crash, no recovery interruption):**
  1. Runs `trace.ops` against a fresh `FakeDisk` and `KvStore`, firing `crashBeforeDiskOp` against the global `diskSeq`.
  2. Resolves pending ops with `crashDecisions` and emits `crash`.
  3. Builds a fresh `KvStore`, calls `recover()`, emits `recover`.
  4. Runs `check()` once and returns `{ events, result, crashedMidWorkload }`.
- **TraceV2 (multiple crash/recovery cycles + recovery interruptions):**
  1. Executes `trace.cycles` sequentially on the same durable disk.
  2. Each cycle checks its `crashBeforeDiskOp` **relative** to the disk ops issued during that cycle's workload ops, then resolves pending ops and emits `crash`.
  3. Processes `cycle.recoveryCrashes` in order. Each entry's `crashBeforeDiskOp` is **relative** to the disk ops issued by that recovery attempt:
     - If reached (`< recoveryDiskOps` or `=== recoveryDiskOps`), pending ops resolve with that entry's `crashDecisions`, a `crash` event is emitted (no `recover` event), in-memory state is discarded, and recovery restarts from durable state.
     - If recovery finishes before the boundary is reached, the plan does not fire, the attempt's result is kept, and all remaining entries for that cycle are ignored.
     - Unplanned recovery errors also end the attempt and skip remaining entries.
  4. If all recovery crash entries fired without an error, one final uninterrupted recovery runs to completion and emits `recover`.
  5. `check()` runs after **every** successful recovery, enforcing cross-recovery state continuity (see [bugs-and-invariants.md](./bugs-and-invariants.md)). The first failing result is preserved; if recovery threw, execution returns immediately.
  6. `diskSeq` increases monotonically across the entire run, `opIndex` indexes into flattened cycle ops, and `crashedMidWorkload` is the OR across cycles of whether a workload op (not post-op boundary or recovery) was interrupted.

```mermaid
flowchart TD
  Start["Start cycle (durable disk state)"] --> Ops["Run cycle.ops (relative crashBeforeDiskOp)"]
  Ops --> Crash["disk.crash(cycle.crashDecisions)"]
  Crash --> NextRC{"More recoveryCrashes?"}
  NextRC -->|Yes| Attempt["Fresh KvStore.recover() (relative crashBeforeDiskOp)"]
  Attempt -->|"Boundary reached"| RCrash["disk.crash(entry.crashDecisions); discard state"]
  RCrash --> NextRC
  Attempt -->|"Error thrown"| EmitFail["emit recover(ok: false)"]
  Attempt -->|"Finished before boundary"| EmitOk["emit recover(ok: true, state)"]
  NextRC -->|No| FinalRec["Final uninterrupted recover()"]
  FinalRec -->|"ok"| EmitOk
  FinalRec -->|"error"| EmitFail
  EmitFail --> Check["checker.check(...)"]
  EmitOk --> Check
  Check --> MoreCycles{"Recovered && more cycles?"}
  MoreCycles -->|Yes| Start
  MoreCycles -->|No| Done["Return { events, result, crashedMidWorkload }"]
```

## Generation (`src/generator.ts`)

`generateTrace(seed, config)` uses `mulberry32(seed)` with default config `{ maxOps: 200, checkpointProbability: 0.1, versionMode: "mixed" }`:

- **`v1` mode:** Preserves pre-v1.6.0 single-cycle traces. Targets checkpoint boundaries (~50% roll when present), WAL-before-fsync boundaries (with 75% chance of forcing decision 0 to `torn`), or uniform crash points.
- **`v2` mode** (requires `maxOps >= 2`):
  - Picks total ops in `[max(2, ceil(maxOps / 2)), maxOps]` and `2..min(6, totalOps)` cycles, distributing ops across cycles.
  - Each cycle gets `0..3` recovery-crash plans.
  - If a cycle has recovery-crash plans **and** at least one `put`, the generator chooses one `put`, places the workload crash right before its `fsync`, and forces decision 0 to `torn` (`1..20` bytes) so recovery enters the 5-op WAL tail repair path under the fixed store.
  - While repair remains pending, recovery-crash boundaries are chosen uniformly from `0..5`. At boundary `4`, decision 0 is forced to `none` so the rename is dropped and repair stays pending for subsequent attempts. After boundary `5` finishes repair, remaining entries in that cycle use boundary `0`.
  - Cycles with recovery-crash plans but no `put` use boundary `0` (end of the 0-op recovery).
- **`mixed` mode:** Uses the first `mulberry32` draw to pick `v2` with probability 0.5 (falls back to `v1` when `maxOps < 2`).

## Runner and Exhaustive Enumeration (`src/runner.ts`)

- **`findFailure(bugs, firstSeed, seedCount, config)`**: Runs sequential seeds starting at `firstSeed`, returning the first failing `{ seed, trace, output }` and `seedsTried`.
- **`enumerateCrashes(trace, bugs)`** (v1 only, `1..6` ops): Finds the uninterrupted disk-op count `N`, then iterates all `N + 1` crash boundaries (including after the final disk op) and recursively visits every combination of `all`, `none`, and every legal torn prefix length `1..L-1` for each pending write (or `torn` for short writes/truncates/renames, which follow the contract's `none` semantics).

## Shrinking (`src/shrink.ts`)

`shrink(trace, bugs, signature, maxExecutions = 5000)` returns a trace with `seed: null` that still fails with the **same** `FailureSignature` (the offending key may change), within the execution budget (counting the initial verification call).

- **V1 reducer** repeats until a fixed point or budget exhaustion:
  1. `shrinkOps()`: ddmin chunk removal of `ops`, shifting `crashBeforeDiskOp` back by the number of disk ops the removed ops issued before the crash.
  2. `shrinkDecisions()`: drops trailing crash decisions, then simplifies non-`none` decisions to `none`.
  3. `simplifyTrace()`: normalizes keys to `k0`, shortens values to `v`, and tries smaller `tornBytes` values (`upper`, `3/4`, `1/2`, `1`).
  4. `lowerCrashPoint()`: binary-searches downward for a smaller `crashBeforeDiskOp`.
- **V2 reducer** repeats until a fixed point or budget exhaustion (see [audit.md](./audit.md) for the defect fix that motivated cycle removal/merging and boundary remapping):
  1. `shrinkCycles()`: deletes entire cycles, then tries merging adjacent cycles under several crash-boundary/decision combinations.
  2. `shrinkOps()`: per-cycle ddmin op deletion with crash-boundary remapping via actual emitted disk events.
  3. `shrinkCrashPlans()`: drops/simplifies workload `crashDecisions`, removes `recoveryCrashes` entries, and trims/simplifies recovery crash decisions.
  4. `simplifyValues()`: normalizes keys to `k0`, values to `v`, and `tornBytes` to `1`.
  5. `lowerCrashPoints()`: binary-searches downward on each cycle's `crashBeforeDiskOp` and each recovery crash's `crashBeforeDiskOp`.
  - After every accepted candidate, `pruneUnfiredRecoveryCrashes()` uses [recovery-crash-counts.ts](../src/recovery-crash-counts.ts) to strip recovery-crash entries that did not fire.

## Plain-Words Stories, Stats, and Web Stack

- **[`src/story.ts`](../src/story.ts):** Converts a trace, event log, and failure result into a single arrow-separated human-readable narrative (`put k0=v1 → wal written → ... → failure ACKED_KEY_LOST: ...`). Supports both v1 and v2 traces.
- **[`src/stats.ts`](../src/stats.ts):** Produces `StatsReport` (`statsVersion: 2`) with separate forced-`v1` and forced-`v2` cohorts over the same seed range, plus `v2Coverage` (planned vs fired recovery crashes by boundary `0..5` and WAL repair reachability across `"fixed"` and all 6 bug flags).
- **[`server/`](../server) & [`web/`](../web):** Thin Node HTTP wrapper serving the React/Vite app and running the exact same `execute`, `findFailure`, `shrink`, and `failureStory` code (offloading search and shrink to a `worker_threads` worker). See [cli-and-api.md](./cli-and-api.md) and [web-and-deployment.md](./web-and-deployment.md).
