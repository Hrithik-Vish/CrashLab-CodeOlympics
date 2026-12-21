import { describe, expect, it } from "vitest";
import { execute } from "../../src/execute.js";
import { getFiredRecoveryCrashCounts } from "../../src/recovery-crash-counts.js";
import type { BugFlags, TraceV2 } from "../../src/types.js";

const ALL_OFF: BugFlags = {
  ackBeforeFsync: false,
  noCrcCheck: false,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
  noWalTailRepair: false,
};

describe("execute multi-crash traces", () => {
  it("retries WAL tail repair across multiple reachable recovery crashes", () => {
    const trace: TraceV2 = {
      traceVersion: 2,
      seed: null,
      cycles: [
        {
          ops: [
            { type: "put", key: "safe", value: "v1" },
            { type: "put", key: "torn", value: "v2" },
          ],
          crashBeforeDiskOp: 3,
          crashDecisions: [{ keep: "torn", tornBytes: 1 }],
          recoveryCrashes: [
            {
              crashBeforeDiskOp: 2,
              crashDecisions: [{ keep: "all" }, { keep: "all" }],
            },
            { crashBeforeDiskOp: 1, crashDecisions: [] },
          ],
        },
        {
          ops: [
            { type: "checkpoint" },
            { type: "put", key: "later", value: "v3" },
          ],
          crashBeforeDiskOp: 20,
          crashDecisions: [],
          recoveryCrashes: [],
        },
        {
          ops: [{ type: "put", key: "last", value: "v4" }],
          crashBeforeDiskOp: 2,
          crashDecisions: [],
          recoveryCrashes: [],
        },
      ],
    };

    const output = execute(trace, ALL_OFF);
    const crashes = output.events.filter((event) => event.type === "crash");
    const recoveries = output.events.filter(
      (event) => event.type === "recover" && event.ok,
    );

    expect(output.result).toEqual({ passed: true });
    expect(crashes).toHaveLength(5);
    expect(crashes[1]).toMatchObject({
      type: "crash",
      outcomes: [
        { kind: "truncate", target: "wal.tmp", applied: "all" },
        { kind: "write", target: "wal.tmp", applied: "all" },
      ],
    });
    expect(crashes[2]).toMatchObject({
      type: "crash",
      outcomes: [{ kind: "truncate", target: "wal.tmp", applied: "none" }],
    });
    expect(recoveries).toMatchObject([
      { type: "recover", ok: true, state: { safe: "v1" } },
      { type: "recover", ok: true, state: { safe: "v1", later: "v3" } },
      {
        type: "recover",
        ok: true,
        state: { safe: "v1", later: "v3", last: "v4" },
      },
    ]);
    expect(
      output.events
        .filter((event) => event.type === "ack")
        .map((event) => event.opIndex),
    ).toEqual([0, 3, 4]);
  });

  it("records a recovery crash scheduled at the end of tail repair", () => {
    const trace: TraceV2 = {
      traceVersion: 2,
      seed: null,
      cycles: [
        {
          ops: [
            { type: "put", key: "safe", value: "v1" },
            { type: "put", key: "torn", value: "v2" },
          ],
          crashBeforeDiskOp: 3,
          crashDecisions: [{ keep: "torn", tornBytes: 1 }],
          recoveryCrashes: [{ crashBeforeDiskOp: 5, crashDecisions: [] }],
        },
      ],
    };

    const output = execute(trace, ALL_OFF);

    expect(output.result).toEqual({ passed: true });
    expect(
      output.events.filter((event) => event.type === "crash"),
    ).toHaveLength(2);
    expect(
      output.events.filter((event) => event.type === "recover" && event.ok),
    ).toMatchObject([{ type: "recover", ok: true, state: { safe: "v1" } }]);
  });

  it("ignores an unreachable recovery crash and continues with later cycles", () => {
    const trace: TraceV2 = {
      traceVersion: 2,
      seed: null,
      cycles: [
        {
          ops: [{ type: "put", key: "base", value: "v1" }],
          crashBeforeDiskOp: 2,
          crashDecisions: [],
          recoveryCrashes: [
            { crashBeforeDiskOp: 1, crashDecisions: [] },
            { crashBeforeDiskOp: 0, crashDecisions: [] },
          ],
        },
        {
          ops: [{ type: "put", key: "later", value: "v2" }],
          crashBeforeDiskOp: 2,
          crashDecisions: [],
          recoveryCrashes: [],
        },
      ],
    };

    const output = execute(trace, ALL_OFF);

    expect(output.result).toEqual({ passed: true });
    expect(getFiredRecoveryCrashCounts(trace, output)).toEqual([0, 0]);
    expect(
      output.events.filter((event) => event.type === "crash"),
    ).toHaveLength(2);
    expect(
      output.events.filter((event) => event.type === "recover" && event.ok),
    ).toMatchObject([
      { type: "recover", state: { base: "v1" } },
      { type: "recover", state: { base: "v1", later: "v2" } },
    ]);
  });

  it("marks an interrupted checkpoint as a workload crash", () => {
    const trace: TraceV2 = {
      traceVersion: 2,
      seed: null,
      cycles: [
        {
          ops: [
            { type: "put", key: "safe", value: "v1" },
            { type: "checkpoint" },
          ],
          crashBeforeDiskOp: 4,
          crashDecisions: [{ keep: "all" }, { keep: "all" }],
          recoveryCrashes: [],
        },
      ],
    };

    const output = execute(trace, ALL_OFF);

    expect(output.crashedMidWorkload).toBe(true);
    expect(output.result).toEqual({ passed: true });
    expect(
      output.events.filter((event) => event.type === "recover" && event.ok),
    ).toMatchObject([{ type: "recover", ok: true, state: { safe: "v1" } }]);
  });

  it("preserves the first failure when a later cycle's recovery also fails", () => {
    const bugs: BugFlags = {
      ...ALL_OFF,
      ackBeforeFsync: true,
      snapshotInPlace: true,
    };
    const trace: TraceV2 = {
      traceVersion: 2,
      seed: null,
      cycles: [
        {
          ops: [
            { type: "put", key: "durable", value: "v1" },
            { type: "put", key: "lost", value: "v2" },
          ],
          crashBeforeDiskOp: 3,
          crashDecisions: [{ keep: "none" }],
          recoveryCrashes: [],
        },
        {
          ops: [{ type: "checkpoint" }],
          crashBeforeDiskOp: 2,
          crashDecisions: [{ keep: "all" }, { keep: "torn", tornBytes: 1 }],
          recoveryCrashes: [],
        },
      ],
    };

    const output = execute(trace, bugs);

    expect(output.result).toMatchObject({
      passed: false,
      signature: "ACKED_KEY_LOST",
      key: "lost",
    });
    expect(
      output.events.filter((event) => event.type === "recover" && !event.ok),
    ).toMatchObject([
      { type: "recover", ok: false, error: "INVALID_SNAPSHOT" },
    ]);
  });
});
