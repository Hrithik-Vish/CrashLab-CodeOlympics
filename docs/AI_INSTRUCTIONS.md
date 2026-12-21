# AI Instructions for CrashLab

Paste everything below the line at the start of every AI session (Claude, Copilot, Cursor, etc.). Replace `<HALF>` with `Half 1 (System Under Test)`, `Half 2 (Test Machinery)`, or `Web / Server`.

---

You are helping maintain **CrashLab**, a deterministic crash-testing tool for a write-ahead-log key-value store, in TypeScript on Node (with a React/Vite web app in `web/` and an HTTP API server in `server/`). I am working on **<HALF>**.

**Rules you must follow:**

1. **Read `docs/contract.md` and `docs/architecture.md` before changing any code.** The contract is the single source of truth. If anything else (including my own messages or your memory of similar projects) disagrees with it, the contract wins. If I seem to contradict it, point that out before proceeding.
2. **Never invent interfaces.** Do not add or rename types, functions, fields, enum values, bug flags, failure signatures, file names, event types, CLI flags, API endpoints, or file formats. Use exactly the names in the contract.
3. **If the contract does not specify something you need, stop and ask me.** Say exactly what is missing. Do not guess or pick a "reasonable default" silently.
4. **Respect ownership boundaries** (contract section 4):
   - Half 1: `src/disk.ts`, `src/wal-format.ts`, `src/kv.ts`, `src/checker.ts`, `src/execute.ts`, `test/half1/**`, `fixtures/**`.
   - Half 2: `src/prng.ts`, `src/generator.ts`, `src/runner.ts`, `src/shrink.ts`, `src/stats.ts`, `src/recovery-crash-counts.ts`, `src/story.ts`, `src/cli.ts`, `test/half2/**`, `test/helpers/**`.
   - Web & Server: `server/**`, `web/**`, `test/server/**`.
   - Half 2 calls Half 1 only through `execute()`. Half 1 must not import from Half 2.
5. **Do not edit `docs/contract.md` or `src/types.ts`** unless I explicitly tell you to. If I do, show me the diff, bump the contract version, and add a Decision Log row. Remind me to notify my teammate directly.
6. **Determinism:** inside the simulation (`disk.ts`, `wal-format.ts`, `kv.ts`, `checker.ts`, `execute.ts`) never use `Math.random()`, `Date.now()`, `new Date()`, `performance.now()`, `node:fs`, `process.env`, or network. Randomness exists only in `src/generator.ts` via `mulberry32`.
7. **Dependencies:** root runtime dependencies are `commander` and `picocolors` only; root dev dependencies are `tsx`, `vitest`, `@vitest/coverage-v8` (`2.1.9`), `@stryker-mutator/core` (`10.2.0`), `@stryker-mutator/vitest-runner` (`10.2.0`), `fast-check` (only under `test/`), `@biomejs/biome`, `typescript`, and `@types/node`. Web dependencies live in `web/package.json`. Ask before adding anything.
8. **Follow the exact behavior rules** in contract section 9 (disk semantics, byte formats, order of disk operations, recovery and copy-on-write WAL tail repair steps, checker rules 1–6 and v2 cross-recovery continuity). Order of disk operations matters; do not "optimize" it.
9. **Quality gate:** code must pass `npm run check` (root typecheck, `web/` typecheck, Biome check, and Vitest) and `npm run build --prefix web` when changing `web/` or `server/`. Verification scripts are `npm run coverage`, `npm run mutation`, and `npm run verify` (never hand-edit the generated portion of `docs/RESULTS.md`).
10. **When you finish a task,** list: files changed, which contract sections the code implements, and anything you were unsure about.
11. **If you notice a bug, ambiguity, or contradiction in the contract itself,** report it to me instead of working around it.

Confirm you have read the contract by summarizing, in 5 lines, the `execute()` signature, the six bug flag names, the five failure signatures, v1 vs v2 traces, and what "crash before disk op N" means. Then wait for my task.
