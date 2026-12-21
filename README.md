# CrashLab

CrashLab is a deterministic crash-consistency test harness for a WAL-backed key-value store. It simulates an in-memory disk that can drop, reorder, or tear pending writes at any disk-operation boundary, runs seeded workloads (`v1` single-crash and `v2` multi-cycle with recovery interruptions), checks durability invariants after every recovery, and shrinks failures down to minimal reproducible traces. Six switchable bug flags let you trigger, inspect, compare, and verify common storage durability bugs.

## Requirements

- Node.js **22.12 or later** (Node 24 LTS recommended; CI runs Node 24)
- npm

## Quick Start

```sh
npm ci
npm ci --prefix web
npm run check       # typecheck (root + web), Biome lint/format, Vitest suite
npm run verify      # reproducible verification report -> docs/RESULTS.md
```

Run the demo, search for a specific bug, verify a seed with all bugs disabled, or exhaustively check a small `v1` trace:

```sh
npx tsx src/cli.ts --demo
npx tsx src/cli.ts --demo --fixed --seed 2
npx tsx src/cli.ts --bug noCrcCheck --seeds 10000
npx tsx src/cli.ts --bug noWalTailRepair --seed 5
npx tsx src/cli.ts --exhaustive --fixed --seed 1 --ops 6
```

`--demo` finds a failing seed (default bug: `ackBeforeFsync`), shrinks it, prints a plain-words failure story, and writes a `TraceFile` to `out/trace.json`. `--exhaustive` checks every crash boundary and legal pending-operation outcome for a generated `v1` trace of 1–6 ops. Passing finite searches or enumerations mean no failures were found in the checked cases — not proof of correctness.

Full CLI options, exit codes, and `RESULT:` line format: [docs/cli-and-api.md](docs/cli-and-api.md).

## Architecture

CrashLab separates test machinery (**Half 2**) from the system under test (**Half 1**) behind a single pure, deterministic function `execute(trace, bugs)`:

```mermaid
flowchart LR
  subgraph H2["Half 2 — Test Machinery"]
    GEN["prng.ts + generator.ts"]
    RUN["runner.ts + shrink.ts + stats.ts + cli.ts"]
  end
  subgraph H1["Half 1 — System Under Test"]
    EXEC["execute.ts"]
    SUT["disk.ts + kv.ts + wal-format.ts + checker.ts"]
  end
  subgraph UI["Web App & Server"]
    WEB["web/ (React + Vite)"]
    SRV["server/ (HTTP API + worker)"]
  end

  GEN --> RUN -->|"execute(trace, bugs)"| EXEC --> SUT
  WEB -->|"/api/*"| SRV --> EXEC
```

- **Trace versions:** Default `mixed` mode generates both compatible `v1` traces (single crash) and randomized `v2` traces (multiple crash/recovery cycles, torn WAL repair paths, and reachable recovery interruptions across boundaries `0..5`). Statistics force separate `v1` and `v2` cohorts over the same seed range.
- **No real I/O in simulation:** Half 1 has zero randomness, clock access, filesystem I/O, or network calls.

Details on the fake disk model, binary WAL/snapshot formats, copy-on-write WAL tail repair (`wal.tmp`), generator, and shrinker: [docs/architecture.md](docs/architecture.md).

## Planted Bugs & Failure Signatures

All six flags default to `false` (the fixed store):

| Bug flag | Incorrect behavior modeled |
|---|---|
| `ackBeforeFsync` | Acknowledges a `put` before `fsync("wal")`, so an acked write can vanish on crash. |
| `noCrcCheck` | Skips CRC32 validation during WAL replay, accepting zero-filled torn records. |
| `truncateBeforeSnapshotDurable` | Truncates and fsyncs `wal` before the new snapshot is durable. |
| `noDirFsyncAfterRename` | Skips `fsyncDir()` after renaming `snapshot.tmp` to `snapshot` during checkpoints. |
| `snapshotInPlace` | Overwrites `snapshot` in place instead of writing/syncing/renaming `snapshot.tmp`. |
| `noWalTailRepair` | Leaves an invalid WAL tail unrepaired, causing later acked `v2` writes appended after it to be lost. |

