# CrashLab Audit Notes

This file records the simulated storage faults and the v2 shrinker defect found
while validating the `multi-crash` branch. The bug flags below are intentional
fault injections in CrashLab, not claims that the correct implementation has
these defects or that they are security vulnerabilities.

## Simulated storage faults

| Fault injection | Incorrect behavior being modeled |
|---|---|
| `ackBeforeFsync` | A put is acknowledged before its WAL record is durable, so an acknowledged value can disappear after a crash. |
| `noCrcCheck` | Recovery replays a WAL record without validating its checksum, allowing corrupt data to be accepted. |
| `truncateBeforeSnapshotDurable` | Checkpoint truncates and syncs the WAL before the replacement snapshot is durable. |
| `noDirFsyncAfterRename` | Checkpoint omits the directory sync after replacing the snapshot, so the rename may not survive a crash. |
| `snapshotInPlace` | Checkpoint overwrites the durable snapshot in place instead of writing, syncing, and renaming a temporary snapshot. |
| `noWalTailRepair` | Recovery ignores an invalid WAL tail but leaves it in place, so later acknowledged records appended after that tail can be lost. |

These are exercised as independent `BugFlags`; verification expects the fixed
store to preserve acknowledged state and the checker to identify injected
failures.

## Shrinker defect and evidence

The original v2 reducer only removed operation chunks within existing cycles.
It did not remove or merge cycles, and unlike the v1 reducer it did not adjust a
cycle's crash boundary when deleted operations had already performed disk I/O.
That left empty cycles and unnecessarily long traces in minimized results.

The baseline cases did not exhaust the 5,000-execution budget. For example,
`ackBeforeFsync` stopped at 24 operations after 1,817 executions, while
`noWalTailRepair` stopped at 13 operations after 916 executions. Their minimized
traces retained empty cycles (`ackBeforeFsync` had cycle operation counts
`[0, 24]`; `noWalTailRepair` had `[0, 0, 0, 12, 0, 1]`). This is evidence of
incomplete reduction coverage rather than generator, checker, recovery, or
execution-budget failure.

The v2 reducer now tries cycle removal and adjacent-cycle merging, remaps crash
boundaries using the actual disk events for deleted operations, removes and
simplifies workload/recovery crash decisions, and repeats reductions until no
candidate preserves the requested failure signature or the configured
execution cap is reached. The key may change according to the existing shrink
contract.

| Injected fault | Seed | Signature | Original ops | Before: minimized ops / executions | After: minimized ops / executions | 5,000-call limit hit? |
|---|---:|---|---:|---:|---:|---|
| `ackBeforeFsync` | 1 | `STALE_VALUE` | 163 | 24 / 1,817 | 2 / 46 | No |
| `noCrcCheck` | 7 | `CORRUPT_VALUE` | 101 | 3 / 146 | 1 / 27 | No |
| `truncateBeforeSnapshotDurable` | 2 | `STALE_VALUE` | 174 | 4 / 323 | 4 / 68 | No |
| `noDirFsyncAfterRename` | 0 | `ACKED_KEY_LOST` | 126 | 2 / 128 | 2 / 28 | No |
| `snapshotInPlace` | 10 | `RECOVERY_CRASHED` | 150 | 5 / 380 | 2 / 35 | No |
| `noWalTailRepair` | 10 | `STALE_VALUE` | 150 | 13 / 916 | 3 / 80 | No |

The after-results were reproduced by generating each listed v2 seed with its
single corresponding fault flag, confirming the initial signature, shrinking
with a 5,000-execution budget, and executing each minimized trace again. All six
retained the original failure signature; none hit the limit.

Focused tests cover v2 cycle removal, crash-boundary remapping, adjacent-cycle
merge attempts, signature preservation, recovery-crash pruning, and execution
budget accounting.
