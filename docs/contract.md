# CrashLab Contract

**Contract version:** 1.7.1
**Last updated:** 2026-12-21
**Status:** Version 1.7.1 updates documentation drift (CI workflow path, folder layout, and fixture note) with no behavioral changes; co-owner acknowledgement pending for D-032.

---

## 0. Rules of this document (read first)

1. This file is the **single source of truth** for CrashLab. If any other file, chat, or AI answer disagrees with it, **this file wins**.
2. Words **MUST**, **MUST NOT**, **SHOULD**, **MAY** are binding as in RFC 2119.
3. **If something is not written here, it is unspecified. Do not assume it. Do not invent it.** Stop and ask the human, who will ask the teammate and update this file.
4. **Changing the contract:**
   - Any change to a type, function signature, file format, CLI flag, failure signature, bug flag, or behavior rule MUST be made in this file FIRST, in the same commit as the code change.
   - Every change MUST add a row to the Decision Log (section 16) and bump the version (rules in section 16).
   - **The person who makes a change MUST tell the other person directly (message or call) right away.** Do not assume the teammate will notice a change by reading the repo. A change is not "done" until the other person has acknowledged it.
5. **Decisions made outside this file** (in chat, in a call, by an AI) that could affect the other person's work MUST be appended to the Decision Log (section 16) before the other person builds on them. Decisions that only affect one person's private code (local variable names, private helpers) do not need to be logged.
6. Humans own this file. AI assistants MUST NOT edit it unless the human explicitly instructs them to, and MUST show the diff to the human.

---

## 1. What CrashLab is

Databases protect against power loss by writing every change to a **write-ahead log (WAL)** before changing the real data. This protection is easy to get wrong, and the bugs only show up in rare crash timings that normal tests never hit.

**CrashLab** is a tool that:

1. Simulates a computer with a fake disk that can lose or tear unsaved writes at any moment.
2. Runs a tiny key-value database (with a WAL) on that fake disk. The database has bugs planted on purpose (switchable by flags).
3. Runs seeded workloads with one or more simulated crashes, recovers the database, and checks its invariants after every successful recovery.
4. When the rule is broken, **shrinks** the failing run to the fewest steps that still fail.
5. Saves the failing run as a JSON file (`trace.json`) that a UI can replay later.

**Nothing really crashes.** Everything runs in memory in one Node process. A "crash" is a function call that discards or damages part of the fake disk's pending data.

### 1.1 The invariant (the one rule that is checked)

> If the database acknowledged (acked) a `put`, then after every recovery the key MUST hold that value or the value of a later put that was in flight at that crash. No key or value may appear that no operation wrote. Once a recovery exposes a key/value, each later recovery MUST preserve it unless a later put for that key changes it. An unacked put may or may not survive its first crash; once a recovery has shown whether it survived, subsequent recoveries must not make it appear or disappear absent a later put for that key.

### 1.2 The 60-second demo (target behavior)

1. Run `crashlab --demo`.
2. It finds a failing seed (example: 4182; the real number is whatever the tool finds first).
3. It shrinks the failing trace (example: 200 ops to about 6).
4. It prints the failure signature and saves `out/trace.json`.
5. Run `crashlab --demo --fixed --seed <that seed>`. The same seed passes.

---

## 2. Glossary (each term has exactly one meaning)

| Term | Meaning |
|---|---|
| **fsync** | Disk command that forces one file's pending writes to become durable. |
| **Durable** | Survives a crash. |
| **Pending** | Issued to the disk but not yet durable. May be kept, dropped, or torn at a crash. |
| **Torn write** | A pending write that partially reached the disk at a crash (section 9.2). |
| **Ack** | The database telling the caller that a `put` succeeded. Recorded as an `ack` event. |
| **WAL** | The log file named `wal` (section 9.3). |
| **Snapshot** | The file named `snapshot` holding the full key-value state at a checkpoint (section 9.4). |
| **Checkpoint** | Operation that writes a snapshot and then empties the WAL. |
| **Op** | One workload step: a `put` or a `checkpoint`. |
| **Disk op** | One call to the fake disk: `write`, `fsync`, `rename`, `fsyncDir`, `truncate`. |
| **diskSeq** | 0-based counter of disk ops within one `execute` call. |
| **Trace** | Explicit, complete description of one run (section 7). Version 1 has one crash; version 2 has ordered crash/recovery cycles. No randomness is used when executing it. |
| **Seed** | An integer that the generator turns into a Trace. |
| **Signature** | One of the closed set of failure names (section 7). |
| **Shrinking** | Editing a failing Trace to make it smaller while it still fails with the same signature. |
| **Half 1 / Half 2** | The two ownership areas (section 4). |
| **Bug flag** | A boolean that turns on one planted bug. All flags false = the correct ("fixed") database. |

---

## 3. Scope

**In scope:** fake disk, WAL key-value database with 6 switchable bugs, checker, trace versions 1 and 2, seeded generator, runner, shrinker, stats, CLI (`--demo`), tests, README, demo video. Version 2 traces support repeated crash/recovery cycles and crashes during recovery.
**Out of scope for now:** concurrency, real file I/O, network, bit rot, directories, permissions.

---

## 4. Architecture and ownership

Two halves, connected by exactly one function and one set of types.

```
Half 2 (Test Machinery)                       Half 1 (System Under Test)
seed -> generateTrace -> Trace --execute(trace, bugs)--> events + result
                         ^ shrink / runner / CLI call it     ^ disk + database + checker
```

- **Half 1, System Under Test:** `disk.ts`, `wal-format.ts`, `kv.ts`, `checker.ts`, `execute.ts`.
- **Half 2, Test Machinery:** `prng.ts`, `generator.ts`, `runner.ts`, `shrink.ts`, `stats.ts`, `cli.ts`.
- **Shared / contract-owned:** `src/types.ts`, `docs/*`, `package.json`, `tsconfig.json`, `vitest.config.ts`, `biome.json`, `.gitattributes`, `.github/workflows/ci.yml`.

Half 2 MUST call Half 1 only through `execute()` (section 8). Half 1 MUST NOT import anything from Half 2's files.

Who owns which half: Hrithik owns Half 2; the teammate owns Half 1 (D-014). Details in `docs/work-distribution.md`.

**Repository:** https://github.com/Hrithik-Vish/CrashLab (private for now, public later).

---

## 5. Tech stack and conventions

| Item | Decision |
|---|---|
| Language | TypeScript (strict mode); `typescript` (dev dependency) |
| Node type definitions | `@types/node` (dev dependency) |
| Runtime | Node.js **24 LTS** recommended, **minimum 22.12** (needed for `zlib.crc32`). `package.json` `engines` MUST say `"node": ">=22.12"`. |
| Module format | ESM (`"type": "module"`), `moduleResolution: "NodeNext"`; relative imports MUST include the `.js` extension (e.g. `import { x } from "./types.js"`). |
| Run TS | `tsx` (e.g. `npx tsx src/cli.ts --demo`). No build step required. |
| Tests | `vitest`; coverage with `@vitest/coverage-v8` |
| Mutation testing | `@stryker-mutator/core` and `@stryker-mutator/vitest-runner` |
| Property-based tests | `fast-check` (dev dependency). Used ONLY under `test/`; MUST NOT be imported from `src/`. It does NOT replace the custom shrinker in `src/shrink.ts`. |
| CLI parsing | `commander` |
| Terminal colors | `picocolors` |
| Lint and format | `@biomejs/biome` (dev dependency), configured in `biome.json`: 2-space indent, double quotes, semicolons, `noExplicitAny` and `noDefaultExport` as errors. |
| Checks | `package.json` scripts: `lint` (`biome check .`), `typecheck` (`tsc --noEmit`), `test` (`vitest run`), `coverage`, `mutation`, `verify`, and `check` which runs typecheck, lint, and test. |
| Line endings | LF in the repository and in every checkout, on Windows and Linux (`.gitattributes`; `biome.json` `lineEnding: "lf"`). |
| CI | GitHub Actions workflow `.github/workflows/ci.yml` runs `npm run check` and `npm run build --prefix web` on every push and pull request, on Node 24. |
| CRC32 | `import { crc32 } from "node:zlib"` (built in) |
| Random | `mulberry32` from `src/prng.ts` (section 10). |
| Package manager | npm; `package-lock.json` MUST be committed. |
| Tooling versions | Pin `@vitest/coverage-v8` to `2.1.9` (matching locked Vitest); pin `@stryker-mutator/core` and `@stryker-mutator/vitest-runner` to `10.2.0`. |
| Forbidden dependencies | Any library not listed above, unless added through a contract change (section 0.4). |
| Forbidden inside the simulation | `Math.random()`, `Date.now()`, `new Date()`, `performance.now()`, `node:fs`, `process.env`, network. (Timing is allowed ONLY in `stats.ts` and `cli.ts`.) |
| Style | 2-space indent, double quotes, semicolons, no `any`, no default exports (enforced by Biome). |
| File names | lowercase, kebab-case (`wal-format.ts`). |

