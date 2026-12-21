# CrashLab

CrashLab is a deterministic crash-consistency test harness for a small WAL-backed key-value store. It generates seeded workloads, injects a crash at a disk-operation boundary, recovers the store, checks invariants, and shrinks failures to a smaller reproducible trace. Five bug flags make common durability and recovery errors discoverable.

## Requirements

- Node.js 22.12 or later
- npm

## Run

```sh
npm ci
npm ci --prefix web
npm test
npm run check
```

Run the demo (the default bug is `ackBeforeFsync`), search for a particular bug, or check a saved seed with all bugs disabled:

```sh
npx tsx src/cli.ts --demo
npx tsx src/cli.ts --bug noCrcCheck --seeds 10000
npx tsx src/cli.ts --demo --fixed --seed 2
npx tsx src/cli.ts --exhaustive --fixed --seed 1 --ops 6
```

The demo writes a `TraceFile` to `out/trace.json`. Open the web app (below) and use **Load trace.json** on the Replay screen to step through it. Loading and replaying a local file stays in your browser. Running Shrink or Compare sends the currently open trace to the CrashLab server.

`--exhaustive --fixed --seed <n> --ops <1-6>` checks every crash boundary and every legal pending-operation outcome for the generated small trace, including checkpoint paths. A pass establishes correctness only for that finite workload under this simulator. The CLI also supports `--bug`, `--seed`, `--seeds`, `--ops`, `--out`, `--stats`, `--full`, and `--fixed`.

## Web app

`web/` is a Vite + React app and `server/` is a small Node server that runs the same search, shrink and replay code as the CLI. Screens: Run (search for a failure), Replay (step through a crash byte by byte), Shrink, Stats and Compare (same trace with and without the bug).

Replay reads a selected `trace.json` locally; that file is not uploaded just by loading or replaying it. Shrink and Compare send the current trace to the CrashLab server when those actions are run.
Shrink and Compare operate on the trace currently open in Replay.

```sh
npm ci
npm ci --prefix web
npx tsx server/precompute.ts      # writes server/generated/stats.json (10,000 seeds, about 30 seconds)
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

Measured with `npx tsx src/cli.ts --stats --full --seeds 10000` using the default 200-op generator limit. These rates are specific to the seeded generator and the first 10,000 seeds.

| Bug flag | Failure rate | First failing seed | Signature | Original ops | Minimized ops |
|---|---:|---:|---|---:|---:|
| `ackBeforeFsync` | 26.53% | 2 | `STALE_VALUE` | 174 | 2 |
| `noCrcCheck` | 23.94% | 2 | `PHANTOM_KEY` | 174 | 1 |
| `truncateBeforeSnapshotDurable` | 22.40% | 1 | `STALE_VALUE` | 163 | 4 |
| `noDirFsyncAfterRename` | 13.48% | 2 | `ACKED_KEY_LOST` | 174 | 2 |
| `snapshotInPlace` | 4.05% | 2 | `RECOVERY_CRASHED` | 174 | 2 |

The mutation-style test also confirms each bug is detected within 10,000 seeds. With every bug flag disabled, the suite finds no failure across the first 2,000 generated seeds.

## Known limitations

- The fake disk is a simple append-only model with three file names. It has no directories, bit rot, or metadata semantics beyond `rename`.
- The model is single-threaded, allows one crash per run, and does not inject crashes during recovery.
- Crash points and torn writes are limited to those represented by the model.
- Compare's two runs crash before the same disk operation number, which may be a different logical step when a bug changes operation order.
- Files are tracked by name, not file identity; there are no open handles or inode-reuse semantics after replacing a file by rename.
- Finding no failure in a search does not prove that the database is correct.

## Contributors

- **Hrithik** — Half 2, test machinery.
- **Cold Lich** — Half 1, system under test.

