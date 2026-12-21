import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ApiError,
  type ServerOptions,
  type WorkerRequest,
  createAppServer,
  resolveStaticFilePath,
} from "../../server/index.js";
import { execute } from "../../src/execute.js";
import type { TraceV2 } from "../../src/types.js";

const servers: Array<ReturnType<typeof createAppServer>> = [];
const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function openServer(options: ServerOptions = {}) {
  const server = createAppServer(options);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

const validBugs = {
  ackBeforeFsync: false,
  noCrcCheck: false,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
  noWalTailRepair: false,
};

const passingTrace = {
  traceVersion: 1,
  seed: null,
  ops: [],
  crashBeforeDiskOp: 0,
  crashDecisions: [],
};

const failingV2Trace: TraceV2 = {
  traceVersion: 2,
  seed: 0,
  cycles: [
    {
      ops: [{ type: "put", key: "k0", value: "v0" }],
      crashBeforeDiskOp: 1,
      crashDecisions: [],
      recoveryCrashes: [],
    },
  ],
};

describe("server endpoints", () => {
  it("serves the precomputed version 2 stats unchanged", async () => {
    const directory = await mkdtemp(join(tmpdir(), "crashlab-stats-"));
    tempDirectories.push(directory);
    const statsFile = join(directory, "stats.json");
    const modeCounts = {
      fixed: 0,
      ackBeforeFsync: 0,
      noCrcCheck: 0,
      truncateBeforeSnapshotDurable: 0,
      noDirFsyncAfterRename: 0,
      snapshotInPlace: 0,
      noWalTailRepair: 0,
    };
    const report = {
      statsVersion: 2,
      full: false,
      maxOps: 200,
      versions: {
        v1: { seeds: 10_000, bugs: [] },
        v2: { seeds: 10_000, bugs: [] },
      },
      v2Coverage: {
        tracesWithPlannedRecoveryCrash: 5,
        tracesWithFiredRecoveryCrash: modeCounts,
        tracesReachingWalRepair: modeCounts,
        recoveryCrashesByBoundary: Array.from({ length: 6 }, (_, boundary) => ({
          boundary,
          planned: 0,
          firedByMode: modeCounts,
        })),
      },
    };
    await writeFile(statsFile, JSON.stringify(report), "utf8");
    const baseUrl = await openServer({ statsFile });

    const response = await fetch(`${baseUrl}/api/stats`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(report);
  });

  it("returns 400 for invalid search input", async () => {
    const baseUrl = await openServer();
    const response = await fetch(`${baseUrl}/api/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        bugs: validBugs,
        firstSeed: 0,
        seedCount: 10_001,
        maxOps: 200,
      }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringContaining("seedCount"),
    });
  });

  it("returns 429 when a worker request is already in progress", async () => {
    let releaseTask: (() => void) | undefined;
    const workerRunner = () =>
      new Promise<unknown>((resolve) => {
        releaseTask = () =>
          resolve({ failure: null, seedsTried: 1, story: null });
      });
    const baseUrl = await openServer({ workerRunner });
    const searchBody = {
      bugs: validBugs,
      firstSeed: 0,
      seedCount: 1,
      maxOps: 1,
    };

    const firstRequest = fetch(`${baseUrl}/api/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(searchBody),
    });
    while (releaseTask === undefined) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    const secondResponse = await fetch(`${baseUrl}/api/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(searchBody),
    });
    expect(secondResponse.status).toBe(429);

    releaseTask();
    expect((await firstRequest).status).toBe(200);
  });

  it("returns 400 when asked to shrink a passing trace", async () => {
    const baseUrl = await openServer({
      workerRunner: async (request) => {
        if (
          request.kind === "shrink" &&
          execute(request.trace, request.bugs).result.passed
        ) {
          throw new ApiError("Trace passes with the selected bugs", 400);
        }
        return {};
      },
    });
    const response = await fetch(`${baseUrl}/api/shrink`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trace: passingTrace, bugs: validBugs }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "Trace passes with the selected bugs",
    });
  });

  it("accepts version 2 traces for shrinking", async () => {
    const baseUrl = await openServer({
      workerRunner: async (request) => ({
        kind: request.kind,
        trace: request.kind === "shrink" ? request.trace : null,
      }),
    });
    const response = await fetch(`${baseUrl}/api/shrink`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trace: failingV2Trace, bugs: validBugs }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      kind: "shrink",
      trace: failingV2Trace,
    });
  });

  it("compares version 2 traces with selected and fixed bug flags", async () => {
    const baseUrl = await openServer();
    const response = await fetch(`${baseUrl}/api/compare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        trace: failingV2Trace,
        bugs: { ...validBugs, ackBeforeFsync: true },
      }),
    });
    const comparison = (await response.json()) as {
      selected: ReturnType<typeof execute>;
      fixed: ReturnType<typeof execute>;
    };

    expect(response.status).toBe(200);
    expect(comparison.selected.result).toMatchObject({
      passed: false,
      signature: "ACKED_KEY_LOST",
    });
    expect(comparison.fixed.result).toEqual({ passed: true });
  });

  it("validates nested version 2 recovery crash points", async () => {
    const baseUrl = await openServer({
      workerRunner: async () => {
        throw new Error("invalid traces must not reach the worker");
      },
    });
    const invalidTrace = {
      ...failingV2Trace,
      cycles: [
        {
          ...failingV2Trace.cycles[0],
          recoveryCrashes: [{ crashBeforeDiskOp: -1, crashDecisions: [] }],
        },
      ],
    };
    const response = await fetch(`${baseUrl}/api/shrink`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trace: invalidTrace, bugs: validBugs }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringContaining(
        "trace.cycles[0].recoveryCrashes[0].crashBeforeDiskOp",
      ),
    });
  });
});

describe("static path resolution", () => {
  it("rejects paths that escape the web distribution directory", () => {
    expect(() =>
      resolveStaticFilePath("C:\\static", "/../../secret.txt"),
    ).toThrow("Not found");
  });
});
