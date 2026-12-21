import { readFile } from "node:fs/promises";
import {
  type IncomingMessage,
  type ServerResponse,
  createServer,
} from "node:http";
import { extname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { execute } from "../src/execute.js";
import { failureStory } from "../src/story.js";
import type {
  BugFlags,
  CrashDecision,
  Op,
  Trace,
  TraceV1,
  TraceV2,
} from "../src/types.js";

const BUG_KEYS = [
  "ackBeforeFsync",
  "noCrcCheck",
  "truncateBeforeSnapshotDurable",
  "noDirFsyncAfterRename",
  "snapshotInPlace",
  "noWalTailRepair",
] as const satisfies readonly (keyof BugFlags)[];
const MAX_SEEDS = 10_000;
const MAX_OPS = 200;
const MAX_BODY_BYTES = 256 * 1024;
const JOB_TIMEOUT_MS = 60_000;
const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
} as const;
const DIST_DIRECTORY = fileURLToPath(new URL("../web/dist/", import.meta.url));
const STATS_FILE = fileURLToPath(
  new URL("./generated/stats.json", import.meta.url),
);

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

type WorkerResponse =
  | { ok: true; value: unknown }
  | { ok: false; status: number; error: string };

export type WorkerRequest =
  | {
      kind: "search";
      bugs: BugFlags;
      firstSeed: number;
      seedCount: number;
      maxOps: number;
    }
  | { kind: "shrink"; trace: Trace; bugs: BugFlags };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBugs(value: unknown): BugFlags {
  if (!isRecord(value)) {
    throw new ApiError("bugs must be an object");
  }
  for (const key of Object.keys(value)) {
    if (!(BUG_KEYS as readonly string[]).includes(key)) {
      throw new ApiError(`bugs contains unknown flag: ${key}`);
    }
  }
  const flag = (key: keyof BugFlags): boolean => {
    const item = value[key];
    if (typeof item !== "boolean") {
      throw new ApiError(`bugs.${key} must be a boolean`);
    }
    return item;
  };
  return {
    ackBeforeFsync: flag("ackBeforeFsync"),
    noCrcCheck: flag("noCrcCheck"),
    truncateBeforeSnapshotDurable: flag("truncateBeforeSnapshotDurable"),
    noDirFsyncAfterRename: flag("noDirFsyncAfterRename"),
    snapshotInPlace: flag("snapshotInPlace"),
    noWalTailRepair:
      value.noWalTailRepair === undefined ? false : flag("noWalTailRepair"),
  };
}

function parseInteger(
  value: unknown,
  name: string,
  minimum: number,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new ApiError(
      `${name} must be an integer between ${minimum} and ${maximum}`,
    );
  }
  return value;
}

function printableAscii(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 64 &&
    [...value].every((char) => {
      const code = char.charCodeAt(0);
      return code >= 0x20 && code <= 0x7e;
    })
  );
}

function parseSeed(value: unknown): number | null {
  if (
    value !== null &&
    (typeof value !== "number" || !Number.isSafeInteger(value))
  ) {
    throw new ApiError("trace.seed must be null or a safe integer");
  }
  return value;
}

function parseOps(value: unknown, name: string): Op[] {
  if (!Array.isArray(value)) {
    throw new ApiError(`${name} must be an array`);
  }
  const ops: Op[] = [];
  value.forEach((op, index) => {
    if (!isRecord(op)) {
      throw new ApiError(`${name}[${index}] must be an object`);
    }
    if (op.type === "put") {
      if (!printableAscii(op.key)) {
        throw new ApiError(
          `${name}[${index}].key must be 1-64 printable ASCII characters`,
        );
      }
      if (!printableAscii(op.value)) {
        throw new ApiError(
          `${name}[${index}].value must be 1-64 printable ASCII characters`,
        );
      }
      ops.push({ type: "put", key: op.key, value: op.value });
    } else if (op.type !== "checkpoint") {
      throw new ApiError(`${name}[${index}] has an unknown type`);
    } else {
      ops.push({ type: "checkpoint" });
    }
  });
  return ops;
}

