import { describe, expect, it } from "vitest";
import { execute } from "../../src/execute.js";
import type { BugFlags, TraceV1, TraceV2 } from "../../src/types.js";
import { deriveCrashedMidWorkload } from "../src/crashed.js";

const BUGS: readonly (keyof BugFlags)[] = [
  "ackBeforeFsync",
  "noCrcCheck",
  "truncateBeforeSnapshotDurable",
  "noDirFsyncAfterRename",
  "snapshotInPlace",
  "noWalTailRepair",
];

const TRACE_SHAPES: readonly Omit<TraceV1, "crashBeforeDiskOp">[] = [
  {
    traceVersion: 1,
    seed: null,
    ops: [{ type: "put", key: "a", value: "1" }],
    crashDecisions: Array.from({ length: 8 }, () => ({
      keep: "none" as const,
    })),
  },
  {
    traceVersion: 1,
    seed: null,
    ops: [
      { type: "put", key: "a", value: "1" },
      { type: "checkpoint" },
      { type: "put", key: "b", value: "2" },
    ],
    crashDecisions: Array.from({ length: 8 }, () => ({
      keep: "none" as const,
    })),
  },
];

function* bugCombinations(): Generator<BugFlags> {
  for (let mask = 0; mask < 2 ** BUGS.length; mask += 1) {
    const flags = {} as BugFlags;
    BUGS.forEach((bug, index) => {
      flags[bug] = (mask & (1 << index)) !== 0;
    });
    yield flags;
  }
}

describe("deriveCrashedMidWorkload", () => {
  it("matches execute for bug combinations and each trace crash point", () => {
    for (const shape of TRACE_SHAPES) {
      const maxCrashPoint = shape.ops.reduce(
        (total, op) => total + (op.type === "put" ? 2 : 7),
        0,
      );
      for (const bugs of bugCombinations()) {
        for (
          let crashBeforeDiskOp = 0;
          crashBeforeDiskOp <= maxCrashPoint + 1;
          crashBeforeDiskOp += 1
        ) {
          const trace: TraceV1 = { ...shape, crashBeforeDiskOp };
          const output = execute(trace, bugs);
          expect(
            deriveCrashedMidWorkload(trace, output.events, bugs),
            `bugs=${JSON.stringify(bugs)}, crashBeforeDiskOp=${crashBeforeDiskOp}, ops=${shape.ops.map((op) => op.type).join(",")}`,
          ).toBe(output.crashedMidWorkload);
        }
      }
    }
  });

  it("counts workload interruptions but ignores recovery interruptions in v2", () => {
    const shape: TraceV2 = {
      traceVersion: 2,
      seed: null,
      cycles: [
        {
          ops: [{ type: "put", key: "a", value: "1" }],
          crashBeforeDiskOp: 0,
          crashDecisions: [],
          recoveryCrashes: [{ crashBeforeDiskOp: 0, crashDecisions: [] }],
        },
      ],
    };
    const firstCycle = shape.cycles[0];
    if (firstCycle === undefined) {
      throw new Error("Expected one v2 cycle");
    }
    for (const bugs of bugCombinations()) {
      for (
        let crashBeforeDiskOp = 0;
        crashBeforeDiskOp <= 3;
        crashBeforeDiskOp += 1
      ) {
        const trace: TraceV2 = {
          ...shape,
          cycles: [{ ...firstCycle, crashBeforeDiskOp }],
        };
        const output = execute(trace, bugs);
        expect(deriveCrashedMidWorkload(trace, output.events, bugs)).toBe(
          output.crashedMidWorkload,
        );
      }
    }
  });
});
