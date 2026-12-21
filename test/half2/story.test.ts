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

  it("describes every workload event, crash outcome, and recovered state", () => {
    const fullTrace: Trace = {
      ...trace,
      ops: [{ type: "put", key: "k0", value: "v1" }, { type: "checkpoint" }],
    };
    const events: Event[] = [
      {
        i: 0,
        opIndex: 0,
        type: "write",
        diskSeq: 0,
        file: "wal",
        bytesHex: "00",
      },
      { i: 1, opIndex: 0, type: "fsync", diskSeq: 1, file: "wal" },
      { i: 2, opIndex: 0, type: "ack", key: "k0", value: "v1" },
      { i: 3, opIndex: 1, type: "truncate", diskSeq: 2, file: "snapshot.tmp" },
      {
        i: 4,
        opIndex: 1,
        type: "write",
        diskSeq: 3,
        file: "snapshot.tmp",
        bytesHex: "00",
      },
      {
        i: 5,
        opIndex: 1,
        type: "fsync",
        diskSeq: 4,
        file: "snapshot.tmp",
      },
      {
        i: 6,
        opIndex: 1,
        type: "rename",
        diskSeq: 5,
        from: "snapshot.tmp",
        to: "snapshot",
      },
      { i: 7, opIndex: 1, type: "fsyncDir", diskSeq: 6 },
      { i: 8, opIndex: 1, type: "truncate", diskSeq: 7, file: "wal" },
      { i: 9, opIndex: 1, type: "fsync", diskSeq: 8, file: "wal" },
      {
        i: 10,
        opIndex: null,
        type: "crash",
        outcomes: [
          {
            pendingIndex: 0,
            kind: "write",
            target: "wal",
            applied: "all",
            bytesKept: 4,
            bytesTotal: 4,
          },
          {
            pendingIndex: 1,
            kind: "truncate",
            target: "snapshot.tmp",
            applied: "none",
          },
          {
            pendingIndex: 2,
            kind: "write",
            target: "snapshot",
            applied: "torn",
            bytesKept: 2,
            bytesTotal: 5,
          },
        ],
      },
      {
        i: 11,
        opIndex: null,
        type: "recover",
        ok: true,
        state: { z: "9", a: "1" },
      },
    ];

    expect(failureStory(fullTrace, events, failure, false)).toBe(
      "put k0=v1 → wal written → fsynced wal → acked k0=v1 → checkpoint → truncated snapshot.tmp → snapshot.tmp written → fsynced snapshot.tmp → renamed snapshot.tmp to snapshot → directory fsynced → truncated wal → fsynced wal → crash after the last operation → wal kept → snapshot.tmp dropped → snapshot torn (2/5 bytes kept) → recovered state a=1, z=9 → failure ACKED_KEY_LOST: k0 lost after recovery (it was acknowledged)",
    );
  });

  it("describes a crash before a non-fsync disk operation", () => {
    const checkpointTrace: Trace = {
      ...trace,
      ops: [{ type: "checkpoint" }],
      crashBeforeDiskOp: 1,
    };
    const events: Event[] = [
      { i: 0, opIndex: 0, type: "truncate", diskSeq: 0, file: "snapshot.tmp" },
    ];

    expect(failureStory(checkpointTrace, events, failure, true)).toContain(
      "crash before disk op 1",
    );
  });

  it.each([
    ["STALE_VALUE", "k0 recovered with a stale value"],
    ["CORRUPT_VALUE", "k0 recovered with a corrupt value"],
    ["PHANTOM_KEY", "k0 appeared without a write"],
    ["RECOVERY_CRASHED", "recovery crashed: INVALID_SNAPSHOT"],
  ] as const)("describes the %s failure signature", (signature, details) => {
    const result = {
      passed: false as const,
      signature,
      key: signature === "RECOVERY_CRASHED" ? null : "k0",
      message: "INVALID_SNAPSHOT",
    };

    expect(failureStory(trace, [], result, false)).toContain(
      `failure ${signature}: ${details}`,
    );
  });

  it("describes failed recovery with its error message", () => {
    const events: Event[] = [
      {
        i: 0,
        opIndex: null,
        type: "recover",
        ok: false,
        error: "INVALID_SNAPSHOT",
      },
    ];

    expect(failureStory(trace, events, failure, false)).toContain(
      "recovery failed: INVALID_SNAPSHOT",
    );
  });

  it("omits operations without events and ignores crash/recover event descriptions", () => {
    const events: Event[] = [
      { i: 0, opIndex: 0, type: "crash", outcomes: [] },
      { i: 1, opIndex: 0, type: "recover", ok: true, state: {} },
    ];
    const story = failureStory(trace, events, failure, false);
    expect(story).toBe(
      "put k0=v1 → crash after the last operation → recovered state empty → failure ACKED_KEY_LOST: k0 lost after recovery (it was acknowledged)",
    );

    const noOpEvents = failureStory(trace, [], failure, false);
    expect(noOpEvents).not.toContain("put k0=v1");
  });

  it("describes fallback recovery error, database key placeholder, and non-adjacent crash boundaries", () => {
    const recoverNoError: Event[] = [
      { i: 0, opIndex: null, type: "recover", ok: false },
    ];
    expect(failureStory(trace, recoverNoError, failure, false)).toContain(
      "recovery failed: unknown error",
    );

    expect(failureStory(trace, [], { ...failure, key: null }, false)).toContain(
      "failure ACKED_KEY_LOST: database lost after recovery (it was acknowledged)",
    );

    expect(failureStory(trace, [], failure, true)).toContain(
      "crash before disk op 1",
    );

    const afterWriteEvents: Event[] = [
      {
        i: 0,
        opIndex: 0,
        type: "write",
        diskSeq: 0,
        file: "wal",
        bytesHex: "00",
      },
      { i: 1, opIndex: 0, type: "fsync", diskSeq: 1, file: "wal" },
      { i: 2, opIndex: 0, type: "ack", key: "k0", value: "v1" },
    ];
    expect(failureStory(trace, afterWriteEvents, failure, true)).toContain(
      "crash before fsync(wal)",
    );

    expect(
      failureStory(
        { ...trace, crashBeforeDiskOp: 2 },
        [
          {
            i: 0,
            opIndex: 0,
            type: "write",
            diskSeq: 0,
            file: "wal",
            bytesHex: "00",
          },
        ],
        failure,
        true,
      ),
    ).toContain("crash before disk op 2");
  });
});
