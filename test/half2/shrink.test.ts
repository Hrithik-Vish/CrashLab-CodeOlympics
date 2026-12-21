import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { execute } from "../../src/execute.js";
import { getFiredRecoveryCrashCounts } from "../../src/recovery-crash-counts.js";
import { shrink } from "../../src/shrink.js";
import type { BugFlags, Op, Trace, TraceV1, TraceV2 } from "../../src/types.js";
import { traceArbitrary } from "../helpers/trace-arbitrary.js";

vi.mock("../../src/execute.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/execute.js")>();
  return { ...actual, execute: vi.fn(actual.execute) };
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

const failingV2WithUnreachableRecoveryCrashes: TraceV2 = {
  traceVersion: 2,
  seed: 44,
  cycles: [
    {
      ops: [put("k0", "v1")],
      crashBeforeDiskOp: 1,
      crashDecisions: [],
      recoveryCrashes: [
        { crashBeforeDiskOp: 5, crashDecisions: [] },
        { crashBeforeDiskOp: 0, crashDecisions: [] },
      ],
    },
  ],
};

const failingV2WithExtraCycle: TraceV2 = {
  traceVersion: 2,
  seed: 45,
  cycles: [
    {
      ops: [put("k1", "earlier"), put("k0", "later"), put("k2", "unstarted")],
      crashBeforeDiskOp: 3,
      crashDecisions: [],
      recoveryCrashes: [],
    },
    {
      ops: [put("k4", "extra")],
      crashBeforeDiskOp: 100,
      crashDecisions: [],
      recoveryCrashes: [],
    },
  ],
};

