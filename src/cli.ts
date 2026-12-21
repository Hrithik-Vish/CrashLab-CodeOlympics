#!/usr/bin/env tsx
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Command, CommanderError } from "commander";
import pc from "picocolors";
import { execute } from "./execute.js";
import { DEFAULT_GEN_CONFIG, generateTrace } from "./generator.js";
import { enumerateCrashes, findFailure } from "./runner.js";
import { shrink } from "./shrink.js";
import { type StatsReport, collectStats } from "./stats.js";
import { failureStory } from "./story.js";
import type { BugFlags, Trace, TraceFile } from "./types.js";

const BUG_NAMES: readonly (keyof BugFlags)[] = [
  "ackBeforeFsync",
  "noCrcCheck",
  "truncateBeforeSnapshotDurable",
  "noDirFsyncAfterRename",
  "snapshotInPlace",
  "noWalTailRepair",
];

interface Options {
  demo?: boolean;
  fixed?: boolean;
  bug?: string;
  seed?: string;
  seeds: string;
  ops: string;
  out: string;
  stats?: boolean;
  full?: boolean;
  exhaustive?: boolean;
}

const STATS_PATH = "out/stats.json";

class UsageError extends Error {}

function parseInteger(flag: string, text: string, min: number): number {
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < min) {
    throw new UsageError(`${flag} must be an integer of at least ${min}`);
  }
  return value;
}

function parseOptions(argv: string[]): Options {
  return new Command("crashlab")
    .helpOption(false)
    .allowExcessArguments(false)
    .exitOverride()
    .option("--demo", "run the demo flow")
    .option("--fixed", "all bug flags false")
    .option("--bug <name>", "turn on one bug flag")
    .option("--seed <n>", "run only this seed")
    .option("--seeds <n>", "number of seeds to try", "10000")
    .option("--ops <n>", "maxOps", String(DEFAULT_GEN_CONFIG.maxOps))
    .option("--out <path>", "TraceFile path", "out/trace.json")
    .option("--stats", "stats for every bug")
    .option("--full", "with --stats, run every seed")
    .option("--exhaustive", "enumerate crash outcomes for a 1-6 op fixed trace")
    .parse(argv, { from: "user" })
    .opts<Options>();
}

function bugFlags(options: Options): BugFlags {
  const bugs: BugFlags = {
    ackBeforeFsync: false,
    noCrcCheck: false,
    truncateBeforeSnapshotDurable: false,
    noDirFsyncAfterRename: false,
    snapshotInPlace: false,
    noWalTailRepair: false,
  };
  if (options.fixed && options.bug !== undefined) {
    throw new UsageError("--fixed cannot be used with --bug");
  }
  if (options.fixed) {
    return bugs;
  }
  const name = options.bug ?? (options.demo ? "ackBeforeFsync" : undefined);
  if (name === undefined) {
    throw new UsageError("one of --bug, --fixed, --demo or --stats is needed");
  }
  const bug = BUG_NAMES.find((candidate) => candidate === name);
  if (bug === undefined) {
    throw new UsageError(`unknown bug "${name}": ${BUG_NAMES.join(", ")}`);
  }
  bugs[bug] = true;
  return bugs;
}

interface ResultFields {
  passed: boolean;
  seed?: number;
  signature?: string;
  originalOps?: number;
  minimalOps?: number;
  executions?: number;
}

// Contract section 12: must be the last line of the run.
function printResult(fields: ResultFields): void {
  console.log(
    `RESULT: ${fields.passed ? "PASS" : "FAIL"} seed=${fields.seed ?? "-"} ` +
      `signature=${fields.signature ?? "none"} ` +
      `originalOps=${fields.originalOps ?? "-"} ` +
      `minimalOps=${fields.minimalOps ?? "-"} ` +
      `executions=${fields.executions ?? "-"}`,
  );
}

function writeJson(path: string, file: TraceFile | StatsReport): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, "utf8");
}

