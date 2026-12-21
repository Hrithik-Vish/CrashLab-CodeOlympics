# CrashLab Work Distribution

> **Historical snapshot.** This document records the original 72-hour hackathon plan written for contract `v1.3.0`. Subsequent work (through contract `v1.7.1`) confirmed **Cold Lich** as Half 1 owner, added the 6th bug (`noWalTailRepair`), v2 multi-cycle/recovery-crash traces, copy-on-write WAL tail repair, coverage/mutation/verify tooling, the `server/` + `web/` app (replacing `demo/trace-viewer.html`), and moved CI to `.github/workflows/ci.yml`. For the current system, see [architecture.md](./architecture.md) and [contract.md](./contract.md).

**Applies to contract version:** 1.3.0 (historical)
**Repository:** https://github.com/Hrithik-Vish/CrashLab (private for now, public later)
**Hackathon length:** 72 hours
**Rule:** this file never overrides `docs/contract.md`. If they disagree, the contract wins. Change this file freely, but tell your teammate when you do.

---

## 1. Owners

| Role | Person | Owns |
|---|---|---|
| **Half 1: System Under Test** | Teammate (to confirm) | fake disk, WAL formats, database with bugs, checker, `execute()` |
| **Half 2: Test Machinery** | Hrithik | PRNG, generator, runner, shrinker, stats, CLI |
| **Shared** | both | `src/types.ts`, tooling, README, bug tuning, demo video |

The teammate should write their name here once they confirm, and tell Hrithik.

---

## 2. File ownership (one owner per file)

An owner edits their files. If you need a change in a file you do not own, ask the owner (and if it changes an interface, the contract must change first).

| File | Owner |
|---|---|
| `src/disk.ts`, `src/wal-format.ts`, `src/kv.ts`, `src/checker.ts`, `src/execute.ts` | Half 1 |
| `test/half1/**`, `fixtures/**` | Half 1 |
| `src/prng.ts`, `src/generator.ts`, `src/runner.ts`, `src/shrink.ts`, `src/stats.ts`, `src/cli.ts` | Half 2 |
| `src/story.ts`, `demo/trace-viewer.html` | Half 2 |
| `test/half2/**`, `test/helpers/**` | Half 2 |
| `src/types.ts`, `docs/contract.md`, `package.json`, `tsconfig.json`, `vitest.config.ts` | Shared (change only via the contract rules) |
| `README.md`, `docs/work-distribution.md`, `docs/AI_INSTRUCTIONS.md` | Shared |

---

## 3. Shared tasks, start (do together)

| ID | Task | Done when |
|---|---|---|
| S-01 | Both read `contract.md` fully; the teammate confirms D-009, D-010 and D-013 to D-016; bump to 1.0.0 | Both say "approved" in writing |
| S-02 | In the existing repo: `package.json` (ESM, `engines`, scripts `lint`, `typecheck`, `test`, `check`), `tsconfig.json`, `vitest.config.ts`, `biome.json`, `.gitattributes`, `.github/workflows/crashlab-ci.yml`, dev dependencies (`vitest`, `fast-check`, `@biomejs/biome`, `tsx`, `typescript`, `@types/node`), folders, `.gitignore` (`out/`, `node_modules/`) | `npm install` and `npm run check` (with zero tests) pass on both machines and in GitHub Actions |
| S-03 | Create `src/types.ts` as an exact copy of contract section 7 | `npx tsc --noEmit` passes |
| S-04 | Check both machines run Node >= 22.12 (`node -v`) | Confirmed by both |

---

## 4. Half 1 tasks (System Under Test)

