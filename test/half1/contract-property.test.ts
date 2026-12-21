import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { execute } from "../../src/execute.js";
import type { BugFlags, Op, Trace } from "../../src/types.js";
import {
  decodeSnapshot,
  decodeWalRecords,
  encodeSnapshot,
  encodeWalRecord,
} from "../../src/wal-format.js";

const ALL_OFF: BugFlags = {
  ackBeforeFsync: false,
  noCrcCheck: false,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
  noWalTailRepair: false,
};

const printableText = fc.string({
  unit: fc
    .integer({ min: 0x20, max: 0x7e })
    .map((code) => String.fromCharCode(code)),
  minLength: 1,
  maxLength: 64,
});

const opArbitrary: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    type: fc.constant("put" as const),
    key: printableText,
    value: printableText,
  }),
  fc.constant({ type: "checkpoint" as const }),
);

const traceArbitrary: fc.Arbitrary<Trace> = fc.record({
  traceVersion: fc.constant(1 as const),
  seed: fc.option(fc.nat()),
  ops: fc.array(opArbitrary, { maxLength: 30 }),
  crashBeforeDiskOp: fc.nat({ max: 120 }),
  crashDecisions: fc.array(
    fc.oneof(
      fc.constant({ keep: "all" as const }),
      fc.constant({ keep: "none" as const }),
      fc.record({
        keep: fc.constant("torn" as const),
        tornBytes: fc.integer({ min: 0, max: 40 }),
      }),
    ),
    { maxLength: 8 },
  ),
});

describe("contract property tests", () => {
  it("WAL records round-trip arbitrary printable key/value pairs", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ key: printableText, value: printableText }), {
          maxLength: 20,
        }),
        (entries) => {
          const encoded = entries.flatMap((entry) =>
            Array.from(encodeWalRecord(entry.key, entry.value)),
          );
          expect(decodeWalRecords(new Uint8Array(encoded))).toEqual(entries);
        },
      ),
      { seed: 1001, numRuns: 300 },
    );
  });

  it("snapshot format round-trips arbitrary printable maps", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            key: printableText,
            value: printableText,
          }),
          { maxLength: 30 },
        ),
        (entries) => {
          const map = new Map(entries.map(({ key, value }) => [key, value]));
          expect(decodeSnapshot(encodeSnapshot(map))).toEqual(map);
        },
      ),
      { seed: 1002, numRuns: 300 },
    );
  });

  it("fixed execute is deterministic, pure, and preserves valid run contracts", () => {
    fc.assert(
      fc.property(traceArbitrary, (trace) => {
        const traceCopy = structuredClone(trace);
        const bugsCopy = structuredClone(ALL_OFF);

        const first = execute(trace, ALL_OFF);
        const second = execute(trace, ALL_OFF);

        expect(second).toEqual(first);
        expect(trace).toEqual(traceCopy);
        expect(ALL_OFF).toEqual(bugsCopy);
        expect(first.events.map((event) => event.i)).toEqual(
          first.events.map((_, index) => index),
        );
        expect(
          first.events.filter((event) => event.type === "crash"),
        ).toHaveLength(1);
        expect(
          first.events.filter((event) => event.type === "recover"),
        ).toHaveLength(1);
      }),
      { seed: 1003, numRuns: 300 },
    );
  });

  it("fixed execute should pass the invariant for arbitrary valid traces", () => {
    fc.assert(
      fc.property(traceArbitrary, (trace) => {
        expect(execute(trace, ALL_OFF).result.passed).toBe(true);
      }),
      { seed: 1004, numRuns: 300 },
    );
  });

  it("invalid trace fields throw the contract INVALID_TRACE error", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 64 }),
        fc.boolean(),
        (length, emptyKey) => {
          const bad: Trace = {
            traceVersion: 1,
            seed: null,
            ops: [
              {
                type: "put",
                key: emptyKey ? "" : "k".repeat(length),
                value: "v",
              },
            ],
            crashBeforeDiskOp: 0,
            crashDecisions: [],
          };
          if (emptyKey) {
            expect(() => execute(bad, ALL_OFF)).toThrow(/^INVALID_TRACE:/);
          }
        },
      ),
      { seed: 1005, numRuns: 100 },
    );
  });
});