function countOps(trace: Trace): number {
  return trace.traceVersion === 1
    ? trace.ops.length
    : trace.cycles.reduce((total, cycle) => total + cycle.ops.length, 0);
}

function printStats(report: StatsReport): void {
  for (const version of ["v1", "v2"] as const) {
    const cohort = report.versions[version];
    console.log(`${version.toUpperCase()} cohort: ${cohort.seeds} seeds`);
    console.table(
      cohort.bugs.map((row) => ({
        bug: row.bug,
        failingSeeds: row.failingSeeds ?? "-",
        failureRate: row.failureRate ?? "-",
        firstFailingSeed: row.firstFailingSeed ?? "-",
        seedsToFirstFailure: row.seedsToFirstFailure ?? "-",
        signature: row.signature ?? "-",
      })),
    );
    console.table(
      cohort.bugs.map((row) => ({
        bug: row.bug,
        originalOps: row.originalOps ?? "-",
        minimalOps: row.minimalOps ?? "-",
        shrinkRatio: row.shrinkRatio?.toFixed(1) ?? "-",
        shrinkExecutions: row.shrinkExecutions ?? "-",
        wallTimeMs: row.wallTimeMs,
      })),
    );
  }
  console.log(
    `V2 traces with planned recovery crashes: ${report.v2Coverage.tracesWithPlannedRecoveryCrash}`,
  );
  console.table(
    report.v2Coverage.recoveryCrashesByBoundary.map((row) => ({
      boundary: row.boundary,
      planned: row.planned,
      firedFixed: row.firedByMode.fixed,
      firedAckBeforeFsync: row.firedByMode.ackBeforeFsync,
      firedNoCrcCheck: row.firedByMode.noCrcCheck,
      firedTruncateBeforeSnapshotDurable:
        row.firedByMode.truncateBeforeSnapshotDurable,
      firedNoDirFsyncAfterRename: row.firedByMode.noDirFsyncAfterRename,
      firedSnapshotInPlace: row.firedByMode.snapshotInPlace,
      firedNoWalTailRepair: row.firedByMode.noWalTailRepair,
    })),
  );
  console.table(
    (["fixed", ...BUG_NAMES] as const).map((mode) => ({
      mode,
      tracesWithFiredRecoveryCrash:
        report.v2Coverage.tracesWithFiredRecoveryCrash[mode],
      tracesReachingWalRepair: report.v2Coverage.tracesReachingWalRepair[mode],
    })),
  );
}

