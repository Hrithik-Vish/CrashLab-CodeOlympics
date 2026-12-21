# CrashLab

CrashLab is a deterministic crash-consistency test harness for a small WAL-backed key-value store. It generates seeded workloads, injects crashes at disk-operation boundaries, recovers the store, checks invariants, and shrinks failures to smaller reproducible traces. Six bug flags make common durability and recovery errors discoverable.

## Requirements

- Node.js 22.12 or later
- npm

## Run

```sh
npm ci
npm ci --prefix web
npm test
npm run check
npm run verify
```

Run the demo (the default bug is `ackBeforeFsync`), search for a particular bug, or check a saved seed with all bugs disabled:

```sh
npx tsx src/cli.ts --demo
npx tsx src/cli.ts --bug noCrcCheck --seeds 10000
npx tsx src/cli.ts --demo --fixed --seed 2
npx tsx src/cli.ts --exhaustive --fixed --seed 1 --ops 6
```

The demo writes a `TraceFile` to `out/trace.json`. Open the web app (below) and use **Load trace.json** on the Replay screen to step through it. Loading and replaying a local file stays in your browser. Running Shrink or Compare sends the currently open trace to the CrashLab server.

`--exhaustive --fixed --seed <n> --ops <1-6>` checks every crash boundary and every legal pending-operation outcome for the generated small trace, including checkpoint paths. A pass means no failures were found in those enumerated cases; it is not proof that the store is correct. The CLI also supports `--bug`, `--seed`, `--seeds`, `--ops`, `--out`, `--stats`, `--full`, and `--fixed`.

The generator's default `mixed` mode chooses between compatible v1 traces and randomized v2 multi-cycle traces. Statistics force separate v1 and v2 cohorts with the same seed range, so v1 failure rates remain comparable across versions. V2 generation randomizes operations, cycles, workload crashes, torn lengths, and recovery interruptions. Recovery crash plans are reachable under the fixed store: when plans need a WAL repair path, the generator creates a torn tail and places the recovery crashes at reachable boundaries.

## Web app

`web/` is a Vite + React app and `server/` is a small Node server that runs the same search, shrink and replay code as the CLI. Screens: Run (search for a failure), Replay (step through a crash byte by byte), Shrink, Stats and Compare (same trace with and without the bug). Server replay, shrink, and compare endpoints accept both v1 and v2 traces, including v2 recovery interruptions.

Replay reads a selected `trace.json` locally; that file is not uploaded just by loading or replaying it. Shrink and Compare send the current trace to the CrashLab server when those actions are run.
Shrink and Compare operate on the trace currently open in Replay.

```sh
npm ci
npm ci --prefix web
npx tsx server/precompute.ts      # writes separate 10,000-seed v1/v2 cohorts and v2 recovery coverage
npm run dev --prefix web          # http://localhost:5173, proxies /api to port 3000
npx tsx server/index.ts           # in a second terminal, serves the API on port 3000
```

Production is one process: build the app, then start the server, which also serves `web/dist`.

```sh
npm run build --prefix web
PORT=3000 npx tsx server/index.ts
```

Searches run in a worker thread, one at a time (a second request gets 429), with limits of 10,000 seeds and 200 ops. A run that takes longer than 60 seconds is stopped with a 504. Request bodies are capped at 256 KB, responses carry a content security policy, and the server shuts down cleanly on SIGTERM. `GET` and `HEAD /healthz` answer immediately and are cheap enough for an uptime ping.

The tabs live in the URL hash (`#run`, `#replay`, `#shrink`, `#stats`, `#compare`), so a screen can be linked and survives a refresh. Replay opens with the bundled demo trace.

### Deploying on Render

One Web Service, with these settings:

| Setting | Value |
| --- | --- |
| Environment variable | `NODE_VERSION=24` |
| Build command | `npm ci --include=dev && npm ci --include=dev --prefix web && npm run build --prefix web && npx tsx server/precompute.ts` |
| Start command | `npx tsx server/index.ts` |
| Health check path | `/healthz` |

The free tier sleeps after idle time. To keep it awake, have an external pinger (for example cron-job.org) request `/healthz` every 5 minutes.

## Results

Run `npm run verify` to generate the reproducible report at [docs/RESULTS.md](docs/RESULTS.md). The latest report found no failures in 100,000 fixed-store seeded cases or 106,873 exhaustive crash/outcome cases, and all 1,000 full event-log comparisons matched. Bug rates and minimized traces are in the report. These finite results are not proof of correctness.

The report includes the first v2 `noWalTailRepair` failure and its minimized trace when found. The mutation score is recorded manually in [docs/RESULTS.md](docs/RESULTS.md); it is not produced by `npm run verify`.

The last completed mutation measurement was `70.72%` total (`76.16%` covered), from `npm run mutation -- --concurrency 4` at commit `e20c534647b9d0d279fc8fce2a219ae6cfa13d10` (1,803 mutants). It predates the current code commit; the current full run was cancelled before completion, so this is historical and not a score for the current code.

## Known limitations

- The fake disk is a simple append-only model with four file names. It has no directories, bit rot, or metadata semantics beyond `rename`.
- The model is single-threaded. V1 retains one crash per run; v2 supports multiple workload crash cycles and planned recovery interruptions.
- Crash points and torn writes are limited to those represented by the model.
- Compare's two runs crash before the same disk operation number, which may be a different logical step when a bug changes operation order.
- Files are tracked by name, not file identity; there are no open handles or inode-reuse semantics after replacing a file by rename.
- Finding no failure in a search does not prove that the database is correct.

## Contributors

- **Hrithik** — Half 2, test machinery.
- **Cold Lich** — Half 1, system under test.

