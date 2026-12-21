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
  });

  it("rule 2: PHANTOM_KEY", () => {
    const result = check({
      events: [],
      startedPuts: [],
      inFlight: null,
      recovered: new Map([["ghost", "1"]]),
      recoveryError: null,
    });
    expect(result).toMatchObject({
      passed: false,
      signature: "PHANTOM_KEY",
      key: "ghost",
    });
  });

  it("rule 3: CORRUPT_VALUE", () => {
    const result = check({
      events: [],
      startedPuts: [{ key: "k0", value: "v1" }],
      inFlight: null,
      recovered: new Map([["k0", "v\uFFFD"]]),
      recoveryError: null,
    });
    expect(result).toMatchObject({
      passed: false,
      signature: "CORRUPT_VALUE",
      key: "k0",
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
    expect(result).toMatchObject({
      passed: false,
      signature: "STALE_VALUE",
      key: "k0",
    });
  });

  it("rule 5: ACKED_KEY_LOST", () => {
    const result = check({
      events: [{ i: 0, opIndex: 0, type: "ack", key: "k0", value: "v1" }],
      startedPuts: [{ key: "k0", value: "v1" }],
      inFlight: null,
      recovered: new Map(),
      recoveryError: null,
    });
    expect(result).toMatchObject({
      passed: false,
      signature: "ACKED_KEY_LOST",
      key: "k0",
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
