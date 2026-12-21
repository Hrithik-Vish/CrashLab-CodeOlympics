import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { execute } from "../../src/execute.js";
import { shrink } from "../../src/shrink.js";
import type { BugFlags, Op, Trace, TraceV1 } from "../../src/types.js";
import { traceArbitrary } from "../helpers/trace-arbitrary.js";

vi.mock("../../src/execute.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/execute.js")>();
  return { execute: vi.fn(actual.execute) };
});

const BUGGY: BugFlags = {
  ackBeforeFsync: true,
  noCrcCheck: false,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
  noWalTailRepair: false,
};
const CORRUPT: BugFlags = {
  ackBeforeFsync: true,
  noCrcCheck: true,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
  noWalTailRepair: false,
};

function put(key: string, value = "v"): Op {
  return { type: "put", key, value };
}

function expectTraceV1(trace: Trace): TraceV1 {
  if (trace.traceVersion !== 1) {
    throw new Error("expected a version 1 trace");
  }
  return trace;
}

const failing: TraceV1 = {
  traceVersion: 1,
  seed: 42,
  ops: [put("k0", "v1")],
  crashBeforeDiskOp: 1,
  crashDecisions: [],
};

const failingAfterCompletedPut: TraceV1 = {
  traceVersion: 1,
  seed: 43,
  ops: [
    put("k1", "earlier"),
    put("k0", "later"),
    put("k2", "unstarted"),
    put("k3", "also-unstarted"),
    put("k4", "still-unstarted"),
    put("k5", "more-unstarted"),
    put("k6", "extra-unstarted"),
    put("k7", "last-unstarted"),
  ],
  crashBeforeDiskOp: 3,
  crashDecisions: [
    { keep: "none" },
    { keep: "all" },
    { keep: "torn", tornBytes: 1 },
  ],
};

beforeEach(() => {
  vi.mocked(execute).mockClear();
});

describe("shrink", () => {
  it("reaches the smallest trace that keeps ACKED_KEY_LOST", () => {
    const { trace } = shrink(failing, BUGGY, "ACKED_KEY_LOST");
    expect(trace).toEqual({
      traceVersion: 1,
      seed: null,
      ops: [put("k0", "v")],
      crashBeforeDiskOp: 1,
      crashDecisions: [],
    });
  });

  it("removes irrelevant operations and remaps the crash boundary", () => {
    const result = shrink(failingAfterCompletedPut, BUGGY, "ACKED_KEY_LOST");

    expect(result.trace).toEqual({
      traceVersion: 1,
      seed: null,
      ops: [put("k0")],
      crashBeforeDiskOp: 1,
      crashDecisions: [],
    });
    expect(result.executions).toBeLessThanOrEqual(5000);
    expect(execute(result.trace, BUGGY).result).toMatchObject({
      passed: false,
      signature: "ACKED_KEY_LOST",
    });
  });

  it("removes redundant crash decisions while retaining the failure", () => {
    const result = shrink(failingAfterCompletedPut, BUGGY, "ACKED_KEY_LOST");

    expect(expectTraceV1(result.trace).crashDecisions).toEqual([]);
    expect(execute(result.trace, BUGGY).result).toMatchObject({
      passed: false,
      signature: "ACKED_KEY_LOST",
    });
  });

  it("uses its only allowed execution to confirm the requested failure", () => {
    const result = shrink(failingAfterCompletedPut, BUGGY, "ACKED_KEY_LOST", 1);

    expect(result.executions).toBe(1);
    expect(result.executions).toBeLessThanOrEqual(1);
    expect(execute(result.trace, BUGGY).result).toMatchObject({
      passed: false,
      signature: "ACKED_KEY_LOST",
    });
  });

  it("does not drift to another signature", () => {
    const stale: TraceV1 = {
      ...failing,
      ops: [put("k0", "v1"), put("k0", "v2")],
      crashBeforeDiskOp: 3,
    };
    const { trace } = shrink(stale, BUGGY, "STALE_VALUE");
    expect(expectTraceV1(trace).ops).toEqual([put("k0", "v"), put("k0", "v2")]);
  });

  it("shortens values, normalizes keys, and reduces effective torn bytes", () => {
    const torn: TraceV1 = {
      ...failing,
      ops: [put("long-key", "long-value")],
      crashDecisions: [{ keep: "torn", tornBytes: 40 }],
    };
    const { trace } = shrink(torn, CORRUPT, "CORRUPT_VALUE");
    expect(expectTraceV1(trace).ops).toEqual([put("k0", "v")]);
    expect(expectTraceV1(trace).crashDecisions).toEqual([
      { keep: "torn", tornBytes: 12 },
    ]);
  });

  it("counts every execute call and respects the budget", () => {
    for (const budget of [1, 2, 7, 20, 5000]) {
      vi.mocked(execute).mockClear();
      const { trace, executions } = shrink(
        failing,
        BUGGY,
        "ACKED_KEY_LOST",
        budget,
      );
      expect(executions).toBe(vi.mocked(execute).mock.calls.length);
      expect(executions).toBeLessThanOrEqual(budget);
      expect(execute(trace, BUGGY).result).toMatchObject({
        signature: "ACKED_KEY_LOST",
      });
    }
    expect(shrink(failing, BUGGY, "ACKED_KEY_LOST", 0).executions).toBe(0);
  });

  it("does not mutate its input", () => {
    const copy = structuredClone(failing);
    shrink(failing, BUGGY, "ACKED_KEY_LOST");
    expect(failing).toEqual(copy);
  });

  it("throws if the input does not fail with that signature", () => {
    expect(() => shrink(failing, BUGGY, "PHANTOM_KEY")).toThrow(
      "does not fail with PHANTOM_KEY",
    );
  });

  it("keeps the signature and never adds ops, for any failing trace", () => {
    fc.assert(
      fc.property(traceArbitrary, (trace) => {
        const { result } = execute(trace, BUGGY);
        fc.pre(!result.passed);
        if (result.passed) return;
        const shrunk = shrink(trace, BUGGY, result.signature);
        expect(execute(shrunk.trace, BUGGY).result).toMatchObject({
          signature: result.signature,
        });
        expect(shrunk.trace.traceVersion).toBe(1);
        if (shrunk.trace.traceVersion === 1 && trace.traceVersion === 1) {
          expect(shrunk.trace.ops.length).toBeLessThanOrEqual(trace.ops.length);
        }
      }),
      { seed: 1, numRuns: 200 },
    );
  });
});
