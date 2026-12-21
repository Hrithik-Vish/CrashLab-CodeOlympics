import { describe, expect, it } from "vitest";
import { failureStory } from "../../src/story.js";
import type { Event, FailureSignature, Trace } from "../../src/types.js";

const trace: Trace = {
  traceVersion: 1,
  seed: null,
  ops: [{ type: "put", key: "k0", value: "v1" }],
  crashBeforeDiskOp: 1,
  crashDecisions: [],
};

const failure = {
  passed: false as const,
  signature: "ACKED_KEY_LOST" as FailureSignature,
  key: "k0",
  message: "Acked key is missing after recovery",
};

describe("failureStory", () => {
  it("describes a post-workload crash as occurring after the last operation", () => {
    const story = failureStory(trace, [], failure, false);
    expect(story).toContain("crash after the last operation");
    expect(story).not.toContain("crash before disk op");
  });

  it("describes an in-flight crash at the next fsync boundary", () => {
    const events: Event[] = [
      {
        i: 0,
        opIndex: 0,
        type: "write",
        diskSeq: 0,
        file: "wal",
        bytesHex: "00",
      },
    ];
    expect(failureStory(trace, events, failure, true)).toContain(
      "crash before fsync(wal)",
    );
  });
});