| ID | Task | Inputs | Output | Done when |
|---|---|---|---|---|
| H1-01 | Fake disk (`disk.ts`) | contract 9.1, 9.2 | `FakeDisk` with write, fsync, rename, fsyncDir, truncate, crash, event emission | Disk tests pass (contract 13, Half 1 item 1) |
| H1-02 | WAL and snapshot formats (`wal-format.ts`) | contract 9.3, 9.4 | encode/decode functions | Round-trip and damaged-record tests pass |
| H1-03 | Database, correct version (`kv.ts`) | contract 9.5 to 9.7 | `KvStore` with put, checkpoint, recover (all flags false) | Hand traces pass with no bugs |
| H1-04 | Checker (`checker.ts`) | contract 9.8 | checker function | All 6 rules tested |
| H1-05 | `execute()` (`execute.ts`) | contract 8.1, 8.2 | `execute(trace, bugs)` | Deterministic; `fixtures/bug1-ack-before-fsync.json` behaves as contract 11.2 |
| H1-06 | Bug 1 `ackBeforeFsync` | contract 9.5 | flag implemented, fixture | Fixture fails with flag, passes without |
| H1-07 | Bug 2 `noCrcCheck` | contract 9.7 | flag implemented, fixture | same |
| H1-08 | Bug 3 `truncateBeforeSnapshotDurable` | contract 9.6 | flag implemented, fixture | same |
| H1-09 | Bug 4 `noDirFsyncAfterRename` (stretch) | contract 9.6 | flag implemented, fixture | same |
| H1-10 | Bug 5 `snapshotInPlace` (stretch) | contract 9.6 | flag implemented, fixture | same |
| H1-11 | Half 1 test suite complete | contract 13 | `test/half1/**` | `npm test` green for Half 1 |

**Local stub for Half 1:** none needed. Use hand-written traces from `fixtures/`.

**Rule for H1-06 to H1-10:** write the bug's fixture (trace, bug flags, expected signature) BEFORE coding the bug. Get the correct database and bugs 1 to 3 working before starting stretch bugs 4 and 5.

---

## 5. Half 2 tasks (Test Machinery)

| ID | Task | Inputs | Output | Done when |
|---|---|---|---|---|
| H2-01 | `prng.ts` | contract 10 | exact `mulberry32` | Same seed gives same sequence (test) |
| H2-03 | `generator.ts` | contract 8.3, 10 | `generateTrace` | Deterministic, always valid (tests) |
| H2-04 | `runner.ts` | contract 8.3 | `findFailure` | Finds a failure with real `execute` |
| H2-05 | `shrink.ts` | contract 8.3 | ddmin on `ops` (re-map `crashBeforeDiskOp` after each deletion), simplify `crashDecisions`, shorten values, normalize keys to `k0`, reduce `tornBytes`, then lower `crashBeforeDiskOp`; each step keeps only the same signature | Terminates within budget; result still fails |
| H2-06 | `cli.ts` basic | contract 12 | `--bug`, `--seed`, `--seeds`, `--out`, final `RESULT:` line, exit codes | Works with real `execute` |
| H2-07 | `--demo` flow | contract 12 | full demo flow | Works end to end with real `execute` |
| H2-08 | `stats.ts` and `--stats` | contract 12 | per-bug table and `out/stats.json` | Table prints for implemented bugs |
| H2-09 | Half 2 test suite complete | contract 13 | `test/half2/**` | `npm test` green for Half 2 |
| H2-10 | Plain-words failure printout (after Checkpoint 2) | `events` of the minimal trace | CLI prints the minimal failing steps in words, e.g. "put k0, acked, crashed before fsync, k0 is gone" | Works for bugs 1 to 3; output text is free-form (not contract) |
| H2-11 | Static trace viewer | `TraceFile` format | `demo/trace-viewer.html` | Loads a local trace and displays timeline, crash outcomes, and recovered state without dependencies |

---

## 6. Shared tasks, end (do together)

| ID | Task | Done when |
|---|---|---|
| S-10 | Checkpoint 1 integration (section 8) | Criteria met |
| S-11 | Checkpoint 2 integration | `crashlab --demo` works end to end |
| S-12 | Bug tuning: adjust generator probabilities so `ackBeforeFsync` fails on about 10 to 30 percent of seeds and each required bug is found within the default 10000 seeds | `--stats` shows it |
| S-13 | README: what it is, how to run, results table from `--stats`, limitations (contract 15), names both teammates and attributes each half | Reviewed by both |
| S-14 | Demo script rehearsed (60 seconds) and demo video recorded | Video exported |
| S-15 | Pre-generate a fallback `out/trace.json` and commit a copy as `demo/trace.json` | File committed |

