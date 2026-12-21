# CrashLab Results

## Reproducible verification run

- Command: `npm run verify`
- Node: `v24.13.0`
- Commit: `b8dd0015b75a91afb93763973e0410a433d58611`
- Worktree: `dirty`
- Timings: not recorded; execution time varies by machine.

### Fixed store: generated traces

- Seed range: `0-99999`
- Cases: 100,000
- Failures: 0
- First failing seed: none
- Result: No failures found in 100,000 cases.

### Fixed store: exhaustive crash outcomes

- Seed range: `1-1000`
- Maximum generated operations: 6
- Traces with at least one failing outcome: 0
- First failing seed: none
- Enumerated crash/outcome cases: 106,873
- Result: No failures found in 106,873 enumerated cases.

### Bug detection

V1 and v2 each use forced generation over seeds `0-9999`.

| Cohort | Bug flag | Failing seeds | Failure rate | First failing seed | Minimized op count | Signature |
|---|---|---:|---:|---:|---:|---|
| v1 | `ackBeforeFsync` | 2653 | 26.53% | 2 | 2 | STALE_VALUE |
| v1 | `noCrcCheck` | 2394 | 23.94% | 2 | 1 | PHANTOM_KEY |
| v1 | `truncateBeforeSnapshotDurable` | 2240 | 22.40% | 1 | 4 | STALE_VALUE |
| v1 | `noDirFsyncAfterRename` | 1348 | 13.48% | 2 | 2 | ACKED_KEY_LOST |
| v1 | `snapshotInPlace` | 405 | 4.05% | 2 | 2 | RECOVERY_CRASHED |
| v1 | `noWalTailRepair` | 0 | 0.00% | none | none | none |
| v2 | `ackBeforeFsync` | 6571 | 65.71% | 1 | 2 | STALE_VALUE |
| v2 | `noCrcCheck` | 3508 | 35.08% | 7 | 1 | CORRUPT_VALUE |
| v2 | `truncateBeforeSnapshotDurable` | 5149 | 51.49% | 2 | 4 | STALE_VALUE |
| v2 | `noDirFsyncAfterRename` | 7552 | 75.52% | 0 | 2 | ACKED_KEY_LOST |
| v2 | `snapshotInPlace` | 1222 | 12.22% | 10 | 2 | RECOVERY_CRASHED |
| v2 | `noWalTailRepair` | 846 | 8.46% | 10 | 3 | STALE_VALUE |

### Randomized v2 coverage

- V2 seeds: 10000
- Traces with at least one planned recovery crash: 9844

| Recovery mode | Traces with a fired recovery crash | Traces reaching WAL repair |
|---|---:|---:|
| `fixed` | 5573 | 3508 |
| `ackBeforeFsync` | 5573 | 3508 |
| `noCrcCheck` | 4103 | 0 |
| `truncateBeforeSnapshotDurable` | 5573 | 3508 |
| `noDirFsyncAfterRename` | 5283 | 2813 |
| `snapshotInPlace` | 5222 | 3364 |
| `noWalTailRepair` | 4103 | 0 |

| Boundary | Planned entries | Fired, fixed | Fired, ackBeforeFsync | Fired, noCrcCheck | Fired, truncateBeforeSnapshotDurable | Fired, noDirFsyncAfterRename | Fired, snapshotInPlace | Fired, noWalTailRepair |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 | 10096 | 6126 | 6126 | 5710 | 6126 | 6051 | 5650 | 5710 |
| 1 | 10121 | 885 | 885 | 0 | 885 | 674 | 859 | 0 |
| 2 | 9864 | 901 | 901 | 0 | 901 | 704 | 857 | 0 |
| 3 | 9889 | 901 | 901 | 0 | 901 | 690 | 895 | 0 |
| 4 | 10025 | 945 | 945 | 0 | 945 | 734 | 872 | 0 |
| 5 | 9978 | 909 | 909 | 0 | 909 | 702 | 862 | 0 |

### Randomized v2 noWalTailRepair failure

First failing seed: 10

```json
{
  "traceVersion": 2,
  "seed": null,
  "cycles": [
    {
      "ops": [
        {
          "type": "put",
          "key": "k7",
          "value": "v"
        },
        {
          "type": "put",
          "key": "k0",
          "value": "v"
        }
      ],
      "crashBeforeDiskOp": 3,
      "crashDecisions": [
        {
          "keep": "torn",
          "tornBytes": 1
        }
      ],
      "recoveryCrashes": []
    },
    {
      "ops": [
        {
          "type": "put",
          "key": "k7",
          "value": "v117"
        }
      ],
      "crashBeforeDiskOp": 2,
      "crashDecisions": [],
      "recoveryCrashes": []
    }
  ]
}
```

### Determinism

- Store: fixed (all bug flags disabled)
- Seed range: `0-999`
- Full event logs compared: 1000
- Mismatching seeds: 0
- First mismatching seed: none
- Result: all compared event logs matched

<!-- MANUAL RESULTS START -->
## Manually recorded mutation run

This result was transcribed from the Stryker output; it was not produced by `npm run verify`.

- Command: `npm run mutation -- --concurrency 4`
- Recorded: 2026-12-21
- Node: `v24.13.0`
- Commit: `e20c534647b9d0d279fc8fce2a219ae6cfa13d10`
- Worktree: `dirty`
- Mutants: 1,803
- Mutation score: 70.72% total (76.16% covered)
- Killed: 1,188
- Survived: 399
- Timeout: 87
- No coverage: 129
- Errors: 0
<!-- MANUAL RESULTS END -->
