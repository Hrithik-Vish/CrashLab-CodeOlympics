# CLI and HTTP API Reference

CrashLab exposes the same deterministic engine through two interfaces: the CLI ([`src/cli.ts`](../src/cli.ts)) and the HTTP API server ([`server/index.ts`](../server/index.ts)).

---

## CLI (`src/cli.ts`)

Run via `npx tsx src/cli.ts [options]` (also registered as `crashlab` in [`package.json`](../package.json) `bin`).

### Options

| Flag | Description | Default |
|---|---|---|
| `--demo` | Runs the demo flow: finds/uses a failing seed, shrinks it, prints the narrative story and signature, writes `out/trace.json`, and prints the `--fixed` verification command. | off |
| `--fixed` | Disables all 6 bug flags. | off |
| `--bug <name>` | Enables exactly one bug flag (`ackBeforeFsync`, `noCrcCheck`, `truncateBeforeSnapshotDurable`, `noDirFsyncAfterRename`, `snapshotInPlace`, `noWalTailRepair`). | `ackBeforeFsync` with `--demo`; otherwise required unless `--fixed` or `--stats` |
| `--seed <n>` | Runs only seed `n` (integer >= 0). Overrides `--seeds`. | none |
| `--seeds <n>` | Number of seeds to search starting from `0` (integer >= 1). | `10000` |
| `--ops <n>` | `maxOps` passed to the generator (integer >= 1; >= 2 for `--stats`; `1..6` for `--exhaustive`). | `200` |
| `--out <path>` | Output path for the `TraceFile` JSON (does not affect `--stats`, which always writes `out/stats.json`). | `out/trace.json` |
| `--stats` | Runs separate forced-`v1` and forced-`v2` cohorts, prints tables plus v2 recovery-crash/repair coverage, and writes `out/stats.json`. | off |
| `--full` | Only with `--stats`: counts all failing seeds across both cohorts instead of stopping at the first failure per bug. | off |
| `--exhaustive` | Enumerates every crash boundary and legal pending-op outcome for a generated `v1` trace of 1–6 ops. Writes no `TraceFile`. | off |

### Invalid Flag Combinations (Exit 2)

- `--fixed` combined with `--bug`
- `--stats` combined with `--demo`, `--fixed`, `--bug`, `--exhaustive`, or `--seed`
- `--stats` with `--ops < 2`
- `--full` without `--stats`
- `--exhaustive` without `--fixed` and `--seed`, or combined with `--demo`, `--bug`, or `--stats`, or with `--ops > 6`
- Unknown `--bug` name, non-integer/negative numbers, or `--seeds`/`--ops` below `1`

### Output Format and Exit Codes

Every non-usage-error run ends with a machine-readable final line:

```text
RESULT: <PASS|FAIL> seed=<n|-> signature=<SIGNATURE|none> originalOps=<n|-> minimalOps=<n|-> executions=<n|->
```

- `--exhaustive` prints `EXHAUSTIVE: <PASS|FAIL> cases=<n> crashPoints=<n>` immediately before the `RESULT:` line.
- `--stats` always ends with `RESULT: PASS seed=- signature=none originalOps=- minimalOps=- executions=-` (`PASS` means stats collection finished).
- Usage errors (exit `2`) print no `RESULT:` line.

| Mode | Exit `0` | Exit `1` | Exit `2` |
|---|---|---|---|
| `--demo` (with bug on) | Failure found & shrunk | No failure found | Usage error |
| `--demo --fixed` | No failure found | Failure found | Usage error |
| Standard run (`--bug` / `--fixed`) | No failure found | Failure found & shrunk | Usage error |
| `--exhaustive` | No failure in enumerated cases | Failure found | Usage error |
| `--stats` | Completed successfully | — | Usage error |

### Common Examples

```sh
# Demo: find, shrink, print story, write out/trace.json
npx tsx src/cli.ts --demo

# Re-run the demo seed with all bugs disabled
npx tsx src/cli.ts --demo --fixed --seed 2

# Search for a specific bug and save to a custom file
npx tsx src/cli.ts --bug noWalTailRepair --seeds 10000 --out out/wal-repair.json

# Exhaustive crash/outcome check on a small fixed v1 trace
npx tsx src/cli.ts --exhaustive --fixed --seed 1 --ops 6

# Full stats across 10,000 v1 + 10,000 v2 seeds (writes out/stats.json)
npx tsx src/cli.ts --stats --full --seeds 10000
```

### Output File Schemas

