import { useState } from "react";
import type {
  BugFlags,
  Event,
  FailureSignature,
  Result,
  Trace,
  TraceFile,
} from "../../src/types.js";
import type { Screen } from "./App";
import type { RunSettings } from "./app-state.js";
import { SAMPLE_TRACES } from "./samples.js";
import { parseTraceFile } from "./trace-file.js";
import { getTraceOpCount, isTrace } from "./trace-utils.js";

const BUGS: readonly {
  key: keyof BugFlags;
  label: string;
  summary: string;
}[] = [
  {
    key: "ackBeforeFsync",
    label: "Acknowledge before fsync",
    summary:
      "Tells the caller a write succeeded before it reaches durable disk.",
  },
  {
    key: "noCrcCheck",
    label: "Skip WAL CRC checks",
    summary:
      "Replays torn log records without validating their CRC32 checksum.",
  },
  {
    key: "truncateBeforeSnapshotDurable",
    label: "Truncate WAL before snapshot durability",
    summary: "Wipes the WAL before the replacement snapshot is safely saved.",
  },
  {
    key: "noDirFsyncAfterRename",
    label: "Skip directory fsync after rename",
    summary: "Leaves snapshot renames pending so a crash can drop them.",
  },
  {
    key: "snapshotInPlace",
    label: "Write snapshots in place",
    summary:
      "Overwrites the live snapshot directly instead of using a temp file.",
  },
  {
    key: "noWalTailRepair",
    label: "Leave torn WAL tails unrepaired",
    summary: "Stops recovery at old torn bytes, hiding later acked v2 writes.",
  },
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
  activeTraceName: string | null;
  onSettingsChange: (settings: RunSettings) => void;
  onLastResultChange: (result: string) => void;
  onFailure: (file: TraceFile, name: string) => void;
  onLoadLocal: (file: TraceFile, name: string, target?: Screen) => void;
  onNavigate: (screen: Screen) => void;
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
  activeTraceName,
  onSettingsChange,
  onLastResultChange,
  onFailure,
  onLoadLocal,
  onNavigate,
}: RunProps) {
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedSampleId, setSelectedSampleId] = useState<string>(
    SAMPLE_TRACES[0]?.id ?? "",
  );
  const selectedSample =
    SAMPLE_TRACES.find((entry) => entry.id === selectedSampleId) ??
    SAMPLE_TRACES[0];

  async function handleFileUpload(file: File | undefined) {
    if (file === undefined) return;
    setLoadError(null);
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const traceFile = parseTraceFile(parsed);
      if (traceFile === null) {
        setLoadError("This file is not a valid CrashLab TraceFile.");
        return;
      }
      onLoadLocal(traceFile, file.name, "replay");
    } catch (caught) {
      setLoadError(
        caught instanceof Error ? caught.message : "Could not read this file.",
      );
    }
  }

  function openSelectedSample(target: Screen = "replay") {
    if (selectedSample === undefined) return;
    setLoadError(null);
    onLoadLocal(
      selectedSample.traceFile,
      `Sample · ${selectedSample.fileName}`,
      target,
    );
  }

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
          originalOps: getTraceOpCount(result.failure.trace),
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
            <span>Workspace</span>
            <span>/</span>
            <strong>Start here</strong>
          </div>
          <h1>Explore a crash</h1>
          <p>
            Pick a ready-made sample from <code>samples/traces/</code>, upload
            your own <code>trace.json</code>, or search seeded workloads for
            durability bugs.
          </p>
        </div>
        <label className="button button-quiet file-picker">
          <span className="upload-glyph" aria-hidden="true">
            ↑
          </span>
          Load your trace.json
          <input
            accept=".json,application/json"
            aria-label="Load your trace.json"
            onChange={(event) => {
              void handleFileUpload(event.currentTarget.files?.[0]);
              event.currentTarget.value = "";
            }}
            type="file"
          />
        </label>
      </section>

      <ol className="workflow-strip" aria-label="CrashLab workflow">
        <li>
          <span className="step-num">1</span>
          <div>
            <strong>Pick or find a trace</strong>
            <span>Sample, local file, or seeded search</span>
          </div>
        </li>
        <li>
          <button
            className="workflow-link"
            onClick={() => onNavigate("replay")}
            type="button"
          >
            <span className="step-num">2</span>
            <div>
              <strong>Replay crash bytes</strong>
              <span>Step through disk ops and recovery</span>
            </div>
          </button>
        </li>
        <li>
          <button
            className="workflow-link"
            onClick={() => onNavigate("shrink")}
            type="button"
          >
            <span className="step-num">3</span>
            <div>
              <strong>Shrink failure</strong>
              <span>Cut a long trace to minimal steps</span>
            </div>
          </button>
        </li>
        <li>
          <button
            className="workflow-link"
            onClick={() => onNavigate("compare")}
            type="button"
          >
            <span className="step-num">4</span>
            <div>
              <strong>Compare the fix</strong>
              <span>Side-by-side against fixed store</span>
            </div>
          </button>
        </li>
      </ol>

      {loadError !== null && (
        <div className="notice notice-error workflow-notice" role="alert">
          <strong>Could not load trace</strong>
          <span>{loadError}</span>
        </div>
      )}

      <section className="sample-panel" aria-label="Sample traces">
        <div className="sample-panel-header">
          <div>
            <p className="eyebrow">Ready-to-run inputs · samples/traces/</p>
            <h2>Start with a sample trace</h2>
          </div>
          <label className="button button-quiet file-picker">
            <span className="upload-glyph" aria-hidden="true">
              ↑
            </span>
            Upload your own file
            <input
              accept=".json,application/json"
              aria-label="Upload your own trace.json"
              onChange={(event) => {
                void handleFileUpload(event.currentTarget.files?.[0]);
                event.currentTarget.value = "";
              }}
              type="file"
            />
          </label>
        </div>

        <div className="sample-grid">
          <fieldset className="sample-list" aria-label="Choose a sample trace">
            {SAMPLE_TRACES.map((sample) => {
              const selected = sample.id === selectedSample?.id;
              return (
                <label
                  className={`sample-item${selected ? " selected" : ""}`}
                  key={sample.id}
                >
                  <input
                    checked={selected}
                    className="sample-radio"
                    name="sample-trace"
                    onChange={() => setSelectedSampleId(sample.id)}
                    type="radio"
                    value={sample.id}
                  />
                  <span className="sample-item-top">
                    <strong>{sample.title}</strong>
                    <span
                      className={`sample-pill ${sample.passed ? "sample-pass" : "sample-fail"}`}
                    >
                      {sample.outcome}
                    </span>
                  </span>
                  <span className="sample-item-meta">
                    <span className="sample-version">{sample.version}</span>
                    <span>{sample.bugLabel}</span>
                    <span>· {sample.opsSummary}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>

          {selectedSample !== undefined && (
            <div className="sample-detail">
              <div className="sample-detail-badges">
                <span className="sample-version">
                  {selectedSample.version.toUpperCase()} TRACE
                </span>
                <span
                  className={`result-pill ${selectedSample.passed ? "result-pass" : "result-fail"}`}
                >
                  <span /> {selectedSample.outcome}
                </span>
              </div>
              <h3>{selectedSample.title}</h3>
              <p className="sample-file-path">
                <code>samples/traces/{selectedSample.fileName}</code>
              </p>
              <p className="sample-description">{selectedSample.description}</p>
              <dl className="sample-facts">
                <div>
                  <dt>Bug flag</dt>
                  <dd>{selectedSample.bugLabel}</dd>
                </div>
                <div>
                  <dt>Workload</dt>
                  <dd>{selectedSample.opsSummary}</dd>
                </div>
              </dl>
              <div className="sample-next-step">
                <span className="eyebrow">Suggested next step</span>
                <p>{selectedSample.nextStep}</p>
              </div>
              <div className="sample-detail-actions">
                <button
                  className="button button-primary"
                  onClick={() => openSelectedSample("replay")}
                  type="button"
                >
                  ▶ Start in Replay
                </button>
                {selectedSample.suggestShrink && (
                  <button
                    className="button button-quiet"
                    onClick={() => openSelectedSample("shrink")}
                    type="button"
                  >
                    Open in Shrink
                  </button>
                )}
              </div>
              <p className="sample-local-note">
                Runs locally in your browser — no server required just to load
                and replay.
              </p>
            </div>
          )}
        </div>
      </section>

      <div className="run-grid">
        <section className="run-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Or run a new search (uses server)</p>
              <h2>Search deterministic workloads</h2>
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
                <p className="eyebrow">Bug flags</p>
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
                      noWalTailRepair: false,
                    },
                  })
                }
                type="button"
              >
                Clear all
              </button>
            </div>
            <div className="bug-list">
              {BUGS.map(({ key, label, summary }) => (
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
                  <span className="bug-option-text">
                    <span>{label}</span>
                    <small>{summary}</small>
                  </span>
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
            <p>Searches run one at a time in a worker thread on the server.</p>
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
          <p className="eyebrow">How CrashLab works</p>
          <h2>Every failure has a seed.</h2>
          <p>
            CrashLab simulates a WAL-backed key-value store on an in-memory disk
            that can drop, reorder, or tear pending writes at any disk-operation
            boundary.
          </p>
          {activeTraceName !== null && (
            <div className="aside-active-trace">
              <span className="eyebrow">Currently open</span>
              <strong>{activeTraceName}</strong>
              <button
                className="button button-quiet"
                onClick={() => onNavigate("replay")}
                type="button"
              >
                Resume in Replay
              </button>
            </div>
          )}
          <div className="aside-limit">
            <span>Samples bundled</span>
            <strong>{SAMPLE_TRACES.length} traces</strong>
          </div>
          <div className="aside-limit">
            <span>Max search</span>
            <strong>10,000 seeds</strong>
          </div>
          <div className="aside-limit">
            <span>Max workload</span>
            <strong>200 operations</strong>
          </div>
          <button
            className="text-button aside-stats-link"
            onClick={() => onNavigate("stats")}
            type="button"
          >
            View precomputed stats →
          </button>
        </aside>
      </div>
    </>
  );
}
