import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  ApiError,
  type WorkerRequest,
  createAppServer,
  resolveStaticFilePath,
} from "../../server/index.js";
import { execute } from "../../src/execute.js";

const servers: Array<ReturnType<typeof createAppServer>> = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
});

async function openServer(
  workerRunner?: (request: WorkerRequest) => Promise<unknown>,
) {
  const server = createAppServer(
    workerRunner === undefined ? {} : { workerRunner },
  );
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

describe("server endpoints", () => {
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
    const baseUrl = await openServer(workerRunner);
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
    const baseUrl = await openServer(async (request) => {
      if (
        request.kind === "shrink" &&
        execute(request.trace, request.bugs).result.passed
      ) {
        throw new ApiError("Trace passes with the selected bugs", 400);
      }
      return {};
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
});

describe("static path resolution", () => {
  it("rejects paths that escape the web distribution directory", () => {
    expect(() =>
      resolveStaticFilePath("C:\\static", "/../../secret.txt"),
    ).toThrow("Not found");
  });
});
