import { describe, expect, it } from "vitest";
import { type CheckerInput, check } from "../../src/checker.js";

function input(overrides: Partial<CheckerInput> = {}): CheckerInput {
  return {
    events: [],
    startedPuts: [{ key: "k", value: "v1" }],
    inFlight: null,
    recovered: new Map([["k", "v1"]]),
    recoveryError: null,
    ...overrides,
  };
}

describe("checker multi-crash rules", () => {
  it("reports the lexicographically first phantom key", () => {
    expect(
      check(
        input({
          startedPuts: [],
          recovered: new Map([
            ["z", "v"],
            ["b", "v"],
            ["a", "v"],
          ]),
        }),
      ),
    ).toMatchObject({
      passed: false,
      signature: "PHANTOM_KEY",
      key: "a",
    });

    expect(
      check(
        input({
          startedPuts: [],
          recovered: new Map([
            ["a", "v"],
            ["b", "v"],
            ["z", "v"],
          ]),
        }),
      ),
    ).toMatchObject({
      passed: false,
      signature: "PHANTOM_KEY",
      key: "a",
    });
  });

  it("accepts an unchanged previously recovered value without a new ack", () => {
    expect(
      check(
        input({
          previousRecovered: new Map([["k", "v1"]]),
          previousAcked: new Map(),
        }),
      ),
    ).toEqual({ passed: true });
  });

  it("rejects a previous value after a later ack changed it", () => {
    expect(
      check(
        input({
          events: [
            { i: 0, opIndex: 0, type: "ack", key: "k", value: "v1" },
            { i: 1, opIndex: 1, type: "ack", key: "k", value: "v2" },
          ],
          startedPuts: [
            { key: "k", value: "v1" },
            { key: "k", value: "v2" },
          ],
          previousRecovered: new Map([["k", "v1"]]),
          previousAcked: new Map([["k", "v1"]]),
        }),
      ),
    ).toMatchObject({
      passed: false,
      signature: "STALE_VALUE",
      key: "k",
    });
  });

  it("rejects losing a key recovered in an earlier cycle", () => {
    expect(
      check(
        input({
          recovered: new Map(),
          previousRecovered: new Map([["k", "v1"]]),
          previousAcked: new Map(),
        }),
      ),
    ).toMatchObject({
      passed: false,
      signature: "STALE_VALUE",
      key: "k",
    });
  });

  it("allows a changed previous value when a later put produced it", () => {
    expect(
      check(
        input({
          events: [
            { i: 0, opIndex: 0, type: "ack", key: "k", value: "v1" },
            { i: 1, opIndex: 1, type: "ack", key: "k", value: "v2" },
          ],
          startedPuts: [
            { key: "k", value: "v1" },
            { key: "k", value: "v2" },
          ],
          recovered: new Map([["k", "v2"]]),
          previousRecovered: new Map([["k", "v1"]]),
          previousAcked: new Map([["k", "v1"]]),
          putsSincePreviousRecovery: [{ key: "k", value: "v2" }],
        }),
      ),
    ).toEqual({ passed: true });
  });

  it("does not let a later put excuse a stale value after an earlier recovery", () => {
    expect(
      check(
        input({
          startedPuts: [
            { key: "k", value: "v1" },
            { key: "k", value: "v2" },
          ],
          recovered: new Map([["k", "v2"]]),
          previousRecovered: new Map([["k", "v1"]]),
          previousAcked: new Map(),
          putsSincePreviousRecovery: [{ key: "k", value: "v2" }],
        }),
      ),
    ).toMatchObject({
      passed: false,
      signature: "STALE_VALUE",
      key: "k",
    });
  });

  it("rejects a changed previous value without a matching later put", () => {
    expect(
      check(
        input({
          events: [
            { i: 0, opIndex: 0, type: "ack", key: "k", value: "v1" },
            { i: 1, opIndex: 1, type: "ack", key: "k", value: "v2" },
          ],
          startedPuts: [
            { key: "k", value: "v1" },
            { key: "k", value: "v2" },
          ],
          recovered: new Map([["k", "v2"]]),
          previousRecovered: new Map([["k", "v1"]]),
          previousAcked: new Map([["k", "v1"]]),
          putsSincePreviousRecovery: [],
        }),
      ),
    ).toMatchObject({
      passed: false,
      signature: "STALE_VALUE",
      key: "k",
    });
  });

  it("requires a later put for the same key and value when an old key changes", () => {
    expect(
      check(
        input({
          events: [
            { i: 0, opIndex: 0, type: "ack", key: "k", value: "v1" },
            { i: 1, opIndex: 1, type: "ack", key: "k", value: "v2" },
          ],
          startedPuts: [
            { key: "k", value: "v1" },
            { key: "k", value: "v2" },
          ],
          recovered: new Map([["k", "v2"]]),
          previousRecovered: new Map([["k", "v1"]]),
          previousAcked: new Map([["k", "v1"]]),
          putsSincePreviousRecovery: [{ key: "k", value: "other" }],
        }),
      ),
    ).toMatchObject({
      passed: false,
      signature: "STALE_VALUE",
      key: "k",
    });
  });

  it("does not accept an old key's later value from a different key", () => {
    expect(
      check(
        input({
          events: [
            { i: 0, opIndex: 0, type: "ack", key: "k", value: "v1" },
            { i: 1, opIndex: 1, type: "ack", key: "k", value: "v2" },
          ],
          startedPuts: [
            { key: "k", value: "v1" },
            { key: "k", value: "v2" },
            { key: "other", value: "v2" },
          ],
          recovered: new Map([["k", "v2"]]),
          previousRecovered: new Map([["k", "v1"]]),
          previousAcked: new Map([["k", "v1"]]),
          putsSincePreviousRecovery: [{ key: "other", value: "v2" }],
        }),
      ),
    ).toMatchObject({
      passed: false,
      signature: "STALE_VALUE",
      key: "k",
    });
  });

  it("rejects a newly recovered key without a later put", () => {
    expect(
      check(
        input({
          events: [{ i: 0, opIndex: 0, type: "ack", key: "new", value: "v2" }],
          startedPuts: [{ key: "new", value: "v2" }],
          recovered: new Map([["new", "v2"]]),
          previousRecovered: new Map(),
          previousAcked: new Map(),
          putsSincePreviousRecovery: [],
        }),
      ),
    ).toMatchObject({
      passed: false,
      signature: "STALE_VALUE",
      key: "new",
    });
  });

  it("does not accept a later put for a different key", () => {
    expect(
      check(
        input({
          events: [{ i: 0, opIndex: 0, type: "ack", key: "new", value: "v2" }],
          startedPuts: [{ key: "new", value: "v2" }],
          recovered: new Map([["new", "v2"]]),
          previousRecovered: new Map(),
          previousAcked: new Map(),
          putsSincePreviousRecovery: [{ key: "other", value: "v2" }],
        }),
      ),
    ).toMatchObject({
      passed: false,
      signature: "STALE_VALUE",
      key: "new",
    });
  });

  it("does not accept a later put for a different value", () => {
    expect(
      check(
        input({
          events: [{ i: 0, opIndex: 0, type: "ack", key: "new", value: "v2" }],
          startedPuts: [{ key: "new", value: "v2" }],
          recovered: new Map([["new", "v2"]]),
          previousRecovered: new Map(),
          previousAcked: new Map(),
          putsSincePreviousRecovery: [{ key: "new", value: "other" }],
        }),
      ),
    ).toMatchObject({
      passed: false,
      signature: "STALE_VALUE",
      key: "new",
    });
  });

  it("allows a newly recovered key when a later put produced it", () => {
    expect(
      check(
        input({
          events: [{ i: 0, opIndex: 0, type: "ack", key: "new", value: "v2" }],
          startedPuts: [{ key: "new", value: "v2" }],
          recovered: new Map([["new", "v2"]]),
          previousRecovered: new Map(),
          previousAcked: new Map(),
          putsSincePreviousRecovery: [{ key: "new", value: "v2" }],
        }),
      ),
    ).toEqual({ passed: true });
  });

  it("treats omitted later puts as an empty collection", () => {
    expect(
      check(
        input({
          events: [{ i: 0, opIndex: 0, type: "ack", key: "new", value: "v2" }],
          startedPuts: [{ key: "new", value: "v2" }],
          recovered: new Map([["new", "v2"]]),
          previousRecovered: new Map(),
          previousAcked: new Map(),
        }),
      ),
    ).toMatchObject({
      passed: false,
      signature: "STALE_VALUE",
      key: "new",
    });
  });
});