function parseCrashDecisions(value: unknown, name: string): CrashDecision[] {
  if (!Array.isArray(value)) {
    throw new ApiError(`${name} must be an array`);
  }
  const crashDecisions: CrashDecision[] = [];
  value.forEach((decision, index) => {
    if (
      !isRecord(decision) ||
      (decision.keep !== "all" &&
        decision.keep !== "none" &&
        decision.keep !== "torn")
    ) {
      throw new ApiError(`${name}[${index}] has an invalid keep`);
    }
    if (
      decision.tornBytes !== undefined &&
      (typeof decision.tornBytes !== "number" ||
        !Number.isSafeInteger(decision.tornBytes) ||
        decision.tornBytes < 0)
    ) {
      throw new ApiError(
        `${name}[${index}].tornBytes must be a non-negative integer`,
      );
    }
    crashDecisions.push({
      keep: decision.keep,
      ...(decision.tornBytes === undefined
        ? {}
        : { tornBytes: decision.tornBytes }),
    });
  });
  return crashDecisions;
}

function parseTrace(value: unknown): Trace {
  if (
    !isRecord(value) ||
    (value.traceVersion !== 1 && value.traceVersion !== 2)
  ) {
    throw new ApiError("trace must be a version 1 or 2 trace object");
  }
  const seed = parseSeed(value.seed);

  if (value.traceVersion === 1) {
    const crashBeforeDiskOp = parseInteger(
      value.crashBeforeDiskOp,
      "trace.crashBeforeDiskOp",
      0,
    );
    const ops = parseOps(value.ops, "trace.ops");
    if (ops.length > MAX_OPS) {
      throw new ApiError(
        `trace.ops must contain at most ${MAX_OPS} operations`,
      );
    }
    return {
      traceVersion: 1,
      seed,
      ops,
      crashBeforeDiskOp,
      crashDecisions: parseCrashDecisions(
        value.crashDecisions,
        "trace.crashDecisions",
      ),
    };
  }

  if (!Array.isArray(value.cycles) || value.cycles.length === 0) {
    throw new ApiError("trace.cycles must be a non-empty array");
  }
  const cycles: TraceV2["cycles"] = [];
  let totalOps = 0;
  value.cycles.forEach((cycle, index) => {
    if (!isRecord(cycle)) {
      throw new ApiError(`trace.cycles[${index}] must be an object`);
    }
    const name = `trace.cycles[${index}]`;
    const ops = parseOps(cycle.ops, `${name}.ops`);
    totalOps += ops.length;
    if (totalOps > MAX_OPS) {
      throw new ApiError(
        `trace.cycles must contain at most ${MAX_OPS} total operations`,
      );
    }
    const crashBeforeDiskOp = parseInteger(
      cycle.crashBeforeDiskOp,
      `${name}.crashBeforeDiskOp`,
      0,
    );
    if (!Array.isArray(cycle.recoveryCrashes)) {
      throw new ApiError(`${name}.recoveryCrashes must be an array`);
    }
    const recoveryCrashes: TraceV2["cycles"][number]["recoveryCrashes"] = [];
    cycle.recoveryCrashes.forEach((recoveryCrash, recoveryIndex) => {
      if (!isRecord(recoveryCrash)) {
        throw new ApiError(
          `${name}.recoveryCrashes[${recoveryIndex}] must be an object`,
        );
      }
      const recoveryName = `${name}.recoveryCrashes[${recoveryIndex}]`;
      recoveryCrashes.push({
        crashBeforeDiskOp: parseInteger(
          recoveryCrash.crashBeforeDiskOp,
          `${recoveryName}.crashBeforeDiskOp`,
          0,
        ),
        crashDecisions: parseCrashDecisions(
          recoveryCrash.crashDecisions,
          `${recoveryName}.crashDecisions`,
        ),
      });
    });
    cycles.push({
      ops,
      crashBeforeDiskOp,
      crashDecisions: parseCrashDecisions(
        cycle.crashDecisions,
        `${name}.crashDecisions`,
      ),
      recoveryCrashes,
    });
  });
  return {
    traceVersion: 2,
    seed,
    cycles,
  };
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > MAX_BODY_BYTES) {
      throw new ApiError("Request body is too large", 400);
    }
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new ApiError("Request body must be valid JSON");
  }
}