const noTailRepair: BugFlags = {
  ackBeforeFsync: false,
  noCrcCheck: false,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
  noWalTailRepair: true,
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

  it("prunes recovery crash entries that do not fire", () => {
    const result = shrink(
      failingV2WithUnreachableRecoveryCrashes,
      BUGGY,
      "ACKED_KEY_LOST",
      1,
    );

    expect(result.executions).toBe(1);
    expect(result.trace.traceVersion).toBe(2);
    if (result.trace.traceVersion === 2) {
      expect(result.trace.cycles[0]?.recoveryCrashes).toEqual([]);
    }
    expect(execute(result.trace, BUGGY).result).toMatchObject({
      passed: false,
      signature: "ACKED_KEY_LOST",
    });
  });

  it("removes redundant cycles and recovery crashes around a WAL tail failure", () => {
    const trace: TraceV2 = {
      traceVersion: 2,
      seed: 47,
      cycles: [
        {
          ops: [put("safe", "v1"), put("torn", "v2")],
          crashBeforeDiskOp: 3,
          crashDecisions: [{ keep: "torn", tornBytes: 1 }],
          recoveryCrashes: [
            { crashBeforeDiskOp: 0, crashDecisions: [] },
            { crashBeforeDiskOp: 0, crashDecisions: [] },
          ],
        },
        {
          ops: [put("later", "v3")],
          crashBeforeDiskOp: 2,
          crashDecisions: [],
          recoveryCrashes: [],
        },
        {
          ops: [put("extra", "v4")],
          crashBeforeDiskOp: 2,
          crashDecisions: [],
          recoveryCrashes: [],
        },
      ],
    };

    const result = shrink(trace, noTailRepair, "ACKED_KEY_LOST", 400);

    expect(result.executions).toBeLessThanOrEqual(400);
    expect(result.trace.traceVersion).toBe(2);
    if (result.trace.traceVersion === 2) {
      expect(result.trace.cycles).toHaveLength(2);
      expect(result.trace.cycles[0]?.recoveryCrashes).toEqual([]);
    }
    expect(execute(result.trace, noTailRepair).result).toMatchObject({
      passed: false,
      signature: "ACKED_KEY_LOST",
    });
  });

  it("minimizes required recovery crash decisions and boundary", () => {
    const real = vi.mocked(execute).getMockImplementation();
    if (real === undefined) {
      throw new Error("expected mocked execute implementation");
    }

    const trace: TraceV2 = {
      traceVersion: 2,
      seed: 48,
      cycles: [
        {
          ops: [put("safe", "v1"), put("torn", "v2")],
          crashBeforeDiskOp: 3,
          crashDecisions: [{ keep: "torn", tornBytes: 5 }],
          recoveryCrashes: [
            {
              crashBeforeDiskOp: 2,
              crashDecisions: [
                { keep: "none" },
                { keep: "torn", tornBytes: 8 },
                { keep: "all" },
              ],
            },
          ],
        },
      ],
    };

    vi.mocked(execute).mockImplementation((candidate, bugs) => {
      const output = real(candidate, bugs);
      if (candidate.traceVersion !== 2) {
        return output;
      }
      const cycle = candidate.cycles[0];
      const recoveryCrash = cycle?.recoveryCrashes[0];
      const fired = getFiredRecoveryCrashCounts(candidate, output)[0] ?? 0;
      const requiredCrash =
        fired === 1 &&
        recoveryCrash !== undefined &&
        recoveryCrash.crashBeforeDiskOp >= 2 &&
        recoveryCrash.crashDecisions.some(
          (decision) => decision.keep === "torn",
        );
      return {
        ...output,
        result: requiredCrash
          ? {
              passed: false,
              signature: "ACKED_KEY_LOST",
              key: "torn",
              message: "synthetic",
            }
          : { passed: true },
      };
    });

    try {
      const result = shrink(trace, BUGGY, "ACKED_KEY_LOST", 500);

      expect(result.executions).toBeLessThanOrEqual(500);
      expect(result.trace.traceVersion).toBe(2);
      if (result.trace.traceVersion === 2) {
        expect(result.trace.cycles[0]?.recoveryCrashes).toEqual([
          {
            crashBeforeDiskOp: 2,
            crashDecisions: [{ keep: "torn", tornBytes: 1 }],
          },
        ]);
      }
    } finally {
      vi.mocked(execute).mockImplementation(real);
    }
  });

  it("removes redundant v2 cycles and remaps op-deletion crash boundaries", () => {
    const result = shrink(failingV2WithExtraCycle, BUGGY, "ACKED_KEY_LOST");

    expect(result.trace).toEqual({
      traceVersion: 2,
      seed: null,
      cycles: [
        {
          ops: [put("k0")],
          crashBeforeDiskOp: 1,
          crashDecisions: [],
          recoveryCrashes: [],
        },
      ],
    });
    expect(execute(result.trace, BUGGY).result).toMatchObject({
      passed: false,
      signature: "ACKED_KEY_LOST",
    });
  });

  it("tries merging adjacent v2 cycles when neither can be removed", () => {
    const trace: TraceV2 = {
      traceVersion: 2,
      seed: 46,
      cycles: [
        {
          ops: [put("k0", "safe"), put("k1", "torn")],
          crashBeforeDiskOp: 3,
          crashDecisions: [{ keep: "torn", tornBytes: 1 }],
          recoveryCrashes: [],
        },
        {
          ops: [put("k2", "later")],
          crashBeforeDiskOp: 2,
          crashDecisions: [],
          recoveryCrashes: [],
        },
      ],
    };

    const result = shrink(trace, noTailRepair, "ACKED_KEY_LOST");
    const attemptedMergedCycle = vi
      .mocked(execute)
      .mock.calls.some(
        ([candidate]) =>
          candidate.traceVersion === 2 &&
          candidate.cycles.length === 1 &&
          candidate.cycles[0]?.ops.length === 3,
      );

    expect(attemptedMergedCycle).toBe(true);
    expect(result.trace.traceVersion).toBe(2);
    if (result.trace.traceVersion === 2) {
      expect(result.trace.cycles).toHaveLength(2);
    }
    expect(execute(result.trace, noTailRepair).result).toMatchObject({
      passed: false,
      signature: "ACKED_KEY_LOST",
    });
  });

  it("counts v2 executions against the configured limit", () => {
    const result = shrink(failingV2WithExtraCycle, BUGGY, "ACKED_KEY_LOST", 7);

    expect(result.executions).toBe(vi.mocked(execute).mock.calls.length);
    expect(result.executions).toBe(7);
    expect(result.executions).toBeLessThanOrEqual(7);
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

  it("handles non-write torn decisions and probes intermediate torn-byte candidates", () => {
    const real = vi.mocked(execute).getMockImplementation();
    if (real === undefined) {
      throw new Error("expected mocked execute implementation");
    }

    const nonWriteTorn: TraceV1 = {
      traceVersion: 1,
      seed: null,
      ops: [{ type: "checkpoint" }],
      crashBeforeDiskOp: 1,
      crashDecisions: [{ keep: "torn", tornBytes: 5 }],
    };
    vi.mocked(execute).mockImplementation((candidate, bugs) => {
      const out = real(candidate, bugs);
      const decision = expectTraceV1(candidate).crashDecisions[0];
      if (
        decision?.keep === "torn" &&
        (decision.tornBytes === 5 || decision.tornBytes === 1)
      ) {
        return {
          ...out,
          result: {
            passed: false,
            signature: "RECOVERY_CRASHED",
            key: null,
            message: "synthetic",
          },
        };
      }
      return out;
    });
    try {
      const res = shrink(nonWriteTorn, BUGGY, "RECOVERY_CRASHED");
      const calls = vi
        .mocked(execute)
        .mock.calls.map(([c]) => expectTraceV1(c).crashDecisions[0]);
      expect(calls).toContainEqual({ keep: "torn", tornBytes: 1 });
      expect(
        calls.every((d) => d?.tornBytes === undefined || d.tornBytes >= 0),
      ).toBe(true);
      expect(expectTraceV1(res.trace).crashDecisions).toEqual([
        { keep: "torn", tornBytes: 1 },
      ]);
    } finally {
      vi.mocked(execute).mockImplementation(real);
    }

    // record size for put("k0", 16 chars) is 8 + 2 + 2 + 16 = 28 -> upper = 27
    // candidates: [27, floor(27*3/4)=20, floor(27/2)=13, 1]
    const longValue = "1234567890123456";
    const tornWrite: TraceV1 = {
      ...failing,
      ops: [put("k0", longValue)],
      crashDecisions: [{ keep: "torn", tornBytes: 40 }],
    };
    const corruptResult = {
      passed: false as const,
      signature: "CORRUPT_VALUE" as const,
      key: "k0",
      message: "synthetic",
    };

    for (const target of [20, 13]) {
      vi.mocked(execute).mockImplementation((candidate, bugs) => {
        const out = real(candidate, bugs);
        const candidateV1 = expectTraceV1(candidate);
        const op = candidateV1.ops[0];
        const decision = candidateV1.crashDecisions[0];
        const matches =
          candidateV1.ops.length === 1 &&
          op?.type === "put" &&
          op.value === longValue &&
          decision?.keep === "torn" &&
          (decision.tornBytes === 40 || decision.tornBytes === target);
        return matches
          ? { ...out, result: corruptResult }
          : { ...out, result: { passed: true } };
      });
      try {
        const resWrite = shrink(tornWrite, CORRUPT, "CORRUPT_VALUE");
        expect(expectTraceV1(resWrite.trace).crashDecisions).toEqual([
          { keep: "torn", tornBytes: target },
        ]);
      } finally {
        vi.mocked(execute).mockImplementation(real);
      }
    }
  });

  it("binary-searches a lower crash point and repeats passes when a change enables more shrinking", () => {
    const real = vi.mocked(execute).getMockImplementation();
    if (real === undefined) {
      throw new Error("expected mocked execute implementation");
    }

    const input: TraceV1 = {
      traceVersion: 1,
      seed: null,
      ops: [put("k0", "long")],
      crashBeforeDiskOp: 5,
      crashDecisions: [],
    };
    const fakeResult = {
      passed: false as const,
      signature: "ACKED_KEY_LOST" as const,
      key: "k0",
      message: "synthetic",
    };

    vi.mocked(execute).mockImplementation((candidate, bugs) => {
      const out = real(candidate, bugs);
      const candidateV1 = expectTraceV1(candidate);
      const isLong =
        candidateV1.ops[0]?.type === "put" &&
        candidateV1.ops[0].value === "long";
      const fails =
        candidateV1.ops.length === 1 &&
        candidateV1.crashBeforeDiskOp >= 2 &&
        (isLong || candidateV1.crashBeforeDiskOp === 2);
      return fails
        ? { ...out, result: fakeResult }
        : { ...out, result: { passed: true } };
    });

    try {
      const shrunk = shrink(input, BUGGY, "ACKED_KEY_LOST");
      const shrunkV1 = expectTraceV1(shrunk.trace);
      expect(shrunkV1.crashBeforeDiskOp).toBe(2);
      expect(shrunkV1.ops).toEqual([put("k0", "v")]);
    } finally {
      vi.mocked(execute).mockImplementation(real);
    }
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
