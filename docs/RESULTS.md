# CrashLab Results

## Reproducible verification run

- Command: `npm run verify`
- Node: `v24.13.0`
- Commit: `e20c534647b9d0d279fc8fce2a219ae6cfa13d10`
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

Each bug is measured over seeds `0-9999`.

| Bug flag | Failing seeds | Failure rate | First failing seed | Minimized op count | Signature |
|---|---:|---:|---:|---:|---|
| `ackBeforeFsync` | 2653 | 26.53% | 2 | 2 | STALE_VALUE |
| `noCrcCheck` | 2394 | 23.94% | 2 | 1 | PHANTOM_KEY |
| `truncateBeforeSnapshotDurable` | 2240 | 22.40% | 1 | 4 | STALE_VALUE |
| `noDirFsyncAfterRename` | 1348 | 13.48% | 2 | 2 | ACKED_KEY_LOST |
| `snapshotInPlace` | 405 | 4.05% | 2 | 2 | RECOVERY_CRASHED |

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