function sendJson(
  response: ServerResponse,
  status: number,
  value: unknown,
): void {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  response.end(body);
}

function runWorker(request: WorkerRequest): Promise<unknown> {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const timers: NodeJS.Timeout[] = [];
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      for (const timer of timers) clearTimeout(timer);
      callback();
    };

    let worker: Worker;
    try {
      worker = new Worker(new URL("./worker.ts", import.meta.url), {
        workerData: request,
      });
    } catch (error) {
      finish(() =>
        rejectPromise(
          error instanceof Error ? error : new Error(String(error)),
        ),
      );
      return;
    }

    const timer = setTimeout(() => {
      void worker.terminate();
      finish(() =>
        rejectPromise(
          new ApiError("The run took too long and was stopped", 504),
        ),
      );
    }, JOB_TIMEOUT_MS);
    timers.push(timer);

    worker.once("message", (message: WorkerResponse) => {
      void worker.terminate();
      finish(() => {
        if (message.ok) {
          resolvePromise(message.value);
        } else {
          rejectPromise(new ApiError(message.error, message.status));
        }
      });
    });
    worker.once("error", (error) => {
      finish(() => rejectPromise(error));
    });
    worker.once("exit", (code) => {
      if (code !== 0) {
        finish(() =>
          rejectPromise(new Error(`Worker exited with code ${code}`)),
        );
      }
    });
  });
}

function responseWithStory(trace: Trace, bugs: BugFlags) {
  const output = execute(trace, bugs);
  return {
    ...output,
    story: output.result.passed
      ? null
      : failureStory(
          trace,
          output.events,
          output.result,
          output.crashedMidWorkload,
        ),
  };
}

async function handleApi(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  runTask: (request: WorkerRequest) => Promise<unknown>,
  statsFile: string,
): Promise<void> {
  if (request.method === "GET" && pathname === "/api/stats") {
    try {
      const contents = await readFile(statsFile, "utf8");
      sendJson(response, 200, JSON.parse(contents) as unknown);
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") {
        throw new ApiError("Stats have not been precomputed", 503);
      }
      throw new ApiError(
        `Could not read precomputed stats: ${error instanceof Error ? error.message : String(error)}`,
        500,
      );
    }
    return;
  }

  if (request.method !== "POST") {
    throw new ApiError("Not found", 404);
  }
  const body = await readJson(request);
  if (!isRecord(body)) {
    throw new ApiError("Request body must be an object");
  }

  if (pathname === "/api/search") {
    const bugs = parseBugs(body.bugs);
    const firstSeed = parseInteger(body.firstSeed, "firstSeed", 0);
    const seedCount = parseInteger(body.seedCount, "seedCount", 1, MAX_SEEDS);
    const maxOps = parseInteger(body.maxOps, "maxOps", 1, MAX_OPS);
    sendJson(
      response,
      200,
      await runTask({
        kind: "search",
        bugs,
        firstSeed,
        seedCount,
        maxOps,
      }),
    );
    return;
  }

  if (pathname === "/api/replay") {
    const trace = parseTrace(body.trace);
    const bugs = parseBugs(body.bugs);
    try {
      sendJson(response, 200, responseWithStory(trace, bugs));
    } catch (error) {
      throw new ApiError(
        error instanceof Error ? error.message : String(error),
        400,
      );
    }
    return;
  }

  if (pathname === "/api/shrink") {
    const trace = parseTrace(body.trace);
    const bugs = parseBugs(body.bugs);
    sendJson(response, 200, await runTask({ kind: "shrink", trace, bugs }));
    return;
  }

  if (pathname === "/api/compare") {
    const trace = parseTrace(body.trace);
    const bugs = parseBugs(body.bugs);
    try {
      sendJson(response, 200, {
        selected: responseWithStory(trace, bugs),
        fixed: responseWithStory(trace, {
          ackBeforeFsync: false,
          noCrcCheck: false,
          truncateBeforeSnapshotDurable: false,
          noDirFsyncAfterRename: false,
          snapshotInPlace: false,
          noWalTailRepair: false,
        }),
      });
    } catch (error) {
      throw new ApiError(
        error instanceof Error ? error.message : String(error),
        400,
      );
    }
    return;
  }

  throw new ApiError("Not found", 404);
}

