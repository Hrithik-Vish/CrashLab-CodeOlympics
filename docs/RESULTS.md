# CrashLab Results

## Reproducible verification run

- Command: `npm run verify`
- Node: `v24.13.0`
- Commit: `3911bb2f6ab15ef5e174df77ce7b3573182dd53d`
- Worktree: `clean`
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
| v2 | `ackBeforeFsync` | 9917 | 99.17% | 0 | 2 | STALE_VALUE |
| v2 | `noCrcCheck` | 9880 | 98.80% | 0 | 1 | PHANTOM_KEY |
| v2 | `truncateBeforeSnapshotDurable` | 1640 | 16.40% | 7 | 2 | ACKED_KEY_LOST |
| v2 | `noDirFsyncAfterRename` | 8545 | 85.45% | 0 | 2 | ACKED_KEY_LOST |
| v2 | `snapshotInPlace` | 342 | 3.42% | 29 | 1 | RECOVERY_CRASHED |
| v2 | `noWalTailRepair` | 4482 | 44.82% | 5 | 3 | STALE_VALUE |

### Randomized v2 coverage

- V2 seeds: 10000
- Traces with at least one planned recovery crash: 9844

| Recovery mode | Traces with a fired recovery crash | Traces reaching WAL repair |
|---|---:|---:|
| `fixed` | 9844 | 9880 |
| `ackBeforeFsync` | 9844 | 9880 |
| `noCrcCheck` | 4061 | 0 |
| `truncateBeforeSnapshotDurable` | 9844 | 9880 |
| `noDirFsyncAfterRename` | 7357 | 6413 |
| `snapshotInPlace` | 9309 | 9251 |
| `noWalTailRepair` | 4061 | 0 |

| Boundary | Planned entries | Fired, fixed | Fired, ackBeforeFsync | Fired, noCrcCheck | Fired, truncateBeforeSnapshotDurable | Fired, noDirFsyncAfterRename | Fired, snapshotInPlace | Fired, noWalTailRepair |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 | 15526 | 15526 | 15526 | 5623 | 15526 | 8875 | 13068 | 5623 |
| 1 | 9038 | 9038 | 9038 | 0 | 9038 | 3001 | 6955 | 0 |
| 2 | 8626 | 8626 | 8626 | 0 | 8626 | 2799 | 6563 | 0 |
| 3 | 8966 | 8966 | 8966 | 0 | 8966 | 2991 | 6880 | 0 |
| 4 | 8992 | 8992 | 8992 | 0 | 8992 | 2981 | 6929 | 0 |
| 5 | 8899 | 8899 | 8899 | 0 | 8899 | 2993 | 6767 | 0 |

### Randomized v2 noWalTailRepair failure

First failing seed: 5

```json
{
  "traceVersion": 2,
  "seed": null,
  "cycles": [
    {
      "ops": [
        {
          "type": "put",
          "key": "k6",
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
          "key": "k6",
          "value": "v126"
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
## Mutation testing status

These are the last completed mutation results available; they predate current code commit `080a53d`. The full run for the current revision was cancelled at the user's request, and its partial results are discarded. No current-revision full mutation score is claimed.

### Last completed recorded run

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

### Previously completed targeted runs

These targeted scores are historical and are not a substitute for a clean full run on the current revision.

| Source file | Mutation score | Covered score |
|---|---:|---:|
| `src/checker.ts` | 92.61% | 93.14% |
| `src/kv.ts` | 97.40% | 97.40% |
| `src/wal-format.ts` | 93.30% | 93.30% |
| `src/disk.ts` | 95.67% | 96.09% |
| `src/execute.ts` | 69.42% | 74.73% |
| `src/shrink.ts` | 54.21% | 66.30% |
| `src/generator.ts` | 87.26% | 87.94% |

The second-round targeted `src/execute.ts` run was interrupted before completion; it produced no score.
<!-- MANUAL RESULTS END -->