### 5.2 Reproducible verification reports

- `npm run coverage` reports line and branch coverage for `src/` and `server/`.
- `npm run mutation` runs Stryker against `src/`, reports the mutation score, and lists surviving mutants. Meaningful survivors MUST be covered by tests; source files MUST NOT be excluded to increase the score.
- `npm run verify` runs `scripts/verify.ts` and writes `docs/RESULTS.md`. It reports: fixed-store failures in 100,000 v1 seeded traces and 10,000 v2 seeded traces; exhaustive fixed-store case and failure counts for v1 seeds 1-1000 with up to 6 ops; separate v1 and v2 bug rates over 10,000 seeds per version, first failing seed, and minimized trace; v2 recovery-crash and WAL-repair coverage; and whether v1 and v2 event logs match across two runs of 1,000 seeds per version.
- `docs/RESULTS.md` MUST include the command, Node version, and commit hash for each run. Timings MUST be kept separate from deterministic results.
- README measurements MUST be sourced from `docs/RESULTS.md`. Describe passing searches as "no failures found in N cases"; do not claim they prove correctness.

### 5.1 Folder layout (fixed)

```
CrashLab/                (repository root)
  package.json  tsconfig.json  vitest.config.ts  biome.json  stryker.config.json  .gitattributes
  .github/workflows/ci.yml
  docs/
    contract.md  work-distribution.md  AI_INSTRUCTIONS.md  RESULTS.md
    architecture.md  bugs-and-invariants.md  cli-and-api.md
    testing-and-verification.md  web-and-deployment.md  audit.md
  src/
    types.ts                  shared, copy of section 7
    disk.ts                   Half 1
    wal-format.ts             Half 1
    kv.ts                     Half 1
    checker.ts                Half 1
    execute.ts                Half 1
    prng.ts                   Half 2
    generator.ts              Half 2
    runner.ts                 Half 2
    shrink.ts                 Half 2
    stats.ts                  Half 2
    recovery-crash-counts.ts  Half 2
    cli.ts                    Half 2
    story.ts                  Half 2
  server/
    index.ts  worker.ts  precompute.ts  generated/stats.json
  web/
    package.json  tsconfig.json  vite.config.ts  index.html  src/  test/
  demo/
    trace.json                bundled demo trace
  test/
    half1/                    Half 1 tests
    half2/                    Half 2 tests
    helpers/                  shared test helpers, e.g. fast-check arbitraries (owner: Half 2)
    fixtures/                 saved compatibility event logs
    server/                   HTTP API server tests
  fixtures/                   hand-written traces for bugs 1-5 (Half 1), format in section 11.3
  scripts/
    verify.ts
    generate-v1-compat-baseline.ts
  out/                        generated files (git-ignored)
  README.md                   shared
```

---

## 6. Naming (closed lists)

- **Bug flag names** (exactly these, camelCase): `ackBeforeFsync`, `noCrcCheck`, `truncateBeforeSnapshotDurable`, `noDirFsyncAfterRename`, `snapshotInPlace`, `noWalTailRepair`.
- **File names on the fake disk** (exactly these four): `wal`, `snapshot`, `snapshot.tmp`, `wal.tmp`.
- **Failure signatures** (exactly these five): `ACKED_KEY_LOST`, `STALE_VALUE`, `CORRUPT_VALUE`, `PHANTOM_KEY`, `RECOVERY_CRASHED`.
- **Event types** (exactly these eight): `write`, `fsync`, `rename`, `fsyncDir`, `truncate`, `ack`, `crash`, `recover`.

Adding to any closed list requires a contract change.

---

## 7. Data contract (`src/types.ts`)

`src/types.ts` MUST be an exact copy of the code block below (comments may be kept). Both halves import from it. Nobody edits `types.ts` without first changing this section.

```ts
// ===== Names =====
export type FileName = "wal" | "snapshot" | "snapshot.tmp" | "wal.tmp";

// ===== Workload =====
// key:   1-64 chars, printable ASCII (0x20-0x7E)
// value: 1-64 chars, printable ASCII (0x20-0x7E)
export type Op =
  | { type: "put"; key: string; value: string }
  | { type: "checkpoint" };

// ===== Crash description =====
export type CrashKeep = "all" | "none" | "torn";

export interface CrashDecision {
  keep: CrashKeep;
  tornBytes?: number; // used only when keep === "torn" and the pending op is a write
}

// ===== Trace: the complete, explicit description of one run =====
export interface TraceV1 {
  traceVersion: 1;
  seed: number | null;           // seed that generated it; null if hand-written
  ops: Op[];
  crashBeforeDiskOp: number;     // integer >= 0 (section 8.2)
  crashDecisions: CrashDecision[]; // index i applies to the i-th pending op at crash time
}

// One cycle runs ops, crashes once, then recovers. Recovery interruptions
// restart recovery from the durable disk state before the next cycle begins.
export interface RecoveryCrash {
  crashBeforeDiskOp: number;
  crashDecisions: CrashDecision[];
}

export interface TraceCycle {
  ops: Op[];
  crashBeforeDiskOp: number;
  crashDecisions: CrashDecision[];
  recoveryCrashes: RecoveryCrash[];
}

export interface TraceV2 {
  traceVersion: 2;
  seed: number | null;
  // At least one cycle; later cycles start after the previous successful recovery.
  cycles: TraceCycle[];
}

export type Trace = TraceV1 | TraceV2;

// ===== Bugs (true = bug is ACTIVE; all false = correct database) =====
export interface BugFlags {
  ackBeforeFsync: boolean;
  noCrcCheck: boolean;
  truncateBeforeSnapshotDurable: boolean;
  noDirFsyncAfterRename: boolean;
  snapshotInPlace: boolean;
  noWalTailRepair: boolean;
}

// ===== Failures =====
export type FailureSignature =
  | "ACKED_KEY_LOST"
  | "STALE_VALUE"
  | "CORRUPT_VALUE"
  | "PHANTOM_KEY"
  | "RECOVERY_CRASHED";

export type Result =
  | { passed: true }
  | {
      passed: false;
      signature: FailureSignature;
      key: string | null;   // offending key; null for RECOVERY_CRASHED
      message: string;      // human-readable; NOT used for logic
    };

// ===== Events (the log the UI will replay) =====
export interface CrashOutcome {
  pendingIndex: number;
  kind: "write" | "truncate" | "rename";
  target: string;                  // file name, or "from->to" for rename
  applied: "all" | "none" | "torn";
  bytesKept?: number;              // present on EVERY write outcome, omitted for truncate/rename
  bytesTotal?: number;             // present on EVERY write outcome, omitted for truncate/rename
}

interface EventBase {
  i: number;                // 0-based index over ALL events in this run, no gaps
  opIndex: number | null;   // index in flattened workload ops; null for crash/recover
}

export type Event =
  | (EventBase & { type: "write"; diskSeq: number; file: FileName; bytesHex: string })
  | (EventBase & { type: "fsync"; diskSeq: number; file: FileName })
  | (EventBase & { type: "rename"; diskSeq: number; from: FileName; to: FileName })
  | (EventBase & { type: "fsyncDir"; diskSeq: number })
  | (EventBase & { type: "truncate"; diskSeq: number; file: FileName })
  | (EventBase & { type: "ack"; key: string; value: string })
  | (EventBase & { type: "crash"; outcomes: CrashOutcome[] })
  | (EventBase & { type: "recover"; ok: boolean; error?: string; state?: Record<string, string> });

// ===== execute() output =====
export interface ExecuteOutput {
  events: Event[];
  result: Result;
  crashedMidWorkload: boolean; // true if a workload op, not recovery, was interrupted
}

// ===== Saved file for the UI / demo (section 11) =====
export interface TraceFile {
  fileVersion: 1;
  bugs: BugFlags;
  seed: number | null;
  original: Trace;
  minimal: Trace | null;     // null if shrinking was not run
  events: Event[];           // events of `minimal` if present, else of `original`
  result: Result;            // result of that same run
  stats: {
    seedsTried: number;
    shrinkExecutions: number;
    originalOps: number;     // total workload ops across cycles
    minimalOps: number | null;
  };
}
```