const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

export function resolveStaticFilePath(
  distDirectory: string,
  pathname: string,
): string {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    throw new ApiError("Invalid URL path", 400);
  }
  const requestedPath = decodedPath === "/" ? "/index.html" : decodedPath;
  const filePath = resolve(distDirectory, `.${requestedPath}`);
  const relPath = relative(distDirectory, filePath);
  if (
    relPath.startsWith(`..${sep}`) ||
    relPath === ".." ||
    relPath.startsWith(sep)
  ) {
    throw new ApiError("Not found", 404);
  }
  return filePath;
}

async function serveStatic(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  distDirectory: string,
): Promise<void> {
  const filePath = resolveStaticFilePath(distDirectory, pathname);

  let contents: Buffer;
  let resolvedPath = filePath;
  try {
    contents = await readFile(filePath);
  } catch (error) {
    if (!isRecord(error) || error.code !== "ENOENT") {
      throw error;
    }
    if (extname(pathname) !== "") {
      throw new ApiError("Not found", 404);
    }
    resolvedPath = resolve(distDirectory, "index.html");
    try {
      contents = await readFile(resolvedPath);
    } catch (fallbackError) {
      if (isRecord(fallbackError) && fallbackError.code === "ENOENT") {
        throw new ApiError("Web app has not been built", 404);
      }
      throw fallbackError;
    }
  }

  response.writeHead(200, {
    ...SECURITY_HEADERS,
    "content-type":
      CONTENT_TYPES[extname(resolvedPath)] ?? "application/octet-stream",
    "content-length": contents.length,
    "cache-control": resolvedPath.endsWith("index.html")
      ? "no-cache"
      : "public, max-age=3600",
  });
  if (request.method === "HEAD") {
    response.end();
  } else {
    response.end(contents);
  }
}

export interface ServerOptions {
  distDirectory?: string;
  statsFile?: string;
  workerRunner?: (request: WorkerRequest) => Promise<unknown>;
}

export function createAppServer(options: ServerOptions = {}) {
  const distDirectory = options.distDirectory ?? DIST_DIRECTORY;
  const statsFile = options.statsFile ?? STATS_FILE;
  const workerRunner = options.workerRunner ?? runWorker;
  let workerBusy = false;

  const runTask = async (task: WorkerRequest): Promise<unknown> => {
    if (workerBusy) {
      throw new ApiError("A search or shrink is already running", 429);
    }
    workerBusy = true;
    try {
      return await workerRunner(task);
    } finally {
      workerBusy = false;
    }
  };

  return createServer((request, response) => {
    void (async () => {
      try {
        const url = new URL(request.url ?? "/", "http://localhost");
        if (
          (request.method === "GET" || request.method === "HEAD") &&
          url.pathname === "/healthz"
        ) {
          if (request.method === "HEAD") {
            response.writeHead(200, { "cache-control": "no-store" });
            response.end();
          } else {
            sendJson(response, 200, { status: "ok" });
          }
        } else if (url.pathname.startsWith("/api/")) {
          await handleApi(request, response, url.pathname, runTask, statsFile);
        } else if (request.method === "GET" || request.method === "HEAD") {
          await serveStatic(request, response, url.pathname, distDirectory);
        } else {
          throw new ApiError("Not found", 404);
        }
      } catch (error) {
        if (response.headersSent) {
          response.destroy(error instanceof Error ? error : undefined);
          return;
        }
        const status = error instanceof ApiError ? error.status : 500;
        sendJson(response, status, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const port = parseInteger(
    Number(process.env.PORT ?? 3000),
    "PORT",
    1,
    65_535,
  );
  const server = createAppServer();
  server.listen(port, () => {
    console.log(`CrashLab server listening on port ${port}`);
  });
  const shutdown = (): void => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