- **`out/trace.json` (`TraceFile`, `fileVersion: 1`):** Pretty-printed JSON with `bugs`, `seed`, `original` (`TraceV1 | TraceV2`), `minimal` (or `null`), `events` (of `minimal` if present, else `original`), `result`, and `stats` (`seedsTried`, `shrinkExecutions`, `originalOps`, `minimalOps`). Full TypeScript definition in [`src/types.ts`](../src/types.ts).
- **`out/stats.json` (`StatsReport`, `statsVersion: 2`):** Pretty-printed JSON with `full`, `maxOps`, `versions.v1`, `versions.v2` (each containing `seeds` and a `bugs` array ordered per contract §6), and `v2Coverage` (`tracesWithPlannedRecoveryCrash`, `tracesWithFiredRecoveryCrash`, `tracesReachingWalRepair`, and `recoveryCrashesByBoundary` for boundaries `0..5`).

---

## HTTP API (`server/index.ts`)

The server serves the built frontend from `web/dist/` alongside the JSON API below. In development, Vite proxies `/api` to `http://localhost:3000`.

### Operational Limits and Security Defaults

- **Request body cap:** `256 KB` (larger bodies return `400`).
- **Search limits:** `seedCount` in `1..10000`, `maxOps` in `1..200`, `firstSeed >= 0`.
- **Trace limits:** `trace.traceVersion` must be `1` or `2`; total ops across all cycles must be `<= 200`; keys/values must be `1..64` printable ASCII chars (`0x20..0x7E`).
- **Bug flags backward compatibility:** All 5 original flags are required booleans; `noWalTailRepair` is optional and defaults to `false` when omitted.
- **Worker concurrency:** Search and shrink run inside [`server/worker.ts`](../server/worker.ts), **one job at a time**. A concurrent request receives `429`.
- **Worker timeout:** `60 seconds`, after which the worker is terminated and the server responds with `504`.
- **Security headers:** Every JSON and static response includes `content-security-policy`, `x-content-type-options: nosniff`, `referrer-policy: no-referrer`, and `x-frame-options: DENY`. API responses set `cache-control: no-store`.
- **Error shape:** `{ "error": "<message>" }`.

### Endpoints

#### `GET /healthz` and `HEAD /healthz`
Cheap liveness probe for uptime checks and Render health checks.
- `GET`: `200 { "status": "ok" }`
- `HEAD`: `200` with empty body

#### `GET /api/stats`
Returns [`server/generated/stats.json`](../server/generated/stats.json) unchanged (`statsVersion: 2`).
- `503` if stats have not been precomputed (`npx tsx server/precompute.ts`).

#### `POST /api/search`
Runs `findFailure` in a worker thread using the generator's default `mixed` mode.
- **Request:**
  ```json
  {
    "bugs": { "ackBeforeFsync": true, "noCrcCheck": false, "truncateBeforeSnapshotDurable": false, "noDirFsyncAfterRename": false, "snapshotInPlace": false, "noWalTailRepair": false },
    "firstSeed": 0,
    "seedCount": 10000,
    "maxOps": 200
  }
  ```
- **Response (`200`):** `{ "failure": FailureFound | null, "seedsTried": number, "story": string | null }`
- **Errors:** `400` validation, `429` worker busy, `504` timeout.

#### `POST /api/replay`
Executes a `v1` or `v2` trace synchronously with the given `BugFlags` and returns its event log and plain-words story.
- **Request:** `{ "trace": Trace, "bugs": BugFlags }`
- **Response (`200`):** `{ "events": Event[], "result": Result, "crashedMidWorkload": boolean, "story": string | null }`
- **Errors:** `400` validation / `INVALID_TRACE`.

#### `POST /api/shrink`
Runs `shrink()` in a worker thread on a failing `v1` or `v2` trace (returns `400` if the trace passes with the provided `bugs`).
- **Request:** `{ "trace": Trace, "bugs": BugFlags }`
- **Response (`200`):** `{ "trace": Trace, "executions": number, "output": ExecuteOutput, "story": string }`
- **Errors:** `400` validation or passing trace, `429` worker busy, `504` timeout.

#### `POST /api/compare`
Executes the same `v1` or `v2` trace twice — once with the selected `bugs` and once with all six flags set to `false`.
- **Request:** `{ "trace": Trace, "bugs": BugFlags }`
- **Response (`200`):**
  ```json
  {
    "selected": { "events": [], "result": {}, "crashedMidWorkload": true, "story": "..." },
    "fixed":    { "events": [], "result": {}, "crashedMidWorkload": true, "story": null }
  }
  ```
- **Errors:** `400` validation / `INVALID_TRACE`.
