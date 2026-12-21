import fc from "fast-check";
import type { CrashDecision, Op, TraceV1 } from "../../src/types.js";

// Only produces Traces that satisfy contract section 7.
const textArbitrary = fc.string({
  unit: fc
    .integer({ min: 0x20, max: 0x7e })
    .map((code) => String.fromCharCode(code)),
  minLength: 1,
  maxLength: 64,
});

// Small key pool (including the stub's k3 and k5) so that keys repeat.
const keyArbitrary = fc.oneof(fc.constantFrom("k0", "k3", "k5"), textArbitrary);

const opArbitrary: fc.Arbitrary<Op> = fc.oneof(
  {
    weight: 9,
    arbitrary: fc.record({
      type: fc.constant("put" as const),
      key: keyArbitrary,
      value: textArbitrary,
    }),
  },
  { weight: 1, arbitrary: fc.constant({ type: "checkpoint" as const }) },
);

const decisionArbitrary: fc.Arbitrary<CrashDecision> = fc.oneof(
  fc.constant({ keep: "all" as const }),
  fc.constant({ keep: "none" as const }),
  fc.record({
    keep: fc.constant("torn" as const),
    tornBytes: fc.integer({ min: 1, max: 20 }),
  }),
);

export const traceArbitrary: fc.Arbitrary<TraceV1> = fc.record({
  traceVersion: fc.constant(1 as const),
  seed: fc.option(fc.nat()),
  ops: fc.array(opArbitrary, { maxLength: 40 }),
  crashBeforeDiskOp: fc.nat({ max: 120 }),
  crashDecisions: fc.array(decisionArbitrary, { maxLength: 8 }),
});