---

## 8. Function contracts

### 8.1 The boundary function (Half 1 implements, Half 2 calls)

```ts
// src/execute.ts
export function execute(trace: Trace, bugs: BugFlags): ExecuteOutput;
```

- MUST be **pure and deterministic**: same `(trace, bugs)` always gives deep-equal output. No global state; every call builds a fresh disk and database.
- MUST NOT throw for a Trace that satisfies section 7. Errors inside the simulated database (e.g. recovery failing) are reported as `RECOVERY_CRASHED`, not thrown. Planned version 2 recovery interruptions are not errors.
- MUST NOT mutate its arguments.
- If the Trace violates section 7 (e.g. negative `crashBeforeDiskOp`, key longer than 64, empty `ops` is allowed), `execute` MUST throw `new Error("INVALID_TRACE: <reason>")`.
- Should run in well under 5 ms for a 200-op trace (target, not binding).

### 8.2 What `execute` does (exact order)

1. Create a fresh `FakeDisk` and a fresh `KvStore(bugs)`.
2. For each op in `trace.ops`, in order, run it (sections 9.5, 9.6). Before **every** disk op, check: *if `diskSeq === trace.crashBeforeDiskOp`, stop the workload immediately (the disk op does NOT run).* Set `crashedMidWorkload = true`.
3. If all ops finish without the crash firing (`crashBeforeDiskOp` >= total disk ops), the crash happens after the last op. `crashedMidWorkload = false`.
4. Crash: call `disk.crash(trace.crashDecisions)` (section 9.2), emit one `crash` event.
5. Recover: build a new `KvStore` from the **durable** disk state (section 9.7), emit one `recover` event. If recovery throws, `ok: false` and `error` is the error message.
6. Run the checker (section 9.8) and return `{ events, result, crashedMidWorkload }`.

Version 1 has exactly **one crash per run** and **no crash during recovery**, preserving its original execution order. Because the crash check happens *before* a disk op, a crash can fall between any two disk ops, including between an `ack` and the following `fsync`.

Version 1 compatibility: every v1 trace MUST have events identical to the pre-v1.5.0 implementation through and including its first `crash` event. If recovery finds no invalid WAL tail, its entire event log MUST be identical. If recovery finds an invalid tail and `noWalTailRepair` is false, only the repair events and their effect on later event/disk sequence numbers may differ; pass/fail, failure signature, and recovered state MUST match the pre-v1.5.0 implementation. With `noWalTailRepair` true, v1 event logs MUST match the pre-v1.5.0 implementation exactly. `crashedMidWorkload` is derived from workload execution only; repair disk operations MUST NOT affect it.

### 8.2.1 Version 2 execution

Version 2 is an ordered list of cycles. The first cycle starts with a fresh disk and store. Each cycle runs its `ops` in order, checking `crashBeforeDiskOp` relative to the disk ops issued by those ops (including the boundary after the last op). At the selected boundary, stop the current op if unfinished, resolve pending disk operations using that cycle's `crashDecisions`, and emit a `crash` event. Then recover.

Each entry in `recoveryCrashes` plans an interruption of one recovery attempt. Its `crashBeforeDiskOp` is relative to disk ops issued by that attempt. If that boundary is reached, resolve pending operations with its `crashDecisions`, emit a `crash` event, discard recovery's in-memory state, and restart recovery from durable state. If recovery completes before the planned boundary is reached, the plan does not fire: keep that attempt's result, emit its `recover` event, and ignore all remaining recovery-crash entries for that cycle. An unplanned recovery error also ends the attempt and ignores remaining entries. A planned boundary equal to the number of disk ops issued is the boundary after the final op and is reached. Planned interruptions are not recovery errors and do not by themselves produce `RECOVERY_CRASHED`. Execution is deterministic because firing depends only on the disk ops actually issued.

After recovery succeeds, emit `recover` with the recovered state and begin the next cycle using the recovered durable disk. The final cycle also ends with a successful recovery. `diskSeq` remains a single increasing counter for the entire `execute` call. `opIndex` is the index in the flattened sequence of all cycle ops. A recovery attempt interrupted by a planned crash emits no `recover` event; only successful recoveries and unplanned recovery errors do.

For version 2, `crashedMidWorkload` is true if a cycle's crash interrupts an unfinished workload op. A crash at the boundary after all that cycle's ops, or a crash during recovery, does not set it. It is the OR of this condition across all cycles.

### 8.3 Half 2 public APIs

```ts
// src/prng.ts
export function mulberry32(seed: number): () => number; // section 10

// src/generator.ts
export type TraceVersionMode = "mixed" | "v1" | "v2";
export interface GenConfig {
  maxOps: number;
  checkpointProbability: number;
  versionMode: TraceVersionMode;
}
export const DEFAULT_GEN_CONFIG: GenConfig; // maxOps: 200, checkpointProbability: 0.1, versionMode: "mixed"
export function generateTrace(seed: number, config?: Partial<GenConfig>): Trace;
// Same (seed, config) MUST give the same Trace. Result MUST satisfy section 7.
// "v1" preserves the pre-v1.6.0 generator's seeded v1 traces. "v2" always returns
// a v2 trace; "mixed" selects v1/v2 using only mulberry32. Forced v2 requires maxOps >= 2.

V1 mode reproduces the pre-v1.6.0 generator output for the same seed and generation settings. Mixed mode selects v2 with probability 1/2 using the first `mulberry32` draw; if `maxOps < 2`, mixed mode selects v1. Forced modes do not consume a version-selection draw.

For v2 generation, choose an integer total-op count uniformly from `max(2, ceil(maxOps / 2))` through `maxOps`. Choose 2 through `min(6, total-op count)` cycles uniformly, assign one op to each cycle, then distribute remaining ops by uniform random selection of a cycle. Each op is a checkpoint with probability `checkpointProbability`; otherwise it is a put with a uniformly selected key in `k0` through `k7` and a trace-wide increasing value. Each cycle receives 0 through 3 recovery-crash plans uniformly. If a cycle has at least one recovery-crash plan and at least one put, choose one of its puts uniformly and place the workload crash immediately before that put's `fsync`, after its WAL write. Force workload crash decision 0 to `torn` with a torn length uniformly selected from 1 through 20 bytes, creating a repair path under the fixed store. While repair remains pending, choose each recovery-crash boundary uniformly from 0 through 5. At boundary 4, force recovery crash decision 0 to `none` so the pending rename is discarded and the torn WAL remains for a later recovery attempt. After boundary 5 completes repair, set all remaining recovery-crash boundaries in that cycle to 0, the end boundary of the next zero-disk-op recovery. If a cycle has recovery-crash plans but no put, set all their boundaries to 0, which is reached at the end of recovery with no repair operations. In all other cycles, choose the workload crash boundary uniformly from 0 through the maximum disk-op count for that cycle (2 per put, 7 per checkpoint).

Workload and recovery crash-decision arrays are initially assigned a uniformly chosen length from 0 through 8. Each unconstrained decision uniformly selects `all`, `none`, or `torn`; a torn length is uniformly selected from 1 through 20 bytes. A forced decision at index 0 extends an empty array to length 1. Recovery crash plans generated this way MUST be reachable under the fixed store. Hand-written traces may still contain unreachable plans; section 8.2.1 defines their behavior.

// src/runner.ts
export interface FailureFound { seed: number; trace: Trace; output: ExecuteOutput; }
export function findFailure(
  bugs: BugFlags, firstSeed: number, seedCount: number, config?: Partial<GenConfig>
): { failure: FailureFound | null; seedsTried: number };
export interface ExhaustiveFailure { trace: Trace; output: ExecuteOutput; }
export interface ExhaustiveResult {
  crashPoints: number; cases: number; failure: ExhaustiveFailure | null;
}
export function enumerateCrashes(trace: TraceV1, bugs: BugFlags): ExhaustiveResult;
// Version 1 only. Requires 1-6 ops. Covers every disk-op boundary, including after the final op,
// and every all/none choice plus every legal torn prefix for each pending write.

// src/shrink.ts
export interface ShrinkResult { trace: Trace; executions: number; }
export function shrink(
  trace: Trace, bugs: BugFlags, signature: FailureSignature, maxExecutions?: number // default 5000
): ShrinkResult;
// The returned trace MUST still fail with the SAME signature (key may differ).
// MUST terminate within maxExecutions calls to execute().
// For v2 traces, the shrinker MUST remove recovery-crash entries that do not fire.
```

