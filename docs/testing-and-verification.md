# Testing and Verification

CrashLab combines unit tests, hand-written bug fixtures, property-based tests, golden v1 compatibility logs, exhaustive crash enumeration, coverage, mutation testing, and reproducible verification reports.

## Commands

| Command | What it runs |
|---|---|
| `npm test` | Runs Vitest across `test/**/*.test.ts` and `web/test/**/*.test.ts`. |
| `npm run typecheck` | `tsc --noEmit` for `src/`, `test/`, `server/`, and `scripts/`. |
| `npm run lint` | `biome check .` (format + lint; enforces no `any`, LF line endings, 2-space indent, double quotes, semicolons). |
| `npm run check` | Root typecheck, `web/` typecheck, Biome check, and `npm test`. Same gate as CI. |
| `npm run coverage` | `vitest run --coverage` using V8 coverage across `src/**/*.ts` and `server/**/*.ts`. |
| `npm run mutation` | `stryker run --concurrency 4` against `src/**/*.ts` (incremental mode enabled in [`stryker.config.json`](../stryker.config.json)). |
| `npm run verify` | Runs [`scripts/verify.ts`](../scripts/verify.ts) and rewrites [`docs/RESULTS.md`](./RESULTS.md). |
| `npm run build --prefix web` | Typechecks `web/` and builds the production Vite bundle into `web/dist/`. |

## Test Suite Layout

### Fixtures (`fixtures/` & `test/fixtures/`)

- Hand-written bug traces (bugs 1–5):
  - [`fixtures/bug1-ack-before-fsync.json`](../fixtures/bug1-ack-before-fsync.json)
  - [`fixtures/bug2-no-crc-check.json`](../fixtures/bug2-no-crc-check.json)
  - [`fixtures/bug3-truncate-before-snapshot-durable.json`](../fixtures/bug3-truncate-before-snapshot-durable.json)
  - [`fixtures/bug4-no-dir-fsync-after-rename.json`](../fixtures/bug4-no-dir-fsync-after-rename.json)
  - [`fixtures/bug5-snapshot-in-place.json`](../fixtures/bug5-snapshot-in-place.json)
- Golden v1 compatibility corpus: [`test/fixtures/v1-compat-4418.json`](../test/fixtures/v1-compat-4418.json), generated from commit `4418e383016282a78675fc2a5189c7124bb5fccf` via:
  ```sh
  npx tsx scripts/generate-v1-compat-baseline.ts --source <worktree-at-4418e383> --out test/fixtures/v1-compat-4418.json
  ```
  It verifies events through the first crash, verdict/signature/recovered state, and exact full event logs when `noWalTailRepair` is `true`.

### Half 1 Tests (`test/half1/`)

| File | Coverage focus |
|---|---|
| `disk.test.ts` | `fsync` vs `fsyncDir` isolation, `pending` resolution, `all`/`none`/`torn` rules, `tornBytes` clamping and zero-fill. |
| `wal-format.test.ts` | WAL and snapshot encoding/decoding round-trips, truncated headers/payloads, CRC mismatches, invalid `keyLen`. |
| `execute.test.ts` | Fixtures 1–5 (fail with flag, pass without), determinism, immutability, trace validation (`INVALID_TRACE`), v2 cycle execution. |
| `checker.test.ts` | Every checker rule 1–6, signature precedence, lexicographical key tie-breaking, v2 cross-recovery continuity. |
| `wal-tail-recovery.test.ts` | Copy-on-write WAL tail repair (`wal.tmp`) across every repair boundary (including torn temp writes and `wal.tmp` reuse), `noWalTailRepair` regression preserving later acked writes, and `crashedMidWorkload` invariants. |
| `v1-compatibility.test.ts` | Compares current execution against [`test/fixtures/v1-compat-4418.json`](../test/fixtures/v1-compat-4418.json). |
| `contract-property.test.ts` | `fast-check` property tests (fixed seeds `1001`–`1005`): WAL/snapshot round-trips (300 runs each), fixed-store determinism/purity (300 runs), fixed-store invariant passing (300 runs), and `INVALID_TRACE` enforcement (100 runs). |

### Half 2, Server, and Web Tests

- **`test/half2/`:** `prng.test.ts`, `generator.test.ts` (including v2 reachability across boundaries `0..5`), `runner.test.ts` (`findFailure` and `enumerateCrashes`), `shrink.test.ts` (v1 ddmin + v2 cycle removal/merging, crash-boundary remapping, pruning unfired recovery crashes, execution budget), `stats.test.ts` (separate v1/v2 cohorts & coverage accounting), `story.test.ts`, `cli.test.ts` (`--demo`, flags, exit codes, `RESULT:` line), plus `execute.test.ts`, `checker.test.ts`, and `kv.test.ts`.
- **`test/helpers/trace-arbitrary.ts`:** Shared `fast-check` arbitrary producing contract-valid traces.
- **`test/server/server.test.ts`:** API validation, `/healthz`, `/api/stats`, `/api/replay`, `/api/compare`, worker concurrency (`429`), timeouts (`504`), static path safety, and security headers.
- **`web/test/crashed.test.ts`:** Tests `deriveCrashedMidWorkload()` for v1 and v2 traces.

## Continuous Integration

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs on every push and pull request using Node.js 24 (`ubuntu-latest`):

1. `npm ci`
2. `npm ci --prefix web`
3. `npm run check`
4. `npm run build --prefix web`

## Reproducible Verification (`npm run verify`)

[`scripts/verify.ts`](../scripts/verify.ts) runs four checks and writes [`docs/RESULTS.md`](./RESULTS.md) with the exact command, Node version, git commit hash, and clean/dirty worktree status:

1. **Fixed store, generated traces:** 100,000 seeds (`0–99999`, default `mixed` mode) with all bug flags disabled.
2. **Fixed store, exhaustive crash outcomes:** `v1` seeds `1–1000` with `maxOps: 6`, enumerating every crash boundary and legal pending-op choice (106,873 cases in the latest report).
3. **Bug detection & v2 coverage:** Forced `v1` and `v2` cohorts of 10,000 seeds each (`0–9999`), recording failure counts, rates, first failing seeds, minimized op counts, signatures, v2 recovery-crash boundary coverage, WAL repair reachability, and the minimized v2 `noWalTailRepair` trace.
4. **Determinism check:** Compares two full event logs per seed across 1,000 seeds (`0–999`) under the fixed store.

It exits non-zero if any fixed-store test fails, any determinism mismatch occurs, or any expected bug fails to trigger (`noWalTailRepair` is only required on `v2`).

### Preserving Manual Mutation Results

`scripts/verify.ts` preserves everything between `<!-- MANUAL RESULTS START -->` and `<!-- MANUAL RESULTS END -->` in [`docs/RESULTS.md`](./RESULTS.md). Mutation scores from `npm run mutation` are recorded manually in that block (it is not run automatically by `npm run verify`).

> **Current mutation status:** The last completed full run (`70.72%` total / `76.16%` covered across 1,803 mutants) was recorded at commit `e20c534647b9d0d279fc8fce2a219ae6cfa13d10` (dirty worktree) and predates the latest commit. See [`docs/RESULTS.md`](./RESULTS.md#mutation-testing-status) for details.

## Interpreting Results

Passing finite searches and exhaustive small-trace enumerations mean **no failures were found in those checked cases** — they are strong evidence against durability bugs within the modeled disk semantics, not a formal proof of correctness.