The checker evaluates rules in strict order and returns the first matching signature:
`RECOVERY_CRASHED` → `PHANTOM_KEY` → `CORRUPT_VALUE` → `STALE_VALUE` → `ACKED_KEY_LOST` (plus `v2` cross-recovery state continuity, reported as `STALE_VALUE`).

Details and reproduction commands: [docs/bugs-and-invariants.md](docs/bugs-and-invariants.md).

## Audit Highlights

During validation of the `multi-crash` branch, we audited the six intentional fault injections and uncovered a real defect in the original `v2` shrinker: it only deleted ops within existing cycles without removing/merging cycles or remapping crash boundaries after deletions, leaving empty cycles and bloated minimized traces even well below the 5,000-execution budget.

After adding cycle removal, adjacent-cycle merging, event-based crash-boundary remapping, and crash-decision pruning (without hitting the 5,000-call cap):

- `ackBeforeFsync` (seed 1): `163 ops → 24 ops (1,817 calls)` became **`2 ops (46 calls)`**
- `noWalTailRepair` (seed 10): `150 ops → 13 ops (916 calls)` became **`3 ops (80 calls)`**
- `snapshotInPlace` (seed 10): `150 ops → 5 ops (380 calls)` became **`2 ops (35 calls)`**

Full audit notes and all six before/after rows: [docs/audit.md](docs/audit.md).

## Web App

[`web/`](web) is a Vite + React SPA and [`server/`](server) is a Node HTTP server executing the exact same search, shrink, replay, and compare logic as the CLI. Screens live in the URL hash: `#run`, `#replay` (opens with bundled [`demo/trace.json`](demo/trace.json)), `#shrink`, `#stats`, and `#compare`.

> Loading and stepping through a local `trace.json` on **Replay** stays in your browser. Running **Shrink** or **Compare** sends the currently open trace to the CrashLab server.

### Local development

```sh
npm ci
npm ci --prefix web
npx tsx server/precompute.ts      # writes server/generated/stats.json (10k v1 + 10k v2 seeds)
npx tsx server/index.ts           # terminal 1: API on http://localhost:3000
npm run dev --prefix web          # terminal 2: UI on http://localhost:5173 (proxies /api)
```

### Production / Render

```sh
npm run build --prefix web
PORT=3000 npx tsx server/index.ts # serves web/dist + /api + /healthz
```

| Render setting | Value |
|---|---|
| Environment variable | `NODE_VERSION=24` |
| Build command | `npm ci --include=dev && npm ci --include=dev --prefix web && npm run build --prefix web && npx tsx server/precompute.ts` |
| Start command | `npx tsx server/index.ts` |
| Health check path | `/healthz` |

Searches/shrinks run in a single worker thread (`429` if busy, `60s` timeout → `504`), bodies are capped at `256 KB`, responses include CSP/security headers, and `SIGTERM`/`SIGINT` trigger graceful shutdown. Full guide: [docs/web-and-deployment.md](docs/web-and-deployment.md).

## Results

Run `npm run verify` to regenerate [docs/RESULTS.md](docs/RESULTS.md). Latest recorded run (`v24.13.0`, commit `3911bb2f6ab15ef5e174df77ce7b3573182dd53d`, clean worktree):