Deleting ops renumbers disk ops, so a `crashBeforeDiskOp` that was valid before a deletion may point at a different moment afterward. `shrink` SHOULD re-map crash points after each deletion (for example using `opIndex` and `diskSeq` from the events of the failing run). It MUST preserve the trace version and the same failure signature. Correctness does not depend on the re-mapping: a change is kept only if `execute` still fails with the same signature.

### 8.4 Half 1 module-level behavior

Internal class and method names of `disk.ts`, `kv.ts`, `checker.ts` are owned by Half 1 and are NOT part of this contract. Their **behavior** is (section 9).

---

## 9. Behavioral rules (exact)

### 9.1 Fake disk state

- `durable`: map from `FileName` to bytes. A file not in the map does not exist.
- `pending`: ordered list (issue order) of pending ops, each one of:
  - `{kind:"write", file, bytes}`
  - `{kind:"truncate", file}`
  - `{kind:"rename", from, to}`
- Primitive effects on `durable`:
  - **applyWrite(file, bytes):** `durable[file] = (durable[file] or empty) + bytes`. Creates the file if missing.
  - **applyTruncate(file):** `durable[file] = empty`. Creates the file if missing.
  - **applyRename(from, to):** if `durable[from]` exists: `durable[to] = durable[from]` (replacing any existing `to`), then delete `from`. Otherwise no-op.

### 9.2 Disk operations

| Call | Effect | Event emitted |
|---|---|---|
| `write(file, bytes)` | Append `{write}` to `pending`. | `write` |
| `truncate(file)` | Append `{truncate}` to `pending`. | `truncate` |
| `rename(from, to)` | Append `{rename}` to `pending`. | `rename` |
| `fsync(file)` | In issue order, apply every pending `write`/`truncate` whose `file` equals the argument to `durable`, and remove them from `pending`. Pending renames are NOT affected. | `fsync` |
| `fsyncDir()` | In issue order, apply every pending `rename` to `durable`, and remove them from `pending`. | `fsyncDir` |
| `crash(decisions)` | Resolve the pending list as below, then clear `pending`. | `crash` |

Only the five disk calls `write`, `truncate`, `rename`, `fsync` and `fsyncDir` are **disk ops**. Each increments `diskSeq` (0-based, one counter shared by all five) and emits its event carrying that `diskSeq`. `crash` is NOT a disk op: it is not counted and its event has no `diskSeq`. `ack` and `recover` events also have no `diskSeq`.

**Crash resolution.** Go through `pending` in issue order. For the pending op at index `i`, let `d = decisions[i]`; if `d` is undefined use `{keep:"none"}`. Entries of `decisions` beyond the pending length are ignored.

- `keep: "all"` → apply the op fully (outcome `applied:"all"`; for a write, `bytesKept = bytesTotal = L`).
- `keep: "none"` → skip it (outcome `applied:"none"`; for a write, `bytesKept = 0` and `bytesTotal = L`).

Every write outcome MUST include both `bytesKept` and `bytesTotal`. Truncate and rename outcomes MUST omit both.
- `keep: "torn"`:
  - For a **write** of length `L`: if `L < 2`, treat as `"none"`. Otherwise let `k = min(max(d.tornBytes ?? 1, 1), L - 1)`. Apply a write of exactly `L` bytes whose **first `k` bytes are the original bytes and whose remaining `L - k` bytes are `0x00`** (the file grows by `L`, the tail was never really written). Outcome `applied:"torn"`, `bytesKept:k`, `bytesTotal:L`.
  - For a **truncate or rename:** treat as `"none"`.

Applied ops use the primitives in section 9.1, in issue order. Because each pending op is decided independently, the model covers dropped writes, reordered survival, and torn writes.

### 9.3 WAL record format (file `wal`)

One record per `put`:

```
[payloadLen u32 LE][crc u32 LE][payload]
payload = [keyLen u16 LE][key bytes (UTF-8)][value bytes (UTF-8)]
payloadLen = 2 + keyLen + valueLen
crc = crc32(payload)            // node:zlib crc32, unsigned 32-bit
```

Header is 8 bytes. A record is `8 + payloadLen` bytes. Written with ONE `disk.write` call per record.

### 9.4 Snapshot format (file `snapshot`)

```
[bodyLen u32 LE][crc u32 LE][count u32 LE][body]
body  = entries sorted by key ascending (byte order); each entry =
        [keyLen u16 LE][key bytes][valueLen u32 LE][value bytes]
crc   = crc32(body)
```

Header is 12 bytes. A snapshot is **valid** iff: file length is >= 12, length === 12 + bodyLen, `crc32(body) === crc`, and the body parses into exactly `count` entries consuming exactly `bodyLen` bytes. A missing `snapshot` file means "no snapshot", which is valid. An existing but invalid file is an error (section 9.7).

### 9.5 `put(key, value)` (correct version)

1. `disk.write("wal", record)`.
2. `disk.fsync("wal")`.
3. Update the in-memory map.
4. Emit `ack` event.

**With `ackBeforeFsync`:** order becomes write, map update, **ack**, then `fsync`.

### 9.6 `checkpoint` (correct version)

1. `disk.truncate("snapshot.tmp")`
2. `disk.write("snapshot.tmp", snapshotBytes)` (full in-memory map, format 9.4)
3. `disk.fsync("snapshot.tmp")`
4. `disk.rename("snapshot.tmp", "snapshot")`
5. `disk.fsyncDir()`
6. `disk.truncate("wal")`
7. `disk.fsync("wal")`

A checkpoint emits no `ack` event and does not change the logical key-value state.

**Bug variants:**

- `truncateBeforeSnapshotDurable`: steps 6 and 7 run **first**, then steps 1 to 5.
- `noDirFsyncAfterRename`: step 5 is skipped.
- `snapshotInPlace`: steps 1 to 5 are replaced by `truncate("snapshot")`, `write("snapshot", snapshotBytes)`, `fsync("snapshot")` (no tmp file, no rename); steps 6 and 7 follow.

