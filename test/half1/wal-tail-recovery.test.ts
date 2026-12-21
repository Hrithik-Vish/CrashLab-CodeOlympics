import { describe, expect, it } from "vitest";
import { CrashStopError, FakeDisk } from "../../src/disk.js";
import { execute } from "../../src/execute.js";
import { KvStore } from "../../src/kv.js";
import { getFiredRecoveryCrashCounts } from "../../src/recovery-crash-counts.js";
import type {
  BugFlags,
  CrashDecision,
  FileName,
  TraceV2,
} from "../../src/types.js";
import { encodeWalRecord } from "../../src/wal-format.js";

const ALL_OFF: BugFlags = {
  ackBeforeFsync: false,
  noCrcCheck: false,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
  noWalTailRepair: false,
};
const NO_TAIL_REPAIR: BugFlags = { ...ALL_OFF, noWalTailRepair: true };
const repairCrashScenarios: Array<{
  boundary: number;
  decisions: CrashDecision[];
}> = [
  { boundary: 0, decisions: [] },
  { boundary: 1, decisions: [{ keep: "all" as const }] },
  { boundary: 1, decisions: [{ keep: "none" as const }] },
  { boundary: 3, decisions: [] },
  { boundary: 5, decisions: [] },
];
const validPrefixLength = encodeWalRecord("k0", "safe").length;
for (const truncateKeep of ["all", "none"] as const) {
  for (const writeDecision of [
    { keep: "all" as const },
    { keep: "none" as const },
    ...Array.from({ length: validPrefixLength - 1 }, (_, index) => ({
      keep: "torn" as const,
      tornBytes: index + 1,
    })),
  ]) {
    repairCrashScenarios.push({
      boundary: 2,
      decisions: [{ keep: truncateKeep }, writeDecision],
    });
  }
}
repairCrashScenarios.push(
  { boundary: 4, decisions: [{ keep: "all" }] },
  { boundary: 4, decisions: [{ keep: "none" }] },
);

class CrashBeforeFirstFsyncDisk extends FakeDisk {
  private crashOnFirstFsync = true;

  public override fsync(file: FileName): void {
    if (this.crashOnFirstFsync) {
      this.crashOnFirstFsync = false;
      throw new CrashStopError();
    }
    super.fsync(file);
  }
}

describe("WAL tail recovery", () => {
  it("does not issue repair disk operations for a valid WAL", () => {
    const disk = new FakeDisk();
    const store = new KvStore(disk, ALL_OFF);
    store.put("k0", "v0");
    const eventCount = disk.getEvents().length;

    expect(store.recover().get("k0")).toBe("v0");
    expect(disk.getEvents()).toHaveLength(eventCount);
  });

  it("regression: preserves a later acknowledged put after a torn tail and crash", () => {
    const disk = new CrashBeforeFirstFsyncDisk();
    const firstStore = new KvStore(disk, ALL_OFF);

    expect(() => firstStore.put("k0", "v1")).toThrow(CrashStopError);
    disk.crash([{ keep: "torn", tornBytes: 1 }]);

    const recoveredAfterTornPut = new KvStore(disk, ALL_OFF).recover();
    expect(recoveredAfterTornPut.has("k0")).toBe(false);

    const secondStore = new KvStore(disk, ALL_OFF);
    secondStore.put("k1", "b");
    disk.crash([]);

    const recoveredAfterSecondCrash = new KvStore(disk, ALL_OFF).recover();
    expect(recoveredAfterSecondCrash.get("k1")).toBe("b");
  });

  it("reproduces the old loss when noWalTailRepair is enabled", () => {
    const disk = new CrashBeforeFirstFsyncDisk();
    const firstStore = new KvStore(disk, NO_TAIL_REPAIR);

    expect(() => firstStore.put("k0", "v1")).toThrow(CrashStopError);
    disk.crash([{ keep: "torn", tornBytes: 1 }]);

    new KvStore(disk, NO_TAIL_REPAIR).recover();
    new KvStore(disk, NO_TAIL_REPAIR).put("k1", "b");
    disk.crash([]);

    expect(
      new KvStore(disk, NO_TAIL_REPAIR).recover().get("k1"),
    ).toBeUndefined();
  });

  it("ignores a recovery crash plan beyond the completed attempt's disk ops", () => {
    const trace: TraceV2 = {
      traceVersion: 2,
      seed: null,
      cycles: [
        {
          ops: [{ type: "put", key: "k0", value: "durable" }],
          crashBeforeDiskOp: 2,
          crashDecisions: [],
          recoveryCrashes: [
            { crashBeforeDiskOp: 1, crashDecisions: [] },
            { crashBeforeDiskOp: 0, crashDecisions: [] },
          ],
        },
      ],
    };

    const output = execute(trace, ALL_OFF);
    expect(output.result).toEqual({ passed: true });
    expect(getFiredRecoveryCrashCounts(trace, output)).toEqual([0]);
    expect(
      output.events.filter((event) => event.type === "crash"),
    ).toHaveLength(1);
  });

  it.each(repairCrashScenarios)(
    "retains durable records across a recovery crash at repair boundary $boundary",
    ({ boundary, decisions }) => {
      const trace: TraceV2 = {
        traceVersion: 2,
        seed: null,
        cycles: [
          {
            ops: [
              { type: "put", key: "k0", value: "safe" },
              { type: "put", key: "k1", value: "torn" },
            ],
            crashBeforeDiskOp: 3,
            crashDecisions: [{ keep: "torn", tornBytes: 1 }],
            recoveryCrashes: [
              { crashBeforeDiskOp: boundary, crashDecisions: decisions },
            ],
          },
          {
            ops: [{ type: "put", key: "k2", value: "later" }],
            crashBeforeDiskOp: 2,
            crashDecisions: [],
            recoveryCrashes: [],
          },
        ],
      };

      const output = execute(trace, ALL_OFF);
      expect(output.result).toEqual({ passed: true });
      const recoveries = output.events.filter(
        (event) => event.type === "recover" && event.ok,
      );
      expect(recoveries[0]).toMatchObject({
        type: "recover",
        state: { k0: "safe" },
      });
      expect(recoveries[1]).toMatchObject({
        type: "recover",
        state: { k0: "safe", k2: "later" },
      });
    },
  );
});
