import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Event, Result, TraceV1 } from "../src/types.js";

const SOURCE_COMMIT = "4418e383016282a78675fc2a5189c7124bb5fccf";
const SEEDS = [0, 1, 17, 42];
const MAX_OPS = 6;
const CHECKPOINT_PROBABILITY = 0.1;
const BUG_NAMES = [
  "ackBeforeFsync",
  "noCrcCheck",
  "truncateBeforeSnapshotDurable",
  "noDirFsyncAfterRename",
  "snapshotInPlace",
] as const;

type LegacyBugs = Record<(typeof BUG_NAMES)[number], boolean>;

interface LegacyExecuteOutput {
  events: Event[];
  result: Result;
  crashedMidWorkload: boolean;
}

interface BaselineCase {
  seed: number;
  bugs: LegacyBugs;
  trace: TraceV1;
  events: Event[];
  result: Result;
  crashedMidWorkload: boolean;
}

interface OldGeneratorModule {
  generateTrace(
    seed: number,
    config: { maxOps: number; checkpointProbability: number },
  ): TraceV1;
}

interface OldExecuteModule {
  execute(trace: TraceV1, bugs: LegacyBugs): LegacyExecuteOutput;
}

function parseArgs(args: string[]): { source: string; out: string } {
  let source: string | undefined;
  let out: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    const value = args[index + 1];
    if (value === undefined) {
      throw new Error(`Missing value for ${option ?? "argument"}`);
    }
    if (option === "--source") {
      source = resolve(value);
    } else if (option === "--out") {
      out = resolve(value);
    } else {
      throw new Error(`Unknown option: ${option}`);
    }
    index += 1;
  }
  if (source === undefined || out === undefined) {
    throw new Error(
      "Usage: npx tsx scripts/generate-v1-compat-baseline.ts --source <old-worktree> --out <fixture-path>",
    );
  }
  return { source, out };
}

function quoteArgument(value: string): string {
  return `"${value.replaceAll('"', '\\"')}"`;
}

const { source, out } = parseArgs(process.argv.slice(2));
const sourceCommit = execFileSync("git", ["-C", source, "rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
if (sourceCommit !== SOURCE_COMMIT) {
  throw new Error(
    `Expected source commit ${SOURCE_COMMIT}, received ${sourceCommit}`,
  );
}

const generator = (await import(
  pathToFileURL(resolve(source, "src", "generator.ts")).href
)) as OldGeneratorModule;
const executor = (await import(
  pathToFileURL(resolve(source, "src", "execute.ts")).href
)) as OldExecuteModule;

const cases: BaselineCase[] = [];
for (const seed of SEEDS) {
  const trace = generator.generateTrace(seed, {
    maxOps: MAX_OPS,
    checkpointProbability: CHECKPOINT_PROBABILITY,
  });
  for (let mask = 0; mask < 2 ** BUG_NAMES.length; mask += 1) {
    const bugs: LegacyBugs = {
      ackBeforeFsync: false,
      noCrcCheck: false,
      truncateBeforeSnapshotDurable: false,
      noDirFsyncAfterRename: false,
      snapshotInPlace: false,
    };
    BUG_NAMES.forEach((bug, index) => {
      bugs[bug] = (mask & (1 << index)) !== 0;
    });
    const output = executor.execute(trace, bugs);
    cases.push({
      seed,
      bugs,
      trace,
      events: output.events,
      result: output.result,
      crashedMidWorkload: output.crashedMidWorkload,
    });
  }
}

const command =
  `npx tsx scripts/generate-v1-compat-baseline.ts --source ${quoteArgument(source)}` +
  ` --out ${quoteArgument(out)}`;
const fixture = {
  metadata: {
    sourceCommit,
    generatingCommand: command,
    seedCount: SEEDS.length,
    maxOps: MAX_OPS,
    checkpointProbability: CHECKPOINT_PROBABILITY,
    legacyBugModes: BUG_NAMES,
  },
  cases,
};

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(fixture, null, 2)}\n`, "utf8");
console.log(`Wrote ${cases.length} compatibility cases to ${out}`);
