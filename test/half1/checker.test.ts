import { describe, expect, it } from "vitest";
import { check } from "../../src/checker.js";

describe("checker rules 1..6", () => {
  it("rule 1: RECOVERY_CRASHED", () => {
    const result = check({
      events: [],
      startedPuts: [],
      inFlight: null,
      recovered: null,
      recoveryError: "INVALID_SNAPSHOT",
    });
    expect(result).toEqual({
      passed: false,
      signature: "RECOVERY_CRASHED",
      key: null,
      message: "INVALID_SNAPSHOT",
    });

    expect(
      check({
        events: [],
        startedPuts: [],
        inFlight: null,
        recovered: null,
        recoveryError: null,
      }),
    ).toEqual({
      passed: false,
      signature: "RECOVERY_CRASHED",
      key: null,
      message: "Recovery failed",
    });

    expect(
      check({
        events: [],
        startedPuts: [],
        inFlight: null,
        recovered: new Map(),
        recoveryError: "BOOM",
      }),
    ).toEqual({
      passed: false,
      signature: "RECOVERY_CRASHED",
      key: null,
      message: "BOOM",
    });
  });

  it("rule 2: PHANTOM_KEY", () => {
    const result = check({
      events: [],
      startedPuts: [],
      inFlight: null,
      recovered: new Map([
        ["z", "1"],
        ["a", "2"],
      ]),
      recoveryError: null,
    });
    expect(result).toEqual({
      passed: false,
      signature: "PHANTOM_KEY",
      key: "a",
      message: 'Recovered key "a" was never written by any started put',
    });
  });

  it("rule 3: CORRUPT_VALUE", () => {
    const result = check({
      events: [],
      startedPuts: [
        { key: "k0", value: "v1" },
        { key: "a", value: "ok" },
      ],
      inFlight: null,
      recovered: new Map([
        ["k0", "v\uFFFD"],
        ["a", "bad"],
      ]),
      recoveryError: null,
    });
    expect(result).toEqual({
      passed: false,
      signature: "CORRUPT_VALUE",
      key: "a",
      message: 'Recovered value "bad" for key "a" was never written',
    });
  });

  it("rule 4: STALE_VALUE", () => {
    const result = check({
      events: [
        { i: 0, opIndex: 0, type: "ack", key: "k0", value: "v1" },
        { i: 1, opIndex: 1, type: "ack", key: "k0", value: "v2" },
      ],
      startedPuts: [
        { key: "k0", value: "v1" },
        { key: "k0", value: "v2" },
      ],
      inFlight: null,
      recovered: new Map([["k0", "v1"]]),
      recoveryError: null,
    });
    expect(result).toEqual({
      passed: false,
      signature: "STALE_VALUE",
      key: "k0",
      message: 'Recovered stale value "v1" for key "k0" (expected "v2")',
    });

    // Matching in-flight put is allowed even without an ack
    expect(
      check({
        events: [],
        startedPuts: [{ key: "k0", value: "v1" }],
        inFlight: { key: "k0", value: "v1" },
        recovered: new Map([["k0", "v1"]]),
        recoveryError: null,
      }),
    ).toEqual({ passed: true });

    // Non-matching in-flight key or value reports STALE_VALUE with expected "<none>"
    expect(
      check({
        events: [],
        startedPuts: [{ key: "k0", value: "v1" }],
        inFlight: { key: "k0", value: "v2" },
        recovered: new Map([["k0", "v1"]]),
        recoveryError: null,
      }),
    ).toEqual({
      passed: false,
      signature: "STALE_VALUE",
      key: "k0",
      message: 'Recovered stale value "v1" for key "k0" (expected "<none>")',
    });

    expect(
      check({
        events: [],
        startedPuts: [{ key: "k0", value: "v1" }],
        inFlight: { key: "k1", value: "v1" },
        recovered: new Map([["k0", "v1"]]),
        recoveryError: null,
      }),
    ).toEqual({
      passed: false,
      signature: "STALE_VALUE",
      key: "k0",
      message: 'Recovered stale value "v1" for key "k0" (expected "<none>")',
    });
  });

  it("rule 5: ACKED_KEY_LOST", () => {
    const result = check({
      events: [
        { i: 0, opIndex: 0, type: "ack", key: "z", value: "v1" },
        { i: 1, opIndex: 1, type: "ack", key: "a", value: "v2" },
      ],
      startedPuts: [
        { key: "z", value: "v1" },
        { key: "a", value: "v2" },
      ],
      inFlight: null,
      recovered: new Map(),
      recoveryError: null,
    });
    expect(result).toEqual({
      passed: false,
      signature: "ACKED_KEY_LOST",
      key: "a",
      message: 'Acked key "a" is missing after recovery',
    });
  });

  it("rule 6: otherwise passed", () => {
    const result = check({
      events: [{ i: 0, opIndex: 0, type: "ack", key: "k0", value: "v1" }],
      startedPuts: [{ key: "k0", value: "v1" }],
      inFlight: null,
      recovered: new Map([["k0", "v1"]]),
      recoveryError: null,
    });
    expect(result).toEqual({ passed: true });
  });
});