If several flags are true, apply all their variants (they do not conflict except `truncateBeforeSnapshotDurable` + `snapshotInPlace`, where the order is: steps 6, 7, then the in-place steps).

### 9.7 Recovery (correct version)

Reads **only** the durable disk state.

1. **Snapshot.** If `snapshot` exists: if invalid (9.4), throw `Error("INVALID_SNAPSHOT")`. Else load its entries into the map.
2. **WAL replay.** Let `wal` = durable `wal` (empty if missing). Start at offset 0 and loop:
   a. If fewer than 8 bytes remain: stop.
   b. Read `payloadLen`, `crc`. If fewer than `8 + payloadLen` bytes remain: stop.
   c. If `crc32(payload) !== crc`: stop.
   d. Read `keyLen`. If `2 + keyLen > payloadLen`: stop.
   e. Decode key and value as UTF-8 (non-fatal decoding; invalid bytes become U+FFFD). Set `map[key] = value`. Advance by `8 + payloadLen`.
3. If WAL replay stopped because the remaining WAL bytes are not a complete, CRC-valid record (including an invalid key-length field), remember the offset of the last complete valid record as `validLength`. A fully consumed WAL has no invalid tail.
4. If there is an invalid tail and `noWalTailRepair` is false, durably replace `wal` with the bytes `[0, validLength)` in this exact order:
   a. `disk.truncate("wal.tmp")`.
   b. `disk.write("wal.tmp", validPrefixBytes)` in one write.
   c. `disk.fsync("wal.tmp")`.
   d. `disk.rename("wal.tmp", "wal")`.
   e. `disk.fsyncDir()`.
   Recovery MUST NOT return successfully until step e completes. The repair MUST preserve all bytes in the valid prefix and MUST NOT write or remove `wal` before step d. `noDirFsyncAfterRename` does not suppress step e; that bug applies only to checkpoint renames.
5. Return the map.

**With `noCrcCheck`:** step 2c is skipped (everything else is unchanged).

**With `noWalTailRepair`:** an invalid tail is ignored for replay exactly as before this contract version, but `wal` is left untouched and no repair disk operations or events are emitted.

`snapshot.tmp` and `wal.tmp` are ignored by recovery. A pre-existing `wal.tmp` is truncated and reused only when an invalid WAL tail requires repair.

**Crash safety of repair.** The original `wal` remains durable until the rename. Before that rename, crashes can leave any prefix/tear of `wal.tmp` but cannot damage `wal`; retrying recovery truncates and rewrites `wal.tmp`. At the rename, the fake disk applies either the complete old `wal` or the complete valid-prefix replacement, never a partial rename. Crashes before `fsyncDir` may therefore retain either version; both replay to the same map. Recovery always retries from durable state after an interruption. This ordering MUST NOT lose any complete valid WAL record at any modeled crash boundary.

### 9.8 Checker

Inputs (all derived inside `execute`):

- `acked`: list of `(key, value)` from `ack` events, in order. `lastAcked[key]` = the value of the latest ack for that key.
- `startedPuts`: every put whose processing **began** (including the one in flight at the crash). `startedKeys` = their keys; `startedValues[key]` = set of their values.
- `inFlight`: the put that began but emitted no `ack` because the crash fired during it; otherwise none.
- `recovered`: the map from a successful recovery, or an unplanned recovery error.

Rules, evaluated in this order; **the first that fires is the result**. Within one rule, choose the lexicographically smallest key.

1. Recovery threw → `RECOVERY_CRASHED` (`key: null`).
2. A recovered key not in `startedKeys` → `PHANTOM_KEY`.
3. A recovered `(key, v)` with `v` not in `startedValues[key]` → `CORRUPT_VALUE`.
4. A recovered `(key, v)` with `v !== lastAcked[key]` and not equal to the in-flight put's value for that key → `STALE_VALUE`. For version 2, a value already present for that key in the previous successful recovery is also allowed if no put for that key has been acknowledged since that recovery.
5. A key in `lastAcked` missing from `recovered` → `ACKED_KEY_LOST`.
6. Otherwise `{ passed: true }`.

For version 1, apply these rules exactly once, preserving the original verdict.

For version 2, apply these rules after every successful recovery using the puts/acks seen up to that point and the put interrupted by that cycle's crash. Then compare each successful recovery with the previous successful recovery. A previously present key MUST remain present with the same value unless the current value is one written by a put for that key that began since the previous successful recovery. A previously absent key may appear only with a value written by a put for that key that began since the previous successful recovery. A value from an unacked put may first appear at a recovery; once observed, it is subject to this same continuity rule. This continuity check follows rules 1 to 6 and uses `STALE_VALUE` for a changed or missing previously observed value; within a rule, choose the lexicographically smallest key.

Only the `signature` is used by Half 2 for logic; `message` is for humans.

---

## 10. Determinism and PRNG

- Randomness exists ONLY in `generator.ts` (via `mulberry32`). `execute` and everything it calls is random-free.
- `mulberry32` MUST be exactly:

```ts
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
```

- Generator defaults: keys `"k0"`..`"k7"`; values `"v" + counter` (unique per trace); 10% checkpoints. In `"mixed"` mode, the version is selected pseudorandomly with `mulberry32`; `"v1"` mode MUST reproduce the pre-v1.6.0 generator's v1 trace for the same seed/config, and `"v2"` mode MUST always return v2. A v2 trace has a seeded-random number of cycles (2-6, bounded by `maxOps`) and seeded-random valid operations. V2 workload and recovery crash placement, including the conditional repair path needed for reachable recovery plans, is specified in section 8.3. Crash decisions use seeded-random `all`/`none`/`torn` outcomes and torn lengths in `[1, 20]`, subject to section 8.3's forced entries. Each cycle may have a seeded-random number of recovery-crash plans. Generated recovery-crash plans MUST be reachable under the fixed store; hand-written unreachable plans follow section 8.2.1. Randomness MUST be from `mulberry32`; seed-specific hand-targeted trace overrides MUST NOT be used. The generator MUST produce cases capable of exposing a torn WAL tail followed by a later acknowledged put.
- Tuning goal (not binding): bug `ackBeforeFsync` should fail on about 10 to 30 percent of seeds; bugs 3 to 5 may be rarer.

---

## 11. File formats

### 11.1 `out/trace.json`

A `TraceFile` (section 7), pretty-printed JSON with 2-space indent, UTF-8. Written by the CLI. The future UI reads only this file.

The `fileVersion` remains 1. Already-saved TraceFiles MUST continue to load and display using their stored `events`; a viewer MUST NOT need to execute the stored trace to display it. V1 `original` and `minimal` traces remain valid. When an older TraceFile has only the five pre-v1.5.0 bug flags, its missing `noWalTailRepair` value is treated as false for display and execution.

### 11.2 Hand-written trace example (also fixture `fixtures/bug1-ack-before-fsync.json`)

```json
{
  "traceVersion": 1,
  "seed": null,
  "ops": [
    { "type": "put", "key": "k0", "value": "v1" },
    { "type": "put", "key": "k1", "value": "v2" }
  ],
  "crashBeforeDiskOp": 1,
  "crashDecisions": []
}
```

Expected:

- With `ackBeforeFsync: true` (others false): `passed:false`, `signature:"ACKED_KEY_LOST"`, `key:"k0"`.
- With all flags false: `passed:true`.

Why (buggy run): disk op 0 is the `write` of record 1; then the bug acks `k0=v1`; the crash fires before disk op 1 (the `fsync`); the pending write is dropped (no decision given means "none"); recovery sees an empty WAL; an acked key is lost.

Events of the buggy run (`bytesHex` is elided here as `...`; real runs contain the full hex of the record per 9.3, which is 14 bytes, i.e. 28 hex characters):

