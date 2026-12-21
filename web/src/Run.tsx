import { useState } from "react";
import type {
  BugFlags,
  Event,
  FailureSignature,
  Result,
  Trace,
  TraceFile,
} from "../../src/types.js";
import type { RunSettings } from "./app-state.js";

const BUGS: readonly {
  key: keyof BugFlags;
  label: string;
}[] = [
  { key: "ackBeforeFsync", label: "Acknowledge before fsync" },
  { key: "noCrcCheck", label: "Skip WAL CRC checks" },
  {
    key: "truncateBeforeSnapshotDurable",
    label: "Truncate WAL before snapshot durability",
  },
  { key: "noDirFsyncAfterRename", label: "Skip directory fsync after rename" },
  { key: "snapshotInPlace", label: "Write snapshots in place" },
];

const SIGNATURES: readonly FailureSignature[] = [
  "ACKED_KEY_LOST",
  "STALE_VALUE",
  "CORRUPT_VALUE",
  "PHANTOM_KEY",
  "RECOVERY_CRASHED",
];

interface RunProps {
  settings: RunSettings;
  lastResult: string | null;
  onSettingsChange: (settings: RunSettings) => void;
  onLastResultChange: (result: string) => void;
  onFailure: (file: TraceFile, name: string) => void;
}

interface SearchFailure {
  seed: number;
  trace: Trace;
  output: {
    events: Event[];
    result: Result;
  };
}

interface SearchResponse {
  failure: SearchFailure | null;
  seedsTried: number;
  story: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTrace(value: unknown): value is Trace {
  return (
    isRecord(value) &&
    value.traceVersion === 1 &&
    (value.seed === null ||
      (typeof value.seed === "number" && Number.isSafeInteger(value.seed))) &&
    typeof value.crashBeforeDiskOp === "number" &&
    Number.isSafeInteger(value.crashBeforeDiskOp) &&
    value.crashBeforeDiskOp >= 0 &&
    Array.isArray(value.ops) &&
    value.ops.length <= 200 &&
    value.ops.every(
      (op) =>
        isRecord(op) &&
        (op.type === "checkpoint" ||
          (op.type === "put" &&
            typeof op.key === "string" &&
            typeof op.value === "string")),
    ) &&
    Array.isArray(value.crashDecisions) &&
    value.crashDecisions.every(
      (decision) =>
        isRecord(decision) &&
        (decision.keep === "all" ||
          decision.keep === "none" ||
          decision.keep === "torn"),
    )
  );
}

function isEventList(value: unknown): value is Event[] {
  return (
    Array.isArray(value) &&
    value.every(
      (event) =>
        isRecord(event) &&
        typeof event.type === "string" &&
        typeof event.i === "number" &&
        Number.isSafeInteger(event.i) &&
        (event.opIndex === null ||
          (typeof event.opIndex === "number" &&
            Number.isSafeInteger(event.opIndex))),
    )
  );
}

function isFailureResult(value: unknown): value is Result {
  return (
    isRecord(value) &&
    value.passed === false &&
    SIGNATURES.includes(value.signature as FailureSignature) &&
    (value.key === null || typeof value.key === "string") &&
    typeof value.message === "string"
  );
}

function parseSearchResponse(value: unknown): SearchResponse {
  if (
    !isRecord(value) ||
    typeof value.seedsTried !== "number" ||
    !Number.isSafeInteger(value.seedsTried) ||
    value.seedsTried < 0 ||
    !(value.story === null || typeof value.story === "string")
  ) {
    throw new Error("The server returned an invalid search response.");
  }
  if (value.failure === null) {
    return { failure: null, seedsTried: value.seedsTried, story: value.story };
  }
  const failure = value.failure;
  if (
    !isRecord(failure) ||
    typeof failure.seed !== "number" ||
    !Number.isSafeInteger(failure.seed) ||
    !isTrace(failure.trace) ||
    !isRecord(failure.output) ||
    !isEventList(failure.output.events) ||
    !isFailureResult(failure.output.result) ||
    typeof failure.output.crashedMidWorkload !== "boolean"
  ) {
    throw new Error("The server returned an invalid failure trace.");
  }
  return {
    failure: {
      seed: failure.seed,
      trace: failure.trace,
      output: {
        events: failure.output.events,
        result: failure.output.result,
      },
    },
    seedsTried: value.seedsTried,
    story: value.story,
  };
}

function readErrorMessage(value: unknown): string | null {
  return isRecord(value) && typeof value.error === "string"
    ? value.error
    : null;
}

export default function Run({
  settings,
  lastResult,
  onSettingsChange,
  onLastResultChange,
  onFailure,
}: RunProps) {
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function search() {
    const firstSeedNumber = Number(settings.firstSeed);
    const seedCountNumber = Number(settings.seedCount);
    const maxOpsNumber = Number(settings.maxOps);
    if (!Number.isSafeInteger(firstSeedNumber) || firstSeedNumber < 0) {
      setError("First seed must be a non-negative safe integer.");
      return;
    }
    if (
      !Number.isSafeInteger(seedCountNumber) ||
      seedCountNumber < 1 ||
      seedCountNumber > 10_000
    ) {
      setError("Seed count must be between 1 and 10,000.");
      return;
    }
    if (
      !Number.isSafeInteger(maxOpsNumber) ||
      maxOpsNumber < 1 ||
      maxOpsNumber > 200
    ) {
      setError("Operations per trace must be between 1 and 200.");
      return;
    }

    setError(null);
    setIsSearching(true);
    try {
      const response = await fetch("/api/search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bugs: settings.bugs,
          firstSeed: firstSeedNumber,
          seedCount: seedCountNumber,
          maxOps: maxOpsNumber,
        }),
      });
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error("The server returned an unreadable response.");
      }

      if (response.status === 400) {
        throw new Error(
          readErrorMessage(payload) ??
            "The search settings were rejected. Check the seed and operation limits.",
        );
      }
      if (response.status === 429) {
        throw new Error(
          "Another search or shrink is already running. Wait for it to finish, then try again.",
        );
      }
      if (!response.ok) {
        throw new Error(
          readErrorMessage(payload) ??
            `Search failed with server status ${response.status}.`,
        );
      }

      const result = parseSearchResponse(payload);
      if (result.failure === null) {
        onLastResultChange(`No failure found in ${result.seedsTried} seeds.`);
        return;
      }
      const file: TraceFile = {
        fileVersion: 1,
        bugs: settings.bugs,
        seed: result.failure.seed,
        original: result.failure.trace,
        minimal: null,
        events: result.failure.output.events,
        result: result.failure.output.result,
        stats: {
          seedsTried: result.seedsTried,
          shrinkExecutions: 0,
          originalOps: result.failure.trace.ops.length,
          minimalOps: null,
        },
      };
      onLastResultChange(
        `Failure ${result.failure.output.result.passed ? "" : result.failure.output.result.signature} found at seed ${result.failure.seed} after ${result.seedsTried} seed${result.seedsTried === 1 ? "" : "s"}.`,
      );
      onFailure(file, `Search failure · seed ${result.failure.seed}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Search failed.");
    } finally {
      setIsSearching(false);
    }
  }

  return (
    <>
      <section className="page-intro">
        <div>
          <div className="breadcrumb">
            <span>WORKSPACE</span>
            <span>/</span>
            <strong>RUN</strong>
          </div>
          <h1>Find a failure</h1>
          <p>Search deterministic workloads for crash-consistency bugs.</p>
        </div>
      </section>

      <div className="run-grid">
        <section className="run-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">SEARCH CONFIGURATION</p>
              <h2>Workload range</h2>
            </div>
          </div>
          <div className="run-fields">
            <label>
              <span>First seed</span>
              <input
                min="0"
                onChange={(event) =>
                  onSettingsChange({
                    ...settings,
                    firstSeed: event.currentTarget.value,
                  })
                }
                type="number"
                value={settings.firstSeed}
              />
            </label>
            <label>
              <span>
                Seeds to try <small>1–10,000</small>
              </span>
              <input
                max="10000"
                min="1"
                onChange={(event) =>
                  onSettingsChange({
                    ...settings,
                    seedCount: event.currentTarget.value,
                  })
                }
                type="number"
                value={settings.seedCount}
              />
            </label>
            <label>
              <span>
                Maximum operations <small>1–200</small>
              </span>
              <input
                max="200"
                min="1"
                onChange={(event) =>
                  onSettingsChange({
                    ...settings,
                    maxOps: event.currentTarget.value,
                  })
                }
                type="number"
                value={settings.maxOps}
              />
            </label>
          </div>
          <div className="bug-picker">
            <div className="bug-picker-heading">
              <div>
                <p className="eyebrow">MUTATION FLAGS</p>
                <h2>Inject bugs</h2>
              </div>
              <button
                className="text-button"
                onClick={() =>
                  onSettingsChange({
                    ...settings,
                    bugs: {
                      ackBeforeFsync: false,
                      noCrcCheck: false,
                      truncateBeforeSnapshotDurable: false,
                      noDirFsyncAfterRename: false,
                      snapshotInPlace: false,
                    },
                  })
                }
                type="button"
              >
                Clear all
              </button>
            </div>
            <div className="bug-list">
              {BUGS.map(({ key, label }) => (
                <label className="bug-option" key={key}>
                  <input
                    checked={settings.bugs[key]}
                    onChange={(event) =>
                      onSettingsChange({
                        ...settings,
                        bugs: {
                          ...settings.bugs,
                          [key]: event.currentTarget.checked,
                        },
                      })
                    }
                    type="checkbox"
                  />
                  <span className="custom-checkbox" />
                  <span>{label}</span>
                  <code>{key}</code>
                </label>
              ))}
            </div>
          </div>
          {error !== null && (
            <div className="notice notice-error" role="alert">
              <strong>Search could not run</strong>
              <span>{error}</span>
            </div>
          )}
          {lastResult !== null && (
            <output className="notice notice-result">{lastResult}</output>
          )}
          <div className="run-actions">
            <p>Searches run one at a time in a worker thread.</p>
            <button
              className="button button-primary run-button"
              disabled={isSearching}
              onClick={() => void search()}
              type="button"
            >
              {isSearching ? (
                <>
                  <span className="loading-spinner" />
                  Searching…
                </>
              ) : (
                "▶  Run search"
              )}
            </button>
          </div>
        </section>
        <aside className="run-aside">
          <div className="run-aside-mark">⌁</div>
          <p className="eyebrow">DETERMINISTIC SEARCH</p>
          <h2>Every failure has a seed.</h2>
          <p>
            CrashLab replays seeded workloads, injects a crash at a disk
            operation boundary, and checks the recovered state against
            acknowledged writes.
          </p>
          <div className="aside-limit">
            <span>MAX SEARCH</span>
            <strong>10,000 seeds</strong>
          </div>
          <div className="aside-limit">
            <span>MAX WORKLOAD</span>
            <strong>200 operations</strong>
          </div>
        </aside>
      </div>
    </>
  );
}
