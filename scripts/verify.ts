import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { execute } from "../src/execute.js";
import { generateTrace } from "../src/generator.js";
import { enumerateCrashes } from "../src/runner.js";
import { collectStats } from "../src/stats.js";
import type { BugFlags } from "../src/types.js";

const FIXED: BugFlags = {
  ackBeforeFsync: false,
  noCrcCheck: false,
  truncateBeforeSnapshotDurable: false,
  noDirFsyncAfterRename: false,
  snapshotInPlace: false,
  noWalTailRepair: false,
};

const FIXED_TRACE_COUNT = 100_000;
const EXHAUSTIVE_FIRST_SEED = 1;
const EXHAUSTIVE_SEED_COUNT = 1_000;
const EXHAUSTIVE_MAX_OPS = 6;
const BUG_SEED_COUNT = 10_000;
const DETERMINISM_SEED_COUNT = 1_000;
const STAT_MODES = [
  "fixed",
  "ackBeforeFsync",
  "noCrcCheck",
  "truncateBeforeSnapshotDurable",
  "noDirFsyncAfterRename",
  "snapshotInPlace",
  "noWalTailRepair",
] as const;
const MANUAL_START = "<!-- MANUAL RESULTS START -->";
const MANUAL_END = "<!-- MANUAL RESULTS END -->";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const resultsPath = join(projectRoot, "docs", "RESULTS.md");

function readManualResults(): string {
  if (!existsSync(resultsPath)) {
    return "";
  }

  const contents = readFileSync(resultsPath, "utf8");
  const start = contents.indexOf(MANUAL_START);
  const end = contents.indexOf(MANUAL_END);
  if (start === -1 && end === -1) {
    return "";
  }
  if (start === -1 || end === -1 || end < start) {
    throw new Error("docs/RESULTS.md has an invalid manual-results block");
  }

  return contents.slice(start, end + MANUAL_END.length).trim();
}

function countFixedFailures(): { count: number; firstSeed: number | null } {
  let count = 0;
  let firstSeed: number | null = null;
  for (let seed = 0; seed < FIXED_TRACE_COUNT; seed += 1) {
    const output = execute(generateTrace(seed), FIXED);
    if (!output.result.passed) {
      count += 1;
      firstSeed ??= seed;
    }
  }
  return { count, firstSeed };
}

function checkExhaustively(): {
  cases: number;
  failingTraces: number;
  firstFailingSeed: number | null;
} {
  let cases = 0;
  let failingTraces = 0;
  let firstFailingSeed: number | null = null;
  const config = {
    maxOps: EXHAUSTIVE_MAX_OPS,
    versionMode: "v1" as const,
  };

  for (
    let seed = EXHAUSTIVE_FIRST_SEED;
    seed < EXHAUSTIVE_FIRST_SEED + EXHAUSTIVE_SEED_COUNT;
    seed += 1
  ) {
    const trace = generateTrace(seed, config);
    if (trace.traceVersion !== 1) {
      throw new Error("exhaustive generator returned a non-v1 trace");
    }
    const result = enumerateCrashes(trace, FIXED);
    cases += result.cases;
    if (result.failure !== null) {
      failingTraces += 1;
      firstFailingSeed ??= seed;
    }
  }

  return { cases, failingTraces, firstFailingSeed };
}

function compareEventLogs(): {
  comparedSeeds: number;
  mismatchingSeeds: number;
  firstMismatchingSeed: number | null;
} {
  let mismatchingSeeds = 0;
  let firstMismatchingSeed: number | null = null;

  for (let seed = 0; seed < DETERMINISM_SEED_COUNT; seed += 1) {
    const trace = generateTrace(seed);
    const first = execute(trace, FIXED).events;
    const second = execute(trace, FIXED).events;
    if (!isDeepStrictEqual(first, second)) {
      mismatchingSeeds += 1;
      firstMismatchingSeed ??= seed;
    }
  }

  return {
    comparedSeeds: DETERMINISM_SEED_COUNT,
    mismatchingSeeds,
    firstMismatchingSeed,
  };
}

