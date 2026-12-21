# Web App and Deployment

CrashLab includes a React 18 + Vite 6 web app under [`web/`](../web) backed by the Node HTTP server under [`server/`](../server). It executes the exact same simulation, search, shrink, and narrative code as the CLI.

## Screens (Hash-Routed)

Tabs live in the URL hash so each screen can be bookmarked and survives refreshes:

| Hash | Screen | Purpose |
|---|---|---|
| `#run` | **Run** | Configure bug flags, starting seed, seed count (up to `10,000`), and `maxOps` (up to `200`). Calls `POST /api/search`; if a failure is found, loads it directly into Replay. |
| `#replay` | **Replay** | Step through a `TraceFile` event by event, inspect crash outcomes and recovered state, and read the plain-words failure story. Opens with the bundled [`demo/trace.json`](../demo/trace.json) (`seed 2`, `ackBeforeFsync`) and supports loading any local `trace.json` file (both `v1` and `v2`, including 5-flag legacy files). |
| `#shrink` | **Shrink** | Sends the currently open failing trace in Replay to `POST /api/shrink`, replacing it with the minimized trace and updated stats. |
| `#stats` | **Stats** | Fetches `GET /api/stats` (`statsVersion: 2`), showing separate `v1` and `v2` failure-rate tables, expandable minimized traces, planned vs fired recovery crashes by boundary (`0..5`), and WAL-repair reachability by mode. |
| `#compare` | **Compare** | Sends the currently open trace to `POST /api/compare` and displays the selected-bug run alongside the fixed-store run, highlighting the first diverging event. |

### Privacy Model

- Loading and stepping through a local `trace.json` on **Replay** happens entirely in your browser — nothing is uploaded just by opening it.
- Clicking **Shrink** or **Compare** sends the currently open trace to the CrashLab server for execution.
- **Run** and **Stats** talk to the CrashLab server (`/api/search` and `/api/stats`).

## Local Development

Two terminals (or run the single-process production mode below):

```sh
# 1. Install dependencies (root + web)
npm ci
npm ci --prefix web

# 2. Precompute stats (required for the #stats screen; writes server/generated/stats.json)
npx tsx server/precompute.ts

# 3. Terminal 1 — API server on port 3000
npx tsx server/index.ts

# 4. Terminal 2 — Vite dev server on http://localhost:5173 (proxies /api -> :3000)
npm run dev --prefix web
```

[`server/precompute.ts`](../server/precompute.ts) runs `collectStats(10_000, { maxOps: 200 }, true)` and writes `server/generated/stats.json` (ignored by Biome). If that file is missing, `GET /api/stats` responds with `503` and the Stats screen prompts you to run the precompute script.

## Single-Process Production Build

The Node server serves static assets from `web/dist/` and falls back to `index.html` for extensionless paths:

```sh
npm run build --prefix web
PORT=3000 npx tsx server/index.ts
```

### Environment Variables and Lifecycle

- `PORT`: Listening port (`1..65535`, defaults to `3000`).
- Graceful shutdown: listens for `SIGTERM` and `SIGINT`, calls `server.close()`, and exits cleanly (with a 5-second unref'd fallback timer).
- Health check: `GET /healthz` (`200 { "status": "ok" }`) and `HEAD /healthz` (`200`).
- Operational limits (256 KB body cap, single worker thread with `429`, 60s timeout with `504`, security headers/CSP): see [cli-and-api.md](./cli-and-api.md#operational-limits-and-security-defaults).

## Deploying on Render

Deploy as a single Web Service:

| Setting | Value |
|---|---|
| Environment variable | `NODE_VERSION=24` |
| Build command | `npm ci --include=dev && npm ci --include=dev --prefix web && npm run build --prefix web && npx tsx server/precompute.ts` |
| Start command | `npx tsx server/index.ts` |
| Health check path | `/healthz` |

On the Render free tier, idle instances spin down. To keep the service warm, configure an external uptime pinger (for example `cron-job.org`) to request `/healthz` every 5 minutes.