function run(argv: string[]): number {
  const options = parseOptions(argv);
  const seed =
    options.seed === undefined
      ? undefined
      : parseInteger("--seed", options.seed, 0);
  const seedCount = parseInteger("--seeds", options.seeds, 1);
  const maxOps = parseInteger("--ops", options.ops, 1);

  if (options.stats) {
    if (
      options.demo ||
      options.fixed ||
      options.bug ||
      options.exhaustive ||
      seed !== undefined
    ) {
      throw new UsageError(
        "--stats cannot be used with --demo, --fixed, --bug, --exhaustive or --seed",
      );
    }
    if (maxOps < 2) {
      throw new UsageError("--ops must be at least 2 with --stats");
    }
    const report = collectStats(seedCount, { maxOps }, options.full);
    printStats(report);
    writeJson(STATS_PATH, report);
    console.log(`Stats written to ${STATS_PATH}`);
    printResult({ passed: true });
    return 0;
  }
  if (options.full) {
    throw new UsageError("--full needs --stats");
  }

  if (options.exhaustive) {
    if (
      options.demo ||
      options.bug ||
      options.stats ||
      !options.fixed ||
      seed === undefined
    ) {
      throw new UsageError(
        "--exhaustive requires --fixed and --seed, and cannot be combined with --demo or --bug",
      );
    }
    if (maxOps > 6) {
      throw new UsageError("--exhaustive requires --ops between 1 and 6");
    }
    const generated = generateTrace(seed, {
      maxOps,
      versionMode: "v1",
    });
    if (generated.traceVersion !== 1) {
      throw new Error("--exhaustive requires a version 1 trace");
    }
    const trace = generated;
    const exhaustive = enumerateCrashes(trace, bugFlags(options));
    const result = exhaustive.failure?.output.result;
    console.log(
      `${result === undefined ? pc.green("EXHAUSTIVE: PASS") : pc.red("EXHAUSTIVE: FAIL")} ` +
        `cases=${exhaustive.cases} crashPoints=${exhaustive.crashPoints}`,
    );
    printResult({
      passed: result === undefined,
      seed,
      signature: result?.passed === false ? result.signature : undefined,
      originalOps: countOps(trace),
    });
    return result === undefined ? 0 : 1;
  }

  const bugs = bugFlags(options);
  const config = { maxOps };
  let original: Trace;
  let originalSeed: number;
  let seedsTried: number;

  if (seed === undefined) {
    const search = findFailure(bugs, 0, seedCount, config);
    if (search.failure === null) {
      console.log(pc.green(`PASS: no failure in ${search.seedsTried} seeds`));
      printResult({ passed: true });
      // The demo with a bug on expects a failure.
      return options.demo && !options.fixed ? 1 : 0;
    }
    original = search.failure.trace;
    originalSeed = search.failure.seed;
    seedsTried = search.seedsTried;
  } else {
    original = generateTrace(seed, config);
    originalSeed = seed;
    seedsTried = 1;
  }

  const { result } = execute(original, bugs);
  if (result.passed) {
    console.log(pc.green(`PASS: seed ${originalSeed}`));
    printResult({
      passed: true,
      seed: originalSeed,
      originalOps: countOps(original),
    });
    return options.demo && !options.fixed ? 1 : 0;
  }

  console.log(pc.red(`FAIL: seed ${originalSeed}`));
  const shrunk = shrink(original, bugs, result.signature);
  const minimal = execute(shrunk.trace, bugs);
  if (minimal.result.passed) {
    throw new Error("shrunk trace no longer fails");
  }
  console.log(`${countOps(original)} ops -> ${countOps(shrunk.trace)} ops`);
  console.log(
    `Story: ${failureStory(
      shrunk.trace,
      minimal.events,
      minimal.result,
      minimal.crashedMidWorkload,
    )}`,
  );
  console.log(`Signature: ${pc.bold(minimal.result.signature)}`);

  writeJson(options.out, {
    fileVersion: 1,
    bugs,
    seed: originalSeed,
    original,
    minimal: shrunk.trace,
    events: minimal.events,
    result: minimal.result,
    stats: {
      seedsTried,
      shrinkExecutions: shrunk.executions,
      originalOps: countOps(original),
      minimalOps: countOps(shrunk.trace),
    },
  });
  console.log(`Trace written to ${options.out}`);

  if (options.demo && !options.fixed) {
    const ops = maxOps === DEFAULT_GEN_CONFIG.maxOps ? "" : ` --ops ${maxOps}`;
    console.log(
      `Check the fix: crashlab --demo --fixed --seed ${originalSeed}${ops}`,
    );
  }

  printResult({
    passed: false,
    seed: originalSeed,
    signature: minimal.result.signature,
    originalOps: countOps(original),
    minimalOps: countOps(shrunk.trace),
    executions: shrunk.executions,
  });
  // For the demo with a bug on, finding and shrinking a failure is success.
  return options.demo && !options.fixed ? 0 : 1;
}

try {
  process.exitCode = run(process.argv.slice(2));
} catch (error) {
  // Commander has already printed its own message.
  if (!(error instanceof CommanderError)) {
    console.error(pc.red(error instanceof Error ? error.message : `${error}`));
  }
  process.exitCode = 2;
}