```json
[
  { "i": 0, "opIndex": 0, "type": "write", "diskSeq": 0, "file": "wal", "bytesHex": "..." },
  { "i": 1, "opIndex": 0, "type": "ack", "key": "k0", "value": "v1" },
  { "i": 2, "opIndex": null, "type": "crash", "outcomes": [
      { "pendingIndex": 0, "kind": "write", "target": "wal", "applied": "none", "bytesKept": 0, "bytesTotal": 14 }
  ] },
  { "i": 3, "opIndex": null, "type": "recover", "ok": true, "state": {} }
]
```

### 11.3 Fixtures

`fixtures/<name>.json` contains `{ "bugs": BugFlags, "trace": Trace, "expect": Result-like }` where `expect` is `{ "passed": true }` or `{ "passed": false, "signature": "...", "key": "..." | null }`. Half 1 owns fixtures; Half 2 MAY read them.

`test/fixtures/v1-compat-4418.json` contains a bounded corpus of v1 traces, bug flags, and complete expected `events` and `result` values generated by the code at commit `4418e383`. It MUST include the exact generating command and source commit in its metadata. Generate it with `npx tsx scripts/generate-v1-compat-baseline.ts --source <worktree-at-4418e383> --out test/fixtures/v1-compat-4418.json`. The test compares events through the first crash, verdict/signature/recovered state, and exact full logs for `noWalTailRepair: true`.

### 11.4 `out/stats.json`

Written by `--stats` to `out/stats.json` (`--out` does not affect it), pretty-printed JSON with 2-space indent, UTF-8. Version 2 keeps the v1 and v2 cohorts separate:

```json
{
  "statsVersion": 2,
  "full": false,
  "maxOps": 200,
  "versions": {
    "v1": { "seeds": 10000, "bugs": [] },
    "v2": { "seeds": 10000, "bugs": [] }
  },
  "v2Coverage": {
    "tracesWithPlannedRecoveryCrash": 0,
    "tracesWithFiredRecoveryCrash": {
      "fixed": 0, "ackBeforeFsync": 0, "noCrcCheck": 0,
      "truncateBeforeSnapshotDurable": 0, "noDirFsyncAfterRename": 0,
      "snapshotInPlace": 0, "noWalTailRepair": 0
    },
    "tracesReachingWalRepair": {
      "fixed": 0, "ackBeforeFsync": 0, "noCrcCheck": 0,
      "truncateBeforeSnapshotDurable": 0, "noDirFsyncAfterRename": 0,
      "snapshotInPlace": 0, "noWalTailRepair": 0
    },
    "recoveryCrashesByBoundary": [
      {
        "boundary": 0, "planned": 0,
        "firedByMode": {
          "fixed": 0, "ackBeforeFsync": 0, "noCrcCheck": 0,
          "truncateBeforeSnapshotDurable": 0, "noDirFsyncAfterRename": 0,
          "snapshotInPlace": 0, "noWalTailRepair": 0
        }
      },
      {
        "boundary": 1, "planned": 0,
        "firedByMode": {
          "fixed": 0, "ackBeforeFsync": 0, "noCrcCheck": 0,
          "truncateBeforeSnapshotDurable": 0, "noDirFsyncAfterRename": 0,
          "snapshotInPlace": 0, "noWalTailRepair": 0
        }
      },
      {
        "boundary": 2, "planned": 0,
        "firedByMode": {
          "fixed": 0, "ackBeforeFsync": 0, "noCrcCheck": 0,
          "truncateBeforeSnapshotDurable": 0, "noDirFsyncAfterRename": 0,
          "snapshotInPlace": 0, "noWalTailRepair": 0
        }
      },
      {
        "boundary": 3, "planned": 0,
        "firedByMode": {
          "fixed": 0, "ackBeforeFsync": 0, "noCrcCheck": 0,
          "truncateBeforeSnapshotDurable": 0, "noDirFsyncAfterRename": 0,
          "snapshotInPlace": 0, "noWalTailRepair": 0
        }
      },
      {
        "boundary": 4, "planned": 0,
        "firedByMode": {
          "fixed": 0, "ackBeforeFsync": 0, "noCrcCheck": 0,
          "truncateBeforeSnapshotDurable": 0, "noDirFsyncAfterRename": 0,
          "snapshotInPlace": 0, "noWalTailRepair": 0
        }
      },
      {
        "boundary": 5, "planned": 0,
        "firedByMode": {
          "fixed": 0, "ackBeforeFsync": 0, "noCrcCheck": 0,
          "truncateBeforeSnapshotDurable": 0, "noDirFsyncAfterRename": 0,
          "snapshotInPlace": 0, "noWalTailRepair": 0
        }
      }
    ]
  }
}
```

Both version cohorts start at seed 0 and use the same seed count. V1 uses `versionMode: "v1"` and the v1 generator behavior from before contract 1.6.0; v2 uses `versionMode: "v2"`. Each `bugs` array has one entry per bug flag, in the order of section 6, measured with only that bug on, over its version's cohort:

| Field | Meaning | If no failure |
|---|---|---|
| `bug` | bug flag name | |
| `failingSeeds` | number of failing seeds; `null` without `--full` | `0` with `--full` |
| `failureRate` | `failingSeeds / seeds`, 0 to 1; `null` without `--full` | `0` with `--full` |
| `firstFailingSeed` | first failing seed | `null` |
| `seedsToFirstFailure` | seeds run up to and including that one | `null` |
| `signature` | signature of that first failure | `null` |
| `originalOps`, `minimalOps` | op count of that failure before and after `shrink` | `null` |
| `minimalTrace` | minimized failing trace | `null` |
| `shrinkRatio` | `originalOps / minimalOps` | `null` |
| `shrinkExecutions` | `execute` calls made by `shrink` | `null` |
| `wallTimeMs` | whole milliseconds for this bug's seed runs and shrink | measured |

`tracesWithPlannedRecoveryCrash` counts v2 traces containing at least one planned recovery crash. `tracesWithFiredRecoveryCrash` and `tracesReachingWalRepair` are maps keyed by `"fixed"` and each bug flag name; they count v2 traces whose run in that mode fired at least one recovery crash or issued WAL repair disk ops, respectively. `recoveryCrashesByBoundary` has one row for every boundary 0 through 5. `planned` counts planned entries across the v2 cohort once; `firedByMode` counts actually fired entries when each trace is run once with all flags off (`"fixed"`) and once with each individual bug flag on. A plan fires only when its boundary is reached under that run's actual recovery disk ops. Coverage fields are computed over the full seed cohort even when `full` is false.

`src/stats.ts` exports `collectStats(seedCount: number, config?: Partial<GenConfig>, full?: boolean)`, which returns this object. `full` controls whether all failures are counted for each bug; first-failure and recovery-coverage fields are still reported for the configured cohorts. V1 and v2 use the same seed range but are generated in forced `"v1"` and `"v2"` modes, respectively.

`server/precompute.ts` writes this schema; `GET /api/stats` returns it unchanged. The web Stats screen MUST validate `statsVersion: 2`, show separate v1 and v2 tables, display the v2 planned/fired boundary counts and repair coverage, and make each minimized trace available for inspection.

---

## 12. CLI contract (`src/cli.ts`, Half 2)

Run as `npx tsx src/cli.ts [options]` (and as `crashlab` via `package.json` `bin`). Options (exactly these; `commander`):

| Option | Meaning | Default |
|---|---|---|
| `--demo` | Run the demo flow (below). | off |
| `--fixed` | All bug flags false. | off |
| `--bug <name>` | Turn on exactly one bug flag (name from section 6). | `ackBeforeFsync` for `--demo`; required otherwise unless `--fixed` or `--stats` |
| `--seed <n>` | Run only this seed (no search). | none |
| `--seeds <n>` | How many seeds to try, starting at 0. | 10000 |
| `--ops <n>` | `maxOps` for the generator. | 200 |
| `--out <path>` | Where to write the `TraceFile`. | `out/trace.json` |
| `--stats` | For each bug, run both v1 and v2 cohorts until their first failure (at most `--seeds` each), print separate version tables and v2 recovery coverage, and write `out/stats.json` (section 11.4). | off |
| `--full` | Only with `--stats`: count all failures across both version cohorts. | off |
| `--exhaustive` | Enumerate every crash point and legal pending-operation outcome for a generated version 1 trace of 1-6 ops. Requires `--fixed`, `--seed`, and `--ops` from 1 to 6. | off |

