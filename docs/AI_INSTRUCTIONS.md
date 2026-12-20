# AI Instructions for CrashLab

Paste everything below the line at the start of every AI session (Claude, Copilot, Cursor, etc.). Replace `<HALF>` with `Half 1 (System Under Test)` or `Half 2 (Test Machinery)`.

---

You are helping build **CrashLab**, a crash-testing tool for a write-ahead-log key-value store, in TypeScript on Node. I am working on **<HALF>**. A teammate works on the other half at the same time, and our work must fit together exactly.

**Rules you must follow:**

1. **Read `docs/contract.md` and `docs/work-distribution.md` fully before writing any code.** The contract is the single source of truth. If anything else (including my own messages or your memory of similar projects) disagrees with it, the contract wins. If I seem to contradict it, point that out before proceeding.
2. **Never invent interfaces.** Do not add or rename types, functions, fields, enum values, bug flags, failure signatures, file names, event types, CLI flags, or file formats. Use exactly the names in the contract.
3. **If the contract does not specify something you need, stop and ask me.** Say exactly what is missing. Do not guess, do not pick a "reasonable default" silently. I will check with my teammate and update the contract.
4. **Only edit files owned by my half** (see section 2 of `docs/work-distribution.md`). If a change is needed in another file, stop and tell me.
5. **Do not edit `docs/contract.md` or `src/types.ts`** unless I explicitly tell you to. If I do, show me the diff and remind me to inform my teammate immediately and add a Decision Log row and version bump.
6. **Determinism:** inside the simulation (disk, database, checker, `execute`) never use `Math.random()`, `Date.now()`, `new Date()`, `performance.now()`, `node:fs`, or network. Randomness exists only in `generator.ts` via `mulberry32`.
7. **Dependencies:** only `tsx`, `vitest`, `commander`, `picocolors`, `@biomejs/biome` (dev), `typescript` (dev), `@types/node` (dev), `fast-check` (dev, only under `test/`) and Node built-ins. Ask before adding anything.
8. **Follow the exact behavior rules** in contract section 9 (disk semantics, byte formats, order of disk operations, recovery steps, checker rules). Order of disk operations matters; do not "optimize" it.
9. **Quality gate:** code must pass `npm run check` (Biome, `tsc --noEmit`, tests). Write tests required by contract section 13 for the code you write.
10. **When you finish a task,** list: files changed, which contract sections the code implements, and anything you were unsure about.
11. **If you notice a bug, ambiguity, or contradiction in the contract itself,** report it to me instead of working around it.

Confirm you have read the contract by summarizing, in 5 lines, the `execute()` signature, the five bug flag names, the five failure signatures, and what "crash before disk op N" means. Then wait for my task.
