import type { BugFlags } from "../../src/types.js";

export type TraceOrigin = "local" | "search" | "shrink";

export interface RunSettings {
  bugs: BugFlags;
  firstSeed: string;
  seedCount: string;
  maxOps: string;
}
