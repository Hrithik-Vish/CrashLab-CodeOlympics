# WAL CrashLab — Engineering Contract (`contract.md`)

**Objective:** Build a deterministic TypeScript Write-Ahead Log (WAL) CrashLab capable of injecting realistic storage/concurrency faults (`WAL-01` through `WAL-08`) and verifying recovery behavior against defined invariants.

---

## 1. Shared Foundation (Both Halves Depend on This)

Both Half A and Half B must build strictly against these shared types, wire formats, and fault identifiers. **Neither half should modify these without updating this contract.**

### 1.1 File Structure
```text
src/
├── shared/
│   ├── types.ts        # Core interfaces, WalFault enum, WalEntry, LSN
│   ├── codec.ts        # Frame encoder/decoder & CRC32 checksum helper
│   └── config.ts       # Shared constants (delimiter, max buffer size, paths)
├── engine/             # [HALF A] Writer, Lock Queue, Fault Injector, Checkpoint
├── recovery/           # [HALF B] Log Scanner, Replayer, Verifier, Test Matrix Runner
└── index.ts            # CLI / Runner wiring Half A -> Crash -> Half B