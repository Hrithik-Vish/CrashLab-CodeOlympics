import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { generateTrace } from "../../src/generator.js";
import type { TraceFile } from "../../src/types.js";

const directory = mkdtempSync(join(tmpdir(), "crashlab-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const redirect = (path: Parameters<typeof actual.writeFileSync>[0]) =>
    path === "out/stats.json" ? join(directory, "out", "stats.json") : path;
  return {
    ...actual,
    mkdirSync: (
      path: Parameters<typeof actual.mkdirSync>[0],
      options?: Parameters<typeof actual.mkdirSync>[1],
    ) =>
      actual.mkdirSync(path === "out" ? join(directory, "out") : path, options),
    writeFileSync: (
      path: Parameters<typeof actual.writeFileSync>[0],
      data: Parameters<typeof actual.writeFileSync>[1],
      options?: Parameters<typeof actual.writeFileSync>[2],
    ) => actual.writeFileSync(redirect(path), data, options),
  };
});

const RESULT_LINE =
  /^RESULT: (PASS|FAIL) seed=(\d+|-) signature=([A-Z_]+|none) originalOps=(\d+|-) minimalOps=(\d+|-) executions=(\d+|-)$/;

// Absolute paths, so that a run can use a temporary working directory.
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const CLI = resolve("src/cli.ts");

function crashlab(...args: string[]) {
  return crashlabIn(process.cwd(), ...args);
}