function renderResults(
  commit: string,
  worktree: "clean" | "dirty",
  fixed: ReturnType<typeof countFixedFailures>,
  exhaustive: ReturnType<typeof checkExhaustively>,
  stats: ReturnType<typeof collectStats>,
  determinism: ReturnType<typeof compareEventLogs>,
  manualResults: string,
): string {
  const fixedSummary =
    fixed.count === 0
      ? `No failures found in ${FIXED_TRACE_COUNT.toLocaleString("en-US")} cases.`
      : `${fixed.count} failures found in ${FIXED_TRACE_COUNT.toLocaleString("en-US")} cases.`;
  const exhaustiveSummary =
    exhaustive.failingTraces === 0
      ? `No failures found in ${exhaustive.cases.toLocaleString("en-US")} enumerated cases.`
      : `${exhaustive.failingTraces} failing traces found across ${exhaustive.cases.toLocaleString("en-US")} enumerated cases.`;
  const bugRows = (["v1", "v2"] as const)
    .flatMap((version) =>
      stats.versions[version].bugs.map(
        (row) =>
          `| ${version} | \`${row.bug}\` | ${row.failingSeeds ?? "not measured"} | ${row.failureRate === null ? "not measured" : `${(row.failureRate * 100).toFixed(2)}%`} | ${row.firstFailingSeed ?? "none"} | ${row.minimalOps ?? "none"} | ${row.signature ?? "none"} |`,
      ),
    )
    .join("\n");
  const v2NoWalFailure = stats.versions.v2.bugs.find(
    (row) => row.bug === "noWalTailRepair",
  );
  const minimalNoWalTrace =
    v2NoWalFailure?.minimalTrace === null ||
    v2NoWalFailure?.minimalTrace === undefined
      ? "No failing v2 trace found."
      : `First failing seed: ${v2NoWalFailure.firstFailingSeed}\n\n\`\`\`json\n${JSON.stringify(v2NoWalFailure.minimalTrace, null, 2)}\n\`\`\``;
  const firedRecoveryRows = STAT_MODES.map(
    (mode) =>
      `| \`${mode}\` | ${stats.v2Coverage.tracesWithFiredRecoveryCrash[mode]} | ${stats.v2Coverage.tracesReachingWalRepair[mode]} |`,
  ).join("\n");
  const generated = `# CrashLab Results

## Reproducible verification run

- Command: \`npm run verify\`
- Node: \`${process.version}\`
- Commit: \`${commit}\`
- Worktree: \`${worktree}\`
- Timings: not recorded; execution time varies by machine.

### Fixed store: generated traces

- Seed range: \`0-${FIXED_TRACE_COUNT - 1}\`
- Cases: ${FIXED_TRACE_COUNT.toLocaleString("en-US")}
- Failures: ${fixed.count}
- First failing seed: ${fixed.firstSeed ?? "none"}
- Result: ${fixedSummary}

### Fixed store: exhaustive crash outcomes

- Seed range: \`${EXHAUSTIVE_FIRST_SEED}-${EXHAUSTIVE_FIRST_SEED + EXHAUSTIVE_SEED_COUNT - 1}\`
- Maximum generated operations: ${EXHAUSTIVE_MAX_OPS}
- Traces with at least one failing outcome: ${exhaustive.failingTraces}
- First failing seed: ${exhaustive.firstFailingSeed ?? "none"}
- Enumerated crash/outcome cases: ${exhaustive.cases.toLocaleString("en-US")}
- Result: ${exhaustiveSummary}

### Bug detection

V1 and v2 each use forced generation over seeds \`0-${BUG_SEED_COUNT - 1}\`.

| Cohort | Bug flag | Failing seeds | Failure rate | First failing seed | Minimized op count | Signature |
|---|---|---:|---:|---:|---:|---|
${bugRows}

### Randomized v2 coverage

- V2 seeds: ${stats.versions.v2.seeds}
- Traces with at least one planned recovery crash: ${stats.v2Coverage.tracesWithPlannedRecoveryCrash}

| Recovery mode | Traces with a fired recovery crash | Traces reaching WAL repair |
|---|---:|---:|
${firedRecoveryRows}

| Boundary | Planned entries | Fired, fixed | Fired, ackBeforeFsync | Fired, noCrcCheck | Fired, truncateBeforeSnapshotDurable | Fired, noDirFsyncAfterRename | Fired, snapshotInPlace | Fired, noWalTailRepair |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
${stats.v2Coverage.recoveryCrashesByBoundary
  .map(
    (row) =>
      `| ${row.boundary} | ${row.planned} | ${row.firedByMode.fixed} | ${row.firedByMode.ackBeforeFsync} | ${row.firedByMode.noCrcCheck} | ${row.firedByMode.truncateBeforeSnapshotDurable} | ${row.firedByMode.noDirFsyncAfterRename} | ${row.firedByMode.snapshotInPlace} | ${row.firedByMode.noWalTailRepair} |`,
  )
  .join("\n")}

### Randomized v2 noWalTailRepair failure

${minimalNoWalTrace}

### Determinism

- Store: fixed (all bug flags disabled)
- Seed range: \`0-${DETERMINISM_SEED_COUNT - 1}\`
- Full event logs compared: ${determinism.comparedSeeds}
- Mismatching seeds: ${determinism.mismatchingSeeds}
- First mismatching seed: ${determinism.firstMismatchingSeed ?? "none"}
- Result: ${determinism.mismatchingSeeds === 0 ? "all compared event logs matched" : "event log mismatch found"}
`;

  return manualResults === ""
    ? generated
    : `${generated.trimEnd()}\n\n${manualResults}\n`;
}

const commit = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: projectRoot,
  encoding: "utf8",
}).trim();
const worktree =
  execFileSync("git", ["status", "--porcelain"], {
    cwd: projectRoot,
    encoding: "utf8",
  }).trim() === ""
    ? "clean"
    : "dirty";
const manualResults = readManualResults();
const fixed = countFixedFailures();
const exhaustive = checkExhaustively();
const stats = collectStats(BUG_SEED_COUNT, undefined, true);
const determinism = compareEventLogs();

writeFileSync(
  resultsPath,
  renderResults(
    commit,
    worktree,
    fixed,
    exhaustive,
    stats,
    determinism,
    manualResults,
  ),
  "utf8",
);

console.log(`Wrote ${join("docs", "RESULTS.md")}`);
console.log(
  `Fixed traces: ${fixed.count} failures in ${FIXED_TRACE_COUNT.toLocaleString("en-US")} cases.`,
);
console.log(
  `Exhaustive check: ${exhaustive.failingTraces} failing traces in ${exhaustive.cases.toLocaleString("en-US")} cases.`,
);
console.log(
  `Determinism: ${determinism.mismatchingSeeds} mismatches in ${determinism.comparedSeeds} event-log comparisons.`,
);

const missingBugFailures = [
  ...stats.versions.v1.bugs.filter(
    (row) => row.bug !== "noWalTailRepair" && row.firstFailingSeed === null,
  ),
  ...stats.versions.v2.bugs.filter((row) => row.firstFailingSeed === null),
];
if (
  fixed.count > 0 ||
  exhaustive.failingTraces > 0 ||
  determinism.mismatchingSeeds > 0 ||
  missingBugFailures.length > 0
) {
  process.exitCode = 1;
}
