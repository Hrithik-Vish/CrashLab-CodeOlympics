# CrashLab

CrashLab is a deterministic Write-Ahead Log (WAL) crash-testing tool for a key-value store in TypeScript on Node.js. It simulates a fake disk with pending/durable state and torn writes, runs seeded random workloads with switchable bug flags, verifies recovery against a closed set of failure signatures, shrinks failing traces with delta debugging, and exports a JSON trace (`out/trace.json` / `demo/trace.json`) for replay.

## Core Invariant

If the database acknowledges (`ack`) a `put`, then after a crash and recovery the key must hold that value (or the value of a later `put` that was in flight at the crash), with no phantom keys or unrecorded values.

## Requirements & Tech Stack

* **Node.js:** `>= 22.12` (Node 24 LTS recommended; required for `node:zlib` `crc32`)


* **Language:** TypeScript (ESM, strict mode, `NodeNext` resolution)


* **Dependencies:** `tsx`, `vitest`, `commander`, `picocolors`



## Quick Start

```bash
npm install
npx tsc --noEmit
npm test

```

## CLI Usage

Run via `tsx` or the `crashlab` binary configured in `package.json`:

```bash
# 60-second demo flow (finds, shrinks, saves out/trace.json)
npx tsx src/cli.ts --demo

# Re-run the captured seed with all bugs disabled
npx tsx src/cli.ts --demo --fixed --seed <seed>

# Search a specific bug across seeds
npx tsx src/cli.ts --bug ackBeforeFsync --seeds 10000 --ops 200 --out out/trace.json

# Run stats table across bugs and write out/stats.json
npx tsx src/cli.ts --stats --seeds 10000

```

Every run ends with a machine-readable summary line:

```text
RESULT: <PASS|FAIL> seed=<n|-> signature=<SIGNATURE|none> originalOps=<n|-> minimalOps=<n|-> executions=<n|->

```

## Bug Flags & Failure Signatures

* **Bug flags:** `ackBeforeFsync`, `noCrcCheck`, `truncateBeforeSnapshotDurable`, `noDirFsyncAfterRename` (stretch), `snapshotInPlace` (stretch)


* **Failure signatures:** `ACKED_KEY_LOST`, `STALE_VALUE`, `CORRUPT_VALUE`, `PHANTOM_KEY`, `RECOVERY_CRASHED`



## Stats Table

Populate this table from `npx tsx src/cli.ts --stats` / `out/stats.json` before final submission:

| Bug Flag | Seeds to First Failure | Original -> Minimal Ops | Shrink Executions | Wall Time |
| --- | --- | --- | --- | --- |
| `ackBeforeFsync` | TBD | TBD | TBD | TBD |
| `noCrcCheck` | TBD | TBD | TBD | TBD |
| `truncateBeforeSnapshotDurable` | TBD | TBD | TBD | TBD |
| `noDirFsyncAfterRename` | TBD | TBD | TBD | TBD |
| `snapshotInPlace` | TBD | TBD | TBD | TBD |

## Project Layout

* `docs/` — `contract.md` (source of truth), `work-distribution.md`, `AI_INSTRUCTIONS.md`


* `src/types.ts` — Shared contract types (do not diverge from `docs/contract.md` section 7)


* `src/disk.ts`, `wal-format.ts`, `kv.ts`, `checker.ts`, `execute.ts` — Half 1 (System Under Test)


* `src/prng.ts`, `generator.ts`, `runner.ts`, `shrink.ts`, `stats.ts`, `cli.ts` — Half 2 (Test Machinery; `stub-execute.ts` removed at Checkpoint 1)


* `test/half1/`, `test/half2/` — Vitest suites


* `fixtures/` — Hand-written regression traces


* `demo/trace.json` — Committed fallback trace copy (`out/trace.json` is git-ignored)



## Known Limitations

* Models a simplified in-memory fake disk with three file names (`wal`, `snapshot`, `snapshot.tmp`), no real file I/O, no directories/permissions, and no bit rot.


* Single-threaded execution with exactly one crash per run and no crashes during recovery.


* Finds counterexamples under the modeled crash/tear space; passing does not prove absence of bugs.