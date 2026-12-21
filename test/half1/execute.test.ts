import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { execute } from "../../src/execute.js";
import type { BugFlags, Trace } from "../../src/types.js";

const ALL_OFF: BugFlags = {
  ackBeforeFsync: false,
  noCrcCheck: false,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
  noWalTailRepair: false,
};

interface Fixture {
  bugs: BugFlags;
  trace: Trace;
  expect: { passed: boolean; signature?: string; key?: string | null };
}

function loadFixture(name: string): Fixture {
  const fullPath = resolve(process.cwd(), "fixtures", name);
  return JSON.parse(readFileSync(fullPath, "utf8")) as Fixture;
}

describe("execute", () => {
  const fixtureNames = [
    "bug1-ack-before-fsync.json",
    "bug2-no-crc-check.json",
    "bug3-truncate-before-snapshot-durable.json",
    "bug4-no-dir-fsync-after-rename.json",
    "bug5-snapshot-in-place.json",
  ];

  for (const name of fixtureNames) {
    it(`fixture ${name} fails with bug on and passes with all flags off`, () => {
      const fx = loadFixture(name);

      const fixedOut = execute(fx.trace, ALL_OFF);
      expect(fixedOut.result.passed).toBe(true);

      const buggyOut = execute(fx.trace, fx.bugs);
      expect(buggyOut.result.passed).toBe(false);
      if (!buggyOut.result.passed) {
        expect(buggyOut.result.signature).toBe(fx.expect.signature);
        expect(buggyOut.result.key).toBe(fx.expect.key);
      }
    });
  }

  it("is deterministic and does not mutate input trace or bugs", () => {
    const fx = loadFixture("bug1-ack-before-fsync.json");
    const traceCopy = structuredClone(fx.trace);
    const bugsCopy = structuredClone(fx.bugs);

    const out1 = execute(fx.trace, fx.bugs);
    const out2 = execute(fx.trace, fx.bugs);

    expect(out1).toEqual(out2);
    expect(fx.trace).toEqual(traceCopy);
    expect(fx.bugs).toEqual(bugsCopy);
  });

  it("preserves __proto__ as a recovered state key", () => {
    const trace: Trace = {
      traceVersion: 1,
      seed: null,
      ops: [{ type: "put", key: "__proto__", value: "x" }],
      crashBeforeDiskOp: 2,
      crashDecisions: [],
    };

    const output = execute(trace, ALL_OFF);
    const recoverEvent = output.events.find(
      (event) => event.type === "recover",
    );

    expect(output.result).toEqual({ passed: true });
    expect(recoverEvent?.type).toBe("recover");
    if (recoverEvent?.type === "recover") {
      expect(
        Object.getOwnPropertyDescriptor(recoverEvent.state ?? {}, "__proto__")
          ?.value,
      ).toBe("x");
    }
  });

  it("throws INVALID_TRACE on schema violation", () => {
    const badTrace: Trace = {
      traceVersion: 1,
      seed: null,
      ops: [],
      crashBeforeDiskOp: -1,
      crashDecisions: [],
    };
    expect(() => execute(badTrace, ALL_OFF)).toThrow(/^INVALID_TRACE:/);
  });

  it("throws INVALID_TRACE for null crash decisions and invalid torn byte counts", () => {
    const valid: Trace = {
      traceVersion: 1,
      seed: null,
      ops: [],
      crashBeforeDiskOp: 0,
      crashDecisions: [{ keep: "torn", tornBytes: 1 }],
    };

    expect(() => execute(null as unknown as Trace, ALL_OFF)).toThrow(
      /^INVALID_TRACE:/,
    );
    expect(() =>
      execute({ ...valid, ops: [null] } as unknown as Trace, ALL_OFF),
    ).toThrow(/^INVALID_TRACE:/);

    for (const crashDecisions of [
      [null],
      ...[Number.NaN, -1, 1.5].map((tornBytes) => [
        { keep: "torn", tornBytes },
      ]),
    ]) {
      const badTrace = { ...valid, crashDecisions } as unknown as Trace;
      expect(() => execute(badTrace, ALL_OFF)).toThrow(/^INVALID_TRACE:/);
    }

    const badCases: unknown[] = [
      { ...valid, traceVersion: 2 },
      { ...valid, seed: "0" },
      { ...valid, seed: Number.NaN },
      { ...valid, seed: Number.POSITIVE_INFINITY },
      { ...valid, seed: 1.5 },
      { ...valid, crashBeforeDiskOp: 1.5 },
      { ...valid, crashBeforeDiskOp: Number.NaN },
      { ...valid, ops: "not-an-array" },
      { ...valid, ops: [{ type: "put", key: "", value: "v" }] },
      { ...valid, ops: [{ type: "put", key: "k".repeat(65), value: "v" }] },
      { ...valid, ops: [{ type: "put", key: "\x1f", value: "v" }] },
      { ...valid, ops: [{ type: "put", key: "\x7f", value: "v" }] },
      { ...valid, ops: [{ type: "put", key: "k", value: "" }] },
      { ...valid, ops: [{ type: "put", key: "k", value: "v".repeat(65) }] },
      { ...valid, ops: [{ type: "put", key: "k", value: "\x1f" }] },
      { ...valid, ops: [{ type: "put", key: "k", value: "\x7f" }] },
      { ...valid, ops: [{ type: "put", key: 1, value: "v" }] },
      { ...valid, ops: [{ type: "put", key: "k", value: 1 }] },
      { ...valid, ops: [{ type: "delete" }] },
      { ...valid, crashDecisions: "not-an-array" },
      { ...valid, crashDecisions: [{ keep: "maybe" }] },
      {
        ...valid,
        crashDecisions: [{ keep: "torn", tornBytes: Number.POSITIVE_INFINITY }],
      },
    ];
    for (const badTrace of badCases) {
      expect(() => execute(badTrace as Trace, ALL_OFF)).toThrow(
        /^INVALID_TRACE:/,
      );
    }

    // Printable ASCII boundaries and tornBytes === 0 are valid
    expect(
      execute(
        {
          traceVersion: 1,
          seed: 0,
          ops: [{ type: "put", key: " ", value: "~".repeat(64) }],
          crashBeforeDiskOp: 0,
          crashDecisions: [{ keep: "torn", tornBytes: 0 }],
        },
        ALL_OFF,
      ).result,
    ).toEqual({ passed: true });
  });

  it("tracks crashedMidWorkload accurately", () => {
    const base: Trace = {
      traceVersion: 1,
      seed: null,
      ops: [{ type: "put", key: "k0", value: "v1" }],
      crashBeforeDiskOp: 1,
      crashDecisions: [],
    };
    expect(execute(base, ALL_OFF).crashedMidWorkload).toBe(true);
    expect(
      execute({ ...base, crashBeforeDiskOp: 2 }, ALL_OFF).crashedMidWorkload,
    ).toBe(false);
  });
});
