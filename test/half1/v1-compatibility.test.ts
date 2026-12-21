import { describe, expect, it } from "vitest";
import { execute } from "../../src/execute.js";
import { generateTrace } from "../../src/generator.js";
import type { BugFlags, Event } from "../../src/types.js";

const LEGACY_BUGS = [
  "ackBeforeFsync",
  "noCrcCheck",
  "truncateBeforeSnapshotDurable",
  "noDirFsyncAfterRename",
  "snapshotInPlace",
] as const satisfies readonly (keyof BugFlags)[];

function isWalRepairEvent(event: Event): boolean {
  if (
    event.type === "write" ||
    event.type === "truncate" ||
    event.type === "fsync"
  ) {
    return event.file === "wal.tmp";
  }
  return (
    event.type === "rename" &&
    (event.from === "wal.tmp" || event.to === "wal.tmp")
  );
}

function recoverySummary(events: readonly Event[]) {
  const recovery = events.find((event) => event.type === "recover");
  if (recovery === undefined || recovery.type !== "recover") return null;
  return {
    ok: recovery.ok,
    error: recovery.error,
    state: recovery.state,
  };
}

describe("version 1 compatibility", () => {
  it("preserves pre-recovery logs, states, and verdicts across seeds and legacy flags", () => {
    for (let mask = 0; mask < 2 ** LEGACY_BUGS.length; mask += 1) {
      const legacyBugs: BugFlags = {
        ackBeforeFsync: false,
        noCrcCheck: false,
        truncateBeforeSnapshotDurable: false,
        noDirFsyncAfterRename: false,
        snapshotInPlace: false,
        noWalTailRepair: false,
      };
      LEGACY_BUGS.forEach((bug, index) => {
        legacyBugs[bug] = (mask & (1 << index)) !== 0;
      });

      for (let seed = 0; seed < 20; seed += 1) {
        const trace = generateTrace(seed, { maxOps: 6 });
        expect(trace.traceVersion).toBe(1);
        const repaired = execute(trace, {
          ...legacyBugs,
          noWalTailRepair: false,
        });
        const legacy = execute(trace, {
          ...legacyBugs,
          noWalTailRepair: true,
        });
        const repairCrashIndex = repaired.events.findIndex(
          (event) => event.type === "crash",
        );
        const legacyCrashIndex = legacy.events.findIndex(
          (event) => event.type === "crash",
        );

        expect(repairCrashIndex).toBe(legacyCrashIndex);
        expect(repaired.events.slice(0, repairCrashIndex + 1)).toEqual(
          legacy.events.slice(0, legacyCrashIndex + 1),
        );
        expect(repaired.result).toEqual(legacy.result);
        expect(repaired.crashedMidWorkload).toBe(legacy.crashedMidWorkload);

        expect(recoverySummary(repaired.events)).toEqual(
          recoverySummary(legacy.events),
        );
        if (!repaired.events.some(isWalRepairEvent)) {
          expect(repaired.events).toEqual(legacy.events);
        }
      }
    }
  });
});