function crashlabIn(cwd: string, ...args: string[]) {
  const run = spawnSync(process.execPath, ["--import", TSX, CLI, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
  const last = run.stdout.trimEnd().split("\n").at(-1) ?? "";
  return { status: run.status, last, stdout: run.stdout };
}

function countOps(trace: TraceFile["original"]): number {
  return trace.traceVersion === 1
    ? trace.ops.length
    : trace.cycles.reduce((total, cycle) => total + cycle.ops.length, 0);
}

async function crashlabInProcess(...args: string[]) {
  const originalArgv = process.argv;
  const originalExitCode = process.exitCode;
  const stdout: string[] = [];
  const stderr: string[] = [];
  const log = vi
    .spyOn(console, "log")
    .mockImplementation((...values: unknown[]) => {
      stdout.push(values.map(String).join(" "));
    });
  const error = vi
    .spyOn(console, "error")
    .mockImplementation((...values: unknown[]) => {
      stderr.push(values.map(String).join(" "));
    });

  process.argv = [process.execPath, CLI, ...args];
  try {
    vi.resetModules();
    await import("../../src/cli.js");
    return {
      status: process.exitCode ?? 0,
      stdout: stdout.join("\n"),
      stderr: stderr.join("\n"),
    };
  } finally {
    process.argv = originalArgv;
    process.exitCode = originalExitCode;
    log.mockRestore();
    error.mockRestore();
  }
}

describe("cli", { timeout: 30000 }, () => {
  it("runs fixed, failing, exhaustive, and invalid invocations in process", async () => {
    const fixed = await crashlabInProcess(
      "--fixed",
      "--seed",
      "2",
      "--ops",
      "1",
    );
    expect(fixed.status).toBe(0);
    expect(fixed.stdout).toContain("RESULT: PASS seed=2");

    const exhaustive = await crashlabInProcess(
      "--exhaustive",
      "--fixed",
      "--seed",
      "2",
      "--ops",
      "1",
    );
    expect(exhaustive.status).toBe(0);
    expect(exhaustive.stdout).toContain("EXHAUSTIVE: PASS");

    const out = join(directory, "in-process-trace.json");
    const failure = await crashlabInProcess(
      "--bug",
      "ackBeforeFsync",
      "--seeds",
      "100",
      "--out",
      out,
    );
    expect(failure.status).toBe(1);
    expect(failure.stdout).toMatch(/RESULT: FAIL seed=\d+/);
    const savedFailure = JSON.parse(readFileSync(out, "utf8")) as TraceFile;
    expect(savedFailure.result.passed).toBe(false);
    expect(failure.stdout).toContain(`seed=${savedFailure.seed}`);

    const invalid = await crashlabInProcess("--bug", "unknownBug");
    expect(invalid.status).toBe(2);
    expect(invalid.stderr).toContain("unknown bug");
  });

  it("covers demo, stats, passing search, and usage errors in process", async () => {
    const out = join(directory, "in-process-demo.json");
    const demoFail = await crashlabInProcess("--demo", "--out", out);
    expect(demoFail.status).toBe(0);
    expect(demoFail.stdout).toContain("crash before fsync(wal)");
    expect(demoFail.stdout).toContain(
      "Check the fix: crashlab --demo --fixed --seed ",
    );
    expect(demoFail.stdout).toContain("RESULT: FAIL seed=");

    const demoPass = await crashlabInProcess(
      "--demo",
      "--fixed",
      "--seeds",
      "5",
    );
    expect(demoPass.status).toBe(0);
    expect(demoPass.stdout).toContain("PASS: no failure in 5 seeds");

    const fixedPass = await crashlabInProcess("--fixed", "--seeds", "5");
    expect(fixedPass.status).toBe(0);
    expect(fixedPass.stdout).toContain("RESULT: PASS seed=-");

    for (const full of [false, true]) {
      const statsArgs = [
        "--stats",
        "--seeds",
        "10",
        ...(full ? ["--full"] : []),
      ];
      const stats = await crashlabInProcess(...statsArgs);
      expect(stats.status).toBe(0);
      expect(stats.stdout).toContain("Stats written to out/stats.json");
      expect(stats.stdout).toContain("RESULT: PASS seed=-");
    }

    const usageCases = [
      [],
      ["--fixed", "--bug", "noCrcCheck"],
      ["--stats", "--demo"],
      ["--stats", "--fixed"],
      ["--stats", "--bug", "ackBeforeFsync"],
      ["--stats", "--exhaustive"],
      ["--stats", "--seed", "1"],
      ["--full"],
      ["--fixed", "--full"],
      ["--exhaustive"],
      ["--exhaustive", "--demo", "--fixed", "--seed", "1"],
      ["--exhaustive", "--bug", "ackBeforeFsync", "--fixed", "--seed", "1"],
      ["--exhaustive", "--fixed"],
      ["--exhaustive", "--fixed", "--seed", "1", "--ops", "7"],
      ["--fixed", "--seeds", "0"],
      ["--fixed", "--ops", "0"],
      ["--fixed", "--seed", "1.5"],
      ["--fixed", "--seed", "abc"],
      ["--unknown"],
    ];
    for (const args of usageCases) {
      const result = await crashlabInProcess(...args);
      expect(result.status, args.join(" ")).toBe(2);
      expect(result.stdout).not.toContain("RESULT:");
    }
  });

  it("runs the demo, then passes the same seed with --fixed", () => {
    const out = join(directory, "nested", "trace.json");
    const demo = crashlab("--demo", "--out", out);
    expect(demo.status).toBe(0);
    const match = RESULT_LINE.exec(demo.last);
    expect(match?.[1]).toBe("FAIL");

    const file = JSON.parse(readFileSync(out, "utf8")) as TraceFile;
    expect(file.fileVersion).toBe(1);
    expect(file.bugs.ackBeforeFsync).toBe(true);
    expect(file.seed).toBe(Number(match?.[2]));
    expect(file.minimal === null ? null : countOps(file.minimal)).toBe(
      file.stats.minimalOps,
    );
    expect(file.stats.shrinkExecutions).toBe(Number(match?.[6]));
    expect(file.result.passed).toBe(false);
    expect(demo.stdout).toContain("crash before fsync(wal)");
    if (!file.result.passed) {
      expect(demo.stdout).toContain(
        `failure ${file.result.signature}: ${file.result.key}`,
      );
    }

    const fixed = crashlab("--demo", "--fixed", "--seed", `${file.seed}`);
    expect(fixed.status).toBe(0);
    expect(fixed.last).toMatch(RESULT_LINE);
    expect(fixed.last).toContain(`RESULT: PASS seed=${file.seed} `);
  });

  it("exits 1 for a failure without --demo", () => {
    const out = join(directory, "bug.json");
    const run = crashlab("--bug", "ackBeforeFsync", "--out", out);
    expect(run.status).toBe(1);
    expect(run.last).toMatch(RESULT_LINE);
    expect(existsSync(out)).toBe(true);
  });

  it("passes a search without writing a file", () => {
    const out = join(directory, "none.json");
    for (const args of [["--fixed"], ["--demo", "--fixed"]]) {
      const run = crashlab(...args, "--seeds", "20", "--out", out);
      expect(run.status).toBe(0);
      expect(run.last).toBe(
        "RESULT: PASS seed=- signature=none originalOps=- minimalOps=- executions=-",
      );
    }
    expect(existsSync(out)).toBe(false);
  });

  it("writes stats in both modes", () => {
    for (const full of [false, true]) {
      const args = ["--stats", "--seeds", "30", ...(full ? ["--full"] : [])];
      const run = crashlabIn(directory, ...args);
      expect(run.status).toBe(0);
      expect(run.last).toBe(
        "RESULT: PASS seed=- signature=none originalOps=- minimalOps=- executions=-",
      );
      expect(run.stdout).toContain("V1 cohort: 30 seeds");
      expect(run.stdout).toContain("V2 cohort: 30 seeds");
      expect(run.stdout).toContain("V2 traces with planned recovery crashes:");
      const report = JSON.parse(
        readFileSync(join(directory, "out", "stats.json"), "utf8"),
      );
      expect(report.full).toBe(full);
      expect(report.versions.v1.seeds).toBe(30);
      expect(report.versions.v2.seeds).toBe(30);
      expect(report.versions.v1.bugs).toHaveLength(6);
      expect(report.versions.v2.bugs).toHaveLength(6);
      expect(report.v2Coverage.recoveryCrashesByBoundary).toHaveLength(6);
    }
  });

  it("exhaustively checks a small fixed trace", () => {
    const run = crashlab(
      "--exhaustive",
      "--fixed",
      "--seed",
      "2",
      "--ops",
      "1",
    );
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("EXHAUSTIVE: PASS");
    expect(run.last).toBe(
      "RESULT: PASS seed=2 signature=none originalOps=1 minimalOps=- executions=-",
    );
  });

  it("allows checkpoint traces with --ops 6", () => {
    const trace = generateTrace(0, { maxOps: 6, versionMode: "v1" });
    expect(trace.traceVersion).toBe(1);
    if (trace.traceVersion === 1) {
      expect(trace.ops.some((op) => op.type === "checkpoint")).toBe(true);
    }
    const run = crashlab(
      "--exhaustive",
      "--fixed",
      "--seed",
      "0",
      "--ops",
      "6",
    );
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("EXHAUSTIVE: PASS");
    expect(run.last).toBe(
      "RESULT: PASS seed=0 signature=none originalOps=4 minimalOps=- executions=-",
    );
  });

  it("exits 2 for usage errors", () => {
    const cases = [
      [],
      ["--fixed", "--bug", "noCrcCheck"],
      ["--stats", "--demo"],
      ["--full"],
      ["--fixed", "--full"],
      ["--bug", "nope"],
      ["--fixed", "--seeds", "0"],
      ["--fixed", "--ops", "0"],
      ["--fixed", "--seed", "1.5"],
      ["--exhaustive"],
      ["--exhaustive", "--fixed", "--seed", "1", "--ops", "7"],
      ["--unknown"],
    ];
    for (const args of cases) {
      const run = crashlab(...args);
      expect(run.status, args.join(" ")).toBe(2);
      expect(run.stdout).not.toContain("RESULT:");
    }
  });
});