---

## 7. Timeline (72 hours)

Times are hours from the start of the hackathon. Sleep is your call; these are order and ratios, not a schedule that demands no sleep.

| Hours | Phase | Who |
|---|---|---|
| 0 to 3 | S-01 to S-04 | both together |
| 3 to 24 | Parallel build: H1-01 to H1-06 and H2-01 to H2-06 | each half separately |
| **24** | **Checkpoint 1** (section 8) | together |
| 24 to 48 | Half 1: H1-07, H1-08, H1-11. Half 2: H2-05 tuned on real `execute`, H2-07, H2-08, H2-09 | separately |
| **48** | **Checkpoint 2**: `--demo` end to end with bugs 1 to 3 | together |
| 48 to 60 | Stretch bugs H1-09, H1-10 (Half 1); S-12 tuning and `--stats` (Half 2) | separately, then together |
| **60** | **Freeze:** no contract or interface changes after this point | both |
| 60 to 68 | S-13, S-14, S-15 | together |
| 68 to 72 | Final checks, submit. Buffer for surprises. | together |

If a checkpoint is late, **cut the stretch bugs (4 and 5) first**, never the shrinker or the demo.

---

## 8. Checkpoints (exact criteria)

**Checkpoint 1 (hour 24):**

1. Half 1's real `execute` (with at least bug 1 and the correct version) is merged to `main`.
2. Half 2 uses the real `execute.ts` implementation.
3. `findFailure` with `ackBeforeFsync` finds a failing seed.
4. `findFailure` with all flags false finds nothing in 2000 seeds.
5. `npm test` is green.

**Checkpoint 2 (hour 48):**

1. `crashlab --demo` finds, shrinks, prints, and writes `out/trace.json` for `ackBeforeFsync`.
2. `crashlab --demo --fixed --seed <n>` prints PASS.
3. Bugs 2 and 3 are each found by some seed within 10000 seeds.
4. `npm test` is green.

---

## 9. Git rules

- One shared repo. `main` always runs: never push code that breaks `npm run check` to `main`. CI runs it on every push and pull request.
- Branch per task, named `h1/<task-id>` or `h2/<task-id>` (e.g. `h1/H1-03`). Merge to `main` often (at least after every finished task).
- Only edit files you own (section 2). Pull before you start working; push when a task is done.
- Commit messages: `H1-03: database correct version`.
- If a merge conflict appears in a file, the file's owner resolves it.
- Contract change = its own commit: `contract: <what changed> (vX.Y.Z)`.

---

## 10. Communication rules

1. Any contract change or interface-affecting decision: message your teammate **immediately** and wait for acknowledgement (see contract section 0.4 and 0.5). Do not rely on them reading the repo.
2. If your AI says "the contract doesn't specify X", do not let it guess. Ask your teammate, decide, and log it in the contract Decision Log.
3. Short sync at least every 6 hours of active work: "what I finished, what I am doing next, anything I need from you, any decision I made."
4. If blocked for more than 30 minutes waiting for the other half, use the hand-written fixtures and tell your teammate.

---

## 11. AI usage rules

- Both of you paste `docs/AI_INSTRUCTIONS.md` at the start of every AI session.
- Your AI may only create or edit files owned by your half (section 2). If it needs a change elsewhere, it must stop and tell you.
- AI-written code MUST pass `npm run check` (Biome, `tsc --noEmit`, tests) before you commit it.
- After any AI session that changed behavior, re-read the relevant contract section and check the code matches it (names, types, order of disk ops).
- Never let an AI "improve" `types.ts`, the failure signatures, bug flag names, or file names. Those are contract-owned.