`--exhaustive` cannot be combined with `--demo`, `--bug`, `--stats`, or `--full`. It does not write a TraceFile. It prints `EXHAUSTIVE: <PASS|FAIL> cases=<n> crashPoints=<n>` and then the standard `RESULT:` line. On failure, the result signature is from the first failing combination. `crashPoints` includes the boundary after the final disk operation. Every pending operation is tested with `all`, `none`, and `torn`; writes enumerate every legal torn prefix length from 1 through `L - 1`, while a write shorter than 2 bytes and a torn truncate or rename follow the contract's none behavior. Exhaustive enumeration is version 1 only.

**Demo flow:** find the first failing seed (or use `--seed`), print it, shrink, print "N ops -> M ops", print the failure signature, write the `TraceFile`, print the command to rerun with `--fixed`. With `--demo --fixed --seed <n>`: run that seed with all flags false and print PASS.

**Last line of every run** (machine-readable, exactly this shape; runs that exit 2 print no `RESULT:` line):

```
RESULT: <PASS|FAIL> seed=<n|-> signature=<SIGNATURE|none> originalOps=<n|-> minimalOps=<n|-> executions=<n|->
```

**Exit codes:** `--demo`: 0 if the expected outcome occurred (a failure was found and shrunk with a bug on, or PASS with `--fixed`), else 1. Other runs: 0 if no failure found, 1 if a failure was found. 2 for usage errors.

**Further rules:**

- A run without `--demo` that finds a failure also shrinks it and writes the `TraceFile`. A run that passes writes nothing.
- `--demo --fixed` without `--seed` searches `--seeds` seeds with all flags false; if none fails it prints PASS and exits 0.
- `--stats` ends with `RESULT: PASS seed=- signature=none originalOps=- minimalOps=- executions=-` and exits 0. Here `PASS` only means the stats run finished.
- `executions` is the number of `execute` calls made by `shrink`, or `-` if it did not run.
- On a PASS with `--seed`, `seed` and `originalOps` show that seed and its op count. On a PASS after a search, both are `-`.
- Usage errors (exit 2): `--fixed` with `--bug`; `--stats` with `--demo`, `--fixed`, `--bug` or `--seed`; `--full` without `--stats`; an unknown bug name; `--seeds` or `--ops` below 1; a negative or non-integer number.
- `--exhaustive` requires `--fixed`, `--seed`, and `--ops` in the range 1 to 6; it cannot be combined with `--demo`, `--bug`, `--stats`, or `--full`.
- With both `--seed` and `--seeds`, `--seed` wins and `--seeds` is ignored.

Other output text (banners, colors) is free-form and NOT part of the contract.

---

## 13. Testing contract

**Half 1 MUST have tests proving:**

1. Disk: `fsync` makes only that file's pending writes/truncates durable; `fsyncDir` makes only renames durable; crash `none`/`all`/`torn` behave per 9.2 (including zero-filled torn tail and the `tornBytes` clamping rule).
2. WAL and snapshot encode/decode round-trip; torn and CRC-damaged records stop replay.
3. One fixture per v1 bug flag (`fixtures/bug1`–`bug5`, 5 JSON fixtures) that fails with that flag on and the expected signature, and passes with all flags off. `noWalTailRepair` is covered by the v2 tests in `test/half1/wal-tail-recovery.test.ts` (item 6 & item 9).
4. `execute` is deterministic (run twice, deep-equal) and does not mutate its input.
5. Every checker rule 1 to 6 (section 9.8) fires on a hand-made scenario.
6. WAL-tail repair is tested for every repair disk-op boundary, including torn temp writes; interrupted repair leaves a `wal.tmp` that is safely reused; no repair operations occur when the WAL has no invalid tail; no modeled crash point loses a complete valid WAL prefix.
7. V1 compatibility is tested against saved event logs from commit `4418e383` using `test/fixtures/v1-compat-4418.json`; its metadata records the exact generating command. With `noWalTailRepair: true`, full logs MUST match those saved logs.
8. V2 checks invariants after every successful recovery, permits an unacked put to survive or be lost at its first crash, and rejects later appearance/disappearance of an observed value without a subsequent put changing that key. Test `crashedMidWorkload` to ensure repair events do not change it.
9. A named v2 regression test preserves a later acknowledged put after a torn WAL tail and subsequent crash; this scenario MUST NOT be hard-coded in the generator.

**Half 2 MUST have tests proving:**

1. `generateTrace(seed)` is deterministic and always satisfies section 7; v2 traces exercise multiple crash/recovery cycles and include randomized recovery-crash plans that are reachable under the fixed store. Tests cover each boundary 0 through 5, verify every generated plan fires under the fixed store, and verify planned-versus-fired accounting. Hand-written unreachable plans remain covered under section 8.2.1.
2. `shrink` against the real `execute`: the result still fails with the same signature, has `<=` the original ops, and terminates within `maxExecutions`.
3. `findFailure` with all flags false finds nothing over 2000 seeds (after Checkpoint 1).
4. V1 and v2 statistics use separate forced-version cohorts; the v1 counts remain comparable to the pre-v1.6.0 results.
5. CLI `--demo` exits 0 and prints a valid final `RESULT:` line.

**Property-based tests with `fast-check` (recommended).** Properties to cover, in addition to the example-based tests above:

1. For any valid Trace and any BugFlags, `execute` is deterministic and does not mutate its input (Half 1).
2. For any valid Trace, `execute` with all flags false returns `{ passed: true }` (Half 1; the correct database must never fail).
3. `generateTrace(seed)` always satisfies section 7 (Half 2).
4. For any failing Trace, `shrink` returns a Trace that still fails with the same signature and has at most as many ops (Half 2).

Rules: the Trace arbitrary (in `test/helpers/`) MUST only produce Traces that satisfy section 7 (keys and values are printable ASCII, 1 to 64 chars). Every `fc.assert` MUST pass a fixed `seed` and a `numRuns` of at most 200 so CI is reproducible and fast. fast-check's own shrinking only reduces test counterexamples; it is unrelated to CrashLab's shrinker.

**Definition of done (whole project):** `npm test` passes; `crashlab --demo` finds a failure for `ackBeforeFsync`, shrinks it, writes `out/trace.json`, and `crashlab --demo --fixed --seed <that seed>` passes; bugs 1 to 3 and `noWalTailRepair` are each found by some seed; README exists with the stats table and a limitations section.

---

## 14. Integration checkpoints

See `docs/work-distribution.md` for timing. Each checkpoint requires **both** teammates present or explicitly informed:

- **Checkpoint 1:** the real `execute` is merged and `findFailure` finds an `ackBeforeFsync` failure.
- **Checkpoint 2:** `crashlab --demo` works end to end with bugs 1 to 3.
- **Freeze:** after the freeze time in the work-distribution doc, no contract or interface changes.

---

## 15. Known limitations (will go in the README)

Simple disk model only (append-only files, four file names, no directories, no bit rot, no metadata semantics beyond `rename`); single-threaded; version 1 traces have one crash and no crash during recovery; version 2 crash points and tears are limited to those modeled; finds bugs but does not prove their absence; the disk tracks data by file name, not by file identity (no open handles, no inode reuse after a rename over an existing file).

---

## 16. Decision log (append-only) and versioning

**Versioning.** `MAJOR.MINOR.PATCH`. Bump MAJOR for a breaking change to a type, signature, or file format; MINOR for an addition that does not break existing code; PATCH for clarifications that change no behavior. Update the header (`Contract version`, `Last updated`) in the same commit. Never delete rows below; add a new row that supersedes an old one.