- **Fixed store (generated):** no failures found in `100,000` seeded cases (`0–99999`).
- **Fixed store (exhaustive):** no failures found in `106,873` enumerated crash/outcome cases (`v1` seeds `1–1000`, up to `6` ops).
- **Determinism:** `1,000` full event-log comparisons matched (`0` mismatches).
- **Bug detection (10,000 forced seeds per cohort):** `v1` found bugs 1–5 (`4.05%–26.53%`, `noWalTailRepair` `0.00%`); `v2` found all 6 bugs (`3.42%–99.17%`, `noWalTailRepair` `44.82%`, first failing seed `5`).
- **Mutation testing (latest supplied report, provenance incomplete):** **`74.87%` total (`77.78%` covered)**; 2,201 killed, 714 survived, 299 timed out, 125 had no coverage, and 0 errors (62m10s). The captured output did not include the command, Node version, commit, or worktree status, so this is not claimed as a score for current `main`. The last revision-identified full run was `70.72%` total (`76.16%` covered) at commit `e20c534647b9d0d279fc8fce2a219ae6cfa13d10`.

These finite results are not proof of correctness. See [docs/RESULTS.md](docs/RESULTS.md) for the full tables and minimized traces.

## Project Layout

```text
.
├── src/                      Half 1 (SUT) & Half 2 (test machinery) + shared types.ts
├── server/                   HTTP API server, worker thread, and stats precompute script
├── web/                      React 18 + Vite 6 single-page app
├── scripts/                  verify.ts & generate-v1-compat-baseline.ts
├── fixtures/                 Hand-written bug fixtures (bugs 1-5)
├── samples/                  Judge-ready TraceFiles (all 6 bugs, all 5 signatures) & API payloads
├── demo/trace.json           Bundled demo TraceFile (seed 2, ackBeforeFsync)
├── test/                     half1/, half2/, helpers/, fixtures/v1-compat-4418.json, server/
├── docs/                     Formal contract, architecture, guides, results, and audit
└── .github/workflows/ci.yml  CI: npm run check + web build (Node 24)
```

## Documentation Index

| Document | Contents |
|---|---|
| [samples/README.md](samples/README.md) | Ready-to-load `TraceFile` samples (all 6 bugs, all 5 signatures, v2 repair) & API payloads |
| [docs/contract.md](docs/contract.md) | Formal specification (v1.7.1), exact types, behavioral rules, and Decision Log |
| [docs/architecture.md](docs/architecture.md) | Module design, fake disk, binary formats, v1/v2 execution, generator, and shrinker |
| [docs/bugs-and-invariants.md](docs/bugs-and-invariants.md) | Durability invariant, checker rules 1–6, and all 6 bug flags |
| [docs/cli-and-api.md](docs/cli-and-api.md) | Full CLI flags/exit codes, `TraceFile`/`StatsReport` schemas, and HTTP API reference |
| [docs/testing-and-verification.md](docs/testing-and-verification.md) | Test suites, property tests, v1 compatibility baseline, coverage, mutation, and `verify` |
| [docs/web-and-deployment.md](docs/web-and-deployment.md) | Web screens, privacy model, precompute step, local dev, and Render deployment |
| [docs/RESULTS.md](docs/RESULTS.md) | Latest reproducible verification report + historical mutation testing status |
| [docs/audit.md](docs/audit.md) | Fault summary and v2 shrinker defect investigation (before/after evidence) |
| [docs/AI_INSTRUCTIONS.md](docs/AI_INSTRUCTIONS.md) | Session rules for AI coding assistants working on CrashLab |
| [docs/work-distribution.md](docs/work-distribution.md) | Historical hackathon plan and ownership snapshot (contract v1.3.0) |

## Known Limitations

- The fake disk is an append-only model with four file names (`wal`, `snapshot`, `snapshot.tmp`, `wal.tmp`), no directories, no bit rot, and no metadata semantics beyond `rename`.
- Single-threaded execution; `v1` retains one crash per run, while `v2` supports multiple crash/recovery cycles and planned recovery interruptions.
- Crash points and torn writes are limited to those represented by the model.
- Compare crashes both runs before the same disk-operation number, which can correspond to a different logical step when a bug changes disk-operation order.
- Files are tracked by name, not file identity (no open handles or inode-reuse semantics after rename).
- Finding no failure in a search or small-trace enumeration does not prove the database is correct.

## Contributors

- **Hrithik** — Half 2, test machinery.
- **Cold Lich** — Half 1, system under test.