| ID | Date | By | Decision | Affects |
|---|---|---|---|---|
| D-001 | 2026-12-16 | both | Language TypeScript on Node 24 LTS (minimum 22.12). | all |
| D-002 | 2026-12-16 | both | Libraries: `tsx`, `vitest`, `commander`, `picocolors` only. | all |
| D-003 | 2026-12-16 | both | Crashes can happen anywhere, including between an ack and an fsync. | Half 1, Half 2 |
| D-004 | 2026-12-16 | both | Disk is multi-file with `write`, `fsync`, `rename`, `fsyncDir`, `truncate`, `crash`. | Half 1 |
| D-005 | 2026-12-16 | both | 5 bugs; bugs 1 to 3 required, bugs 4 and 5 stretch. | Half 1, Half 2 |
| D-006 | 2026-12-16 | both | Closed set of 5 failure signatures. | Half 1, Half 2 |
| D-007 | 2026-12-16 | both | One shared GitHub repo; docs under `docs/`; Markdown with `ts` blocks. | all |
| D-008 | 2026-12-16 | both | Contract is versioned; changers MUST tell the other person directly. | all |
| D-009 | 2026-12-16 | Hrithik (teammate to confirm) | Torn write keeps the first `k` bytes and zero-fills the rest (length preserved). | Half 1 |
| D-010 | 2026-12-16 | Hrithik (teammate to confirm) | Crash point means "before disk op N"; one crash per run; none during recovery. | Half 1, Half 2 |
| D-011 | 2026-12-16 | both | UI is out of scope for now; it will read `out/trace.json` later. | all |
| D-012 | 2026-12-16 | both | Hackathon length is 72 hours. | work distribution |
| D-013 | 2026-12-16 | Hrithik (teammate to confirm) | Add Biome (dev dependency), `biome.json`, `npm run check`, and a GitHub Actions CI workflow (section 5). | all |
| D-014 | 2026-12-16 | Hrithik (teammate to confirm) | Ownership: Hrithik owns Half 2 (Test Machinery); the teammate owns Half 1 (System Under Test). | work distribution |
| D-015 | 2026-12-16 | Hrithik | Repository is https://github.com/Hrithik-Vish/CrashLab, private for now, public later. | all |
| D-016 | 2026-12-16 | Hrithik (teammate to confirm) | Clarifications proposed by the teammate: `crash` has no `diskSeq` (9.2); every write outcome carries `bytesKept` and `bytesTotal` (7, 9.2); shrinker re-maps the crash point (8.3); file-identity limitation (15). | Half 1, Half 2 |
| D-017 | 2026-12-16 | Hrithik (teammate to confirm) | Add `fast-check` as a dev dependency for property-based tests under `test/` only (sections 5, 13); the custom shrinker stays. | Half 1, Half 2 |
| D-018 | 2026-12-17 | both | Teammate confirmed D-009, D-010, D-013, D-014, D-016 and D-017. Contract approved as 1.0.0. | all |
| D-019 | 2026-12-17 | both | Add `typescript` and `@types/node` as dev dependencies (section 5); extends D-002. | all |
| D-020 | 2026-12-17 | both | CI workflow file is `.github/workflows/crashlab-ci.yml` (sections 4, 5); supersedes the file name in D-013. | all |
| D-021 | 2026-12-17 | both | LF line endings on all machines; add `.gitattributes` (sections 4, 5). | all |
| D-022 | 2026-12-17 | Hrithik | CLI rules added to section 12. `shrink` choices: it throws if the input does not fail with the given signature; `executions` counts every `execute` call including the first; its steps repeat until nothing changes or the budget is used; the shrunk trace has `seed: null`; the crash point moves back by the disk ops the removed ops ran before it. | Half 2, UI |
| D-023 | 2026-12-18 | Hrithik | Add the `--full` flag; `--stats` stops at the first failure by default; `out/stats.json` format and `collectStats` (sections 11.4, 12); runs that exit 2 print no `RESULT:` line. | Half 2 |
| D-024 | 2026-12-18 | Hrithik | Remove references to the temporary Half 2 stub after integration with the real `execute` implementation; update the contract version to 1.2.1. | Half 2, work distribution |
| D-025 | 2026-12-18 | User | Add exhaustive crash enumeration for traces of 1-4 ops: test every disk-op boundary and every legal pending-operation choice; expose it through `enumerateCrashes` and `--exhaustive --fixed --seed --ops`. | Half 2 |
| D-026 | 2026-12-18 | User | Correct D-025's version increment to MINOR (1.3.0); extend exhaustive generated traces to a maximum of 6 ops for more checkpoint coverage; register `src/story.ts` and `demo/trace-viewer.html` in the layout. Co-owner acknowledgement is pending. | Half 2 |
| D-027 | 2026-12-18 | User | Amend D-011 narrowly: the zero-dependency static viewer for the existing TraceFile is in scope; richer UI work remains out of scope. | Half 2 |
| D-028 | 2026-12-21 | User and co-owner | Add pinned coverage and mutation-testing dev dependencies and reproducible verification scripts/reports (sections 5.2 and 17); co-owner acknowledgement was confirmed through WhatsApp. | all |
| D-029 | 2026-12-21 | User | Add v2 traces for multiple crash/recovery cycles and recovery interruptions; repair invalid WAL tails copy-on-write through `wal.tmp`; preserve valid WAL prefix; add `noWalTailRepair`; check state continuity after each recovery; preserve v1 trace semantics and saved TraceFile display with the explicit event-log compatibility rules in sections 8, 9.7-9.8, and 11.1. | Half 1, Half 2 |
| D-030 | 2026-12-21 | User and co-owner | Unreached v2 recovery-crash plans do not fire and suppress later plans for that cycle; random v2 generation replaces seed-targeted traces; v1/v2 stats are separate; report planned and fired recovery crashes by boundary; shrink away non-firing plans; add a v1 golden event-log fixture from commit `4418e383`; upgrade stats schema and web consumer to version 2. | Half 1, Half 2, UI |
| D-031 | 2026-12-21 | User and co-owner | Generated v2 recovery-crash plans must be reachable under the fixed store. When plans are present in a cycle with a put, the generator creates a torn-WAL repair path, chooses recovery boundaries uniformly from 0 through 5 while repair is pending, preserves the tail at boundary 4, and uses boundary 0 after repair completes; plans in cycles without puts use boundary 0. This supersedes the earlier generated-boundary sampling details in sections 8.3 and 10; manually supplied unreachable plans retain section 8.2.1 behavior. | Half 2 |
| D-032 | 2026-12-21 | User | PATCH (1.7.1): reconcile doc drift with final repository layout — CI workflow path is `.github/workflows/ci.yml` (supersedes path in D-020), layout lists `server/`, `web/`, `src/recovery-crash-counts.ts`, `stryker.config.json`, `demo/trace.json`, and finalized `docs/*` instead of `demo/trace-viewer.html`, and section 13 item 3 reflects 5 JSON fixtures (`bug1`–`bug5`) plus `test/half1/wal-tail-recovery.test.ts` for `noWalTailRepair`. No behavior changes. Co-owner acknowledgement pending. | all |

### Open questions (do NOT guess; resolve and log)

| ID | Question | Status |
|---|---|---|
| O-001 | Which teammate owns Half 1 and which owns Half 2? | resolved by D-014, confirmed in D-018 |
| O-002 | Repo name and GitHub owner. | resolved by D-015 |
| O-003 | Are D-009 and D-010 (drafted by the assistant) approved by both teammates? | resolved, approved by both (D-018) |

## 17. Reproducible verification

The measurements and commands defined in section 5.2 are part of the project workflow. Coverage and mutation reports are generated on demand; `npm run verify` writes the deterministic results to `docs/RESULTS.md`, with distinct v1/v2 cohorts and v2 recovery/repair coverage. Tool dependencies are dev-only and do not change runtime behavior.
