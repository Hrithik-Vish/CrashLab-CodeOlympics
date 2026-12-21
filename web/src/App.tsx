import { useMemo, useState } from "react";
import { failureStory } from "../../src/story.js";
import type {
  BugFlags,
  CrashOutcome,
  Event,
  FailureSignature,
  Trace,
  TraceFile,
} from "../../src/types.js";

const BUG_KEYS = [
  "ackBeforeFsync",
  "noCrcCheck",
  "truncateBeforeSnapshotDurable",
  "noDirFsyncAfterRename",
  "snapshotInPlace",
] as const satisfies readonly (keyof BugFlags)[];

const FILE_NAMES = ["wal", "snapshot", "snapshot.tmp"] as const;
const FAILURE_SIGNATURES = [
  "ACKED_KEY_LOST",
  "STALE_VALUE",
  "CORRUPT_VALUE",
  "PHANTOM_KEY",
  "RECOVERY_CRASHED",
] as const satisfies readonly FailureSignature[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function isBugFlags(value: unknown): value is BugFlags {
  return (
    isRecord(value) && BUG_KEYS.every((key) => typeof value[key] === "boolean")
  );
}

function isTrace(value: unknown): value is Trace {
  return (
    isRecord(value) &&
    value.traceVersion === 1 &&
    (value.seed === null || isInteger(value.seed)) &&
    isInteger(value.crashBeforeDiskOp) &&
    value.crashBeforeDiskOp >= 0 &&
    Array.isArray(value.ops) &&
    value.ops.length <= 200 &&
    value.ops.every((operation) => {
      if (!isRecord(operation)) return false;
      if (operation.type === "checkpoint") return true;
      return (
        operation.type === "put" &&
        typeof operation.key === "string" &&
        operation.key.length > 0 &&
        operation.key.length <= 64 &&
        typeof operation.value === "string" &&
        operation.value.length > 0 &&
        operation.value.length <= 64
      );
    }) &&
    Array.isArray(value.crashDecisions) &&
    value.crashDecisions.every(
      (decision) =>
        isRecord(decision) &&
        (decision.keep === "all" ||
          decision.keep === "none" ||
          decision.keep === "torn") &&
        (decision.tornBytes === undefined ||
          (isInteger(decision.tornBytes) && decision.tornBytes >= 0)),
    )
  );
}

function isCrashOutcome(value: unknown): value is CrashOutcome {
  return (
    isRecord(value) &&
    isInteger(value.pendingIndex) &&
    (value.kind === "write" ||
      value.kind === "truncate" ||
      value.kind === "rename") &&
    typeof value.target === "string" &&
    (value.applied === "all" ||
      value.applied === "none" ||
      value.applied === "torn") &&
    (value.bytesKept === undefined ||
      (isInteger(value.bytesKept) && value.bytesKept >= 0)) &&
    (value.bytesTotal === undefined ||
      (isInteger(value.bytesTotal) && value.bytesTotal >= 0))
  );
}

function isEvent(value: unknown): value is Event {
  if (
    !isRecord(value) ||
    !isInteger(value.i) ||
    !(value.opIndex === null || isInteger(value.opIndex))
  ) {
    return false;
  }
  switch (value.type) {
    case "write":
      return (
        isInteger(value.diskSeq) &&
        FILE_NAMES.includes(value.file as (typeof FILE_NAMES)[number]) &&
        typeof value.bytesHex === "string" &&
        /^(?:[0-9a-f]{2})*$/i.test(value.bytesHex)
      );
    case "fsync":
    case "truncate":
      return (
        isInteger(value.diskSeq) &&
        FILE_NAMES.includes(value.file as (typeof FILE_NAMES)[number])
      );
    case "rename":
      return (
        isInteger(value.diskSeq) &&
        FILE_NAMES.includes(value.from as (typeof FILE_NAMES)[number]) &&
        FILE_NAMES.includes(value.to as (typeof FILE_NAMES)[number])
      );
    case "fsyncDir":
      return isInteger(value.diskSeq);
    case "ack":
      return typeof value.key === "string" && typeof value.value === "string";
    case "crash":
      return (
        Array.isArray(value.outcomes) && value.outcomes.every(isCrashOutcome)
      );
    case "recover":
      return (
        typeof value.ok === "boolean" &&
        (value.error === undefined || typeof value.error === "string") &&
        (value.state === undefined ||
          (isRecord(value.state) &&
            Object.values(value.state).every(
              (item) => typeof item === "string",
            )))
      );
    default:
      return false;
  }
}

function isResult(value: unknown): value is TraceFile["result"] {
  if (!isRecord(value)) return false;
  if (value.passed === true) return true;
  return (
    value.passed === false &&
    FAILURE_SIGNATURES.includes(
      value.signature as (typeof FAILURE_SIGNATURES)[number],
    ) &&
    (value.key === null || typeof value.key === "string") &&
    typeof value.message === "string"
  );
}

function isTraceFile(value: unknown): value is TraceFile {
  if (
    !isRecord(value) ||
    value.fileVersion !== 1 ||
    !isBugFlags(value.bugs) ||
    !(value.seed === null || isInteger(value.seed)) ||
    !isTrace(value.original) ||
    !(value.minimal === null || isTrace(value.minimal)) ||
    !Array.isArray(value.events) ||
    !value.events.every(isEvent) ||
    !isResult(value.result) ||
    !isRecord(value.stats)
  ) {
    return false;
  }
  const stats = value.stats;
  return (
    isInteger(stats.seedsTried) &&
    stats.seedsTried >= 0 &&
    isInteger(stats.shrinkExecutions) &&
    stats.shrinkExecutions >= 0 &&
    isInteger(stats.originalOps) &&
    stats.originalOps >= 0 &&
    (stats.minimalOps === null ||
      (isInteger(stats.minimalOps) && stats.minimalOps >= 0))
  );
}

function getStoryTrace(file: TraceFile): Trace {
  return file.minimal ?? file.original;
}

function deriveCrashedMidWorkload(file: TraceFile, trace: Trace): boolean {
  const lastOpIndex = trace.ops.length - 1;
  if (lastOpIndex < 0 || !file.events.some((event) => event.type === "crash")) {
    return false;
  }
  const lastOperation = trace.ops[lastOpIndex];
  if (lastOperation === undefined) return false;
  const operationEvents = file.events.filter(
    (event) => event.opIndex === lastOpIndex,
  );

  if (lastOperation.type === "put") {
    const ackIndex = operationEvents.findIndex(
      (event) =>
        event.type === "ack" &&
        event.key === lastOperation.key &&
        event.value === lastOperation.value,
    );
    if (ackIndex < 0) return true;
    return (
      file.bugs.ackBeforeFsync &&
      !operationEvents
        .slice(ackIndex + 1)
        .some((event) => event.type === "fsync" && event.file === "wal")
    );
  }

  const lastEvent = operationEvents.at(-1);
  if (lastEvent === undefined) return true;
  if (file.bugs.truncateBeforeSnapshotDurable) {
    if (file.bugs.snapshotInPlace) {
      return lastEvent.type !== "fsync" || lastEvent.file !== "snapshot";
    }
    return file.bugs.noDirFsyncAfterRename
      ? lastEvent.type !== "rename"
      : lastEvent.type !== "fsyncDir";
  }
  return lastEvent.type !== "fsync" || lastEvent.file !== "wal";
}

function eventLabel(event: Event): string {
  switch (event.type) {
    case "write":
      return `write ${event.file}`;
    case "fsync":
      return `fsync ${event.file}`;
    case "rename":
      return `rename ${event.from} → ${event.to}`;
    case "fsyncDir":
      return "fsync directory";
    case "truncate":
      return `truncate ${event.file}`;
    case "ack":
      return `ack ${event.key}=${event.value}`;
    case "crash":
      return `crash · ${event.outcomes.length} pending operation${event.outcomes.length === 1 ? "" : "s"}`;
    case "recover":
      return event.ok ? "recovery complete" : "recovery failed";
  }
}

function formatBytes(bytesHex: string): string[] {
  return bytesHex.match(/.{2}/g) ?? [];
}

function ReplayTimeline({
  file,
  trace,
}: {
  file: TraceFile;
  trace: Trace;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [revealedBytes, setRevealedBytes] = useState(0);
  const activeEvent = file.events[activeIndex];
  const outcomes = activeEvent?.type === "crash" ? activeEvent.outcomes : [];
  const pendingWriteBytes = outcomes.reduce((total, outcome) => {
    if (outcome.kind !== "write") return total;
    const sourceWrite = file.events.find(
      (event) => event.type === "write" && event.file === outcome.target,
    );
    const payloadLength =
      sourceWrite?.type === "write"
        ? formatBytes(sourceWrite.bytesHex).length
        : 0;
    return total + (outcome.bytesTotal ?? payloadLength);
  }, 0);
  const selectedTraceOp =
    activeEvent?.opIndex === null || activeEvent?.opIndex === undefined
      ? null
      : trace.ops[activeEvent.opIndex];

  function selectEvent(index: number) {
    setActiveIndex(index);
    setRevealedBytes(0);
  }

  return (
    <section className="replay-workspace" aria-label="Trace replay">
      <div className="timeline-panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">EVENT LOG</p>
            <h2>Replay timeline</h2>
          </div>
          <span className="event-count">{file.events.length} events</span>
        </div>
        <ol className="timeline-list" aria-label="Trace events">
          {file.events.map((event, index) => (
            <li className="timeline-item" key={`${event.i}-${event.type}`}>
              <button
                className={`timeline-event${index === activeIndex ? " selected" : ""}`}
                onClick={() => selectEvent(index)}
                type="button"
              >
                <span className="event-index">
                  {String(event.i).padStart(3, "0")}
                </span>
                <span className={`event-marker marker-${event.type}`} />
                <span className="event-name">{eventLabel(event)}</span>
                {event.opIndex !== null && (
                  <span className="event-op">op {event.opIndex + 1}</span>
                )}
              </button>
            </li>
          ))}
          {file.events.length === 0 && (
            <li className="empty-events">This trace has no recorded events.</li>
          )}
        </ol>
        <div className="timeline-controls">
          <button
            className="button button-quiet"
            disabled={activeIndex <= 0}
            onClick={() => selectEvent(activeIndex - 1)}
            type="button"
          >
            ← Previous event
          </button>
          <button
            className="button button-primary"
            disabled={activeIndex >= file.events.length - 1}
            onClick={() => selectEvent(activeIndex + 1)}
            type="button"
          >
            Next event →
          </button>
        </div>
      </div>

      <aside className="detail-panel">
        <p className="eyebrow">INSPECTING EVENT</p>
        {activeEvent === undefined ? (
          <div className="detail-empty">Select an event to inspect.</div>
        ) : (
          <>
            <h2>{eventLabel(activeEvent)}</h2>
            <p className="detail-subtitle">
              Event {activeEvent.i + 1} of {file.events.length}
              {selectedTraceOp?.type === "put" &&
                ` · put ${selectedTraceOp.key}=${selectedTraceOp.value}`}
              {selectedTraceOp?.type === "checkpoint" && " · checkpoint"}
            </p>
            {activeEvent.type === "write" && (
              <div className="byte-inspector">
                <div className="byte-inspector-heading">
                  <span>Write payload</span>
                  <span>{formatBytes(activeEvent.bytesHex).length} bytes</span>
                </div>
                <code className="byte-stream">
                  {formatBytes(activeEvent.bytesHex).map((byte, index) => (
                    <span
                      className={
                        index < revealedBytes
                          ? "byte-token revealed"
                          : "byte-token"
                      }
                      key={`${index}-${byte}`}
                    >
                      {byte}
                    </span>
                  ))}
                </code>
                <button
                  className="button button-quiet byte-step"
                  disabled={
                    revealedBytes >= formatBytes(activeEvent.bytesHex).length
                  }
                  onClick={() => setRevealedBytes((count) => count + 1)}
                  type="button"
                >
                  Step byte (
                  {Math.min(
                    revealedBytes,
                    formatBytes(activeEvent.bytesHex).length,
                  )}
                  /{formatBytes(activeEvent.bytesHex).length})
                </button>
              </div>
            )}
            {activeEvent.type === "crash" && (
              <div className="crash-detail">
                <div className="byte-inspector-heading">
                  <span>Pending operations at crash</span>
                  <span>{pendingWriteBytes} write bytes</span>
                </div>
                {activeEvent.outcomes.length === 0 ? (
                  <p className="empty-events">No pending disk operations.</p>
                ) : (
                  (() => {
                    let crashByteOffset = 0;
                    return activeEvent.outcomes.map((outcome) => {
                      if (outcome.kind !== "write") {
                        return (
                          <div
                            className="outcome-row"
                            key={`${outcome.pendingIndex}-${outcome.target}`}
                          >
                            <span>{outcome.target}</span>
                            <strong className={`outcome-${outcome.applied}`}>
                              {outcome.applied}
                            </strong>
                          </div>
                        );
                      }
                      const sourceWrite = [...file.events.slice(0, activeIndex)]
                        .reverse()
                        .find(
                          (event) =>
                            event.type === "write" &&
                            event.file === outcome.target,
                        );
                      const bytes =
                        sourceWrite?.type === "write"
                          ? formatBytes(sourceWrite.bytesHex)
                          : [];
                      const totalBytes = outcome.bytesTotal ?? bytes.length;
                      const byteCount = Math.min(
                        Math.max(0, revealedBytes - crashByteOffset),
                        totalBytes,
                      );
                      crashByteOffset += totalBytes;
                      return (
                        <div
                          className="outcome-write"
                          key={`${outcome.pendingIndex}-${outcome.target}`}
                        >
                          <div className="outcome-row">
                            <span>{outcome.target}</span>
                            <strong className={`outcome-${outcome.applied}`}>
                              {outcome.applied === "torn"
                                ? `torn · ${outcome.bytesKept ?? 0}/${outcome.bytesTotal ?? bytes.length} bytes`
                                : outcome.applied}
                            </strong>
                          </div>
                          <code className="byte-stream crash-bytes">
                            {bytes.slice(0, byteCount).map((byte, index) => (
                              <span
                                className={
                                  index < (outcome.bytesKept ?? 0)
                                    ? "byte-token kept"
                                    : "byte-token discarded"
                                }
                                key={`${index}-${byte}`}
                              >
                                {byte}
                              </span>
                            ))}
                            {bytes.length === 0 && (
                              <span className="byte-token">
                                payload unavailable
                              </span>
                            )}
                          </code>
                        </div>
                      );
                    });
                  })()
                )}
                {pendingWriteBytes > 0 && (
                  <button
                    className="button button-quiet byte-step"
                    disabled={revealedBytes >= pendingWriteBytes}
                    onClick={() => setRevealedBytes((count) => count + 1)}
                    type="button"
                  >
                    Step crash byte ({revealedBytes})
                  </button>
                )}
              </div>
            )}
            {activeEvent.type === "recover" && (
              <div className="recovery-detail">
                {activeEvent.ok ? (
                  <>
                    <span className="recovery-status">Recovery succeeded</span>
                    <pre>
                      {JSON.stringify(activeEvent.state ?? {}, null, 2)}
                    </pre>
                  </>
                ) : (
                  <span className="recovery-failed">
                    {activeEvent.error ?? "Recovery failed"}
                  </span>
                )}
              </div>
            )}
            {activeEvent.type !== "write" &&
              activeEvent.type !== "crash" &&
              activeEvent.type !== "recover" && (
                <dl className="event-properties">
                  {"diskSeq" in activeEvent && (
                    <>
                      <dt>Disk operation</dt>
                      <dd>#{activeEvent.diskSeq}</dd>
                    </>
                  )}
                  {activeEvent.type === "ack" && (
                    <>
                      <dt>Acknowledged value</dt>
                      <dd>
                        {activeEvent.key} = {activeEvent.value}
                      </dd>
                    </>
                  )}
                </dl>
              )}
          </>
        )}
      </aside>
    </section>
  );
}

export default function App() {
  const [traceFile, setTraceFile] = useState<TraceFile | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const story = useMemo(() => {
    if (traceFile === null || traceFile.result.passed) return null;
    const trace = getStoryTrace(traceFile);
    try {
      return failureStory(
        trace,
        traceFile.events,
        traceFile.result,
        deriveCrashedMidWorkload(traceFile, trace),
      );
    } catch (error) {
      return `Could not build failure story: ${error instanceof Error ? error.message : String(error)}`;
    }
  }, [traceFile]);

  async function loadFile(file: File | undefined) {
    if (file === undefined) return;
    setTraceFile(null);
    setFileName(null);
    setLoadError(null);
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (!isTraceFile(parsed)) {
        throw new Error("This file is not a valid CrashLab TraceFile.");
      }
      setTraceFile(parsed);
      setFileName(file.name);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : "Could not read this file.",
      );
    }
  }

  const replayTrace = traceFile === null ? null : getStoryTrace(traceFile);

  return (
    <main className="app-shell">
      <header className="topbar">
        <a aria-label="CrashLab home" className="brand" href="/">
          <span className="brand-mark">C</span>
          <span>
            Crash<span className="brand-light">Lab</span>
          </span>
        </a>
        <div className="topbar-meta">
          <span className="server-indicator" />
          <span>LOCAL TRACE VIEWER</span>
        </div>
      </header>

      <section className="page-intro">
        <div>
          <div className="breadcrumb">
            <span>WORKSPACE</span>
            <span>/</span>
            <strong>REPLAY</strong>
          </div>
          <h1>Replay a crash</h1>
          <p>
            Inspect every disk event and step through the bytes that survived.
          </p>
        </div>
        <label className="button button-primary file-picker">
          <span className="upload-glyph" aria-hidden="true">
            ↑
          </span>
          Load trace.json
          <input
            accept=".json,application/json"
            aria-label="Load trace.json"
            onChange={(event) => {
              void loadFile(event.currentTarget.files?.[0]);
              event.currentTarget.value = "";
            }}
            type="file"
          />
        </label>
      </section>

      {loadError !== null && (
        <div className="notice notice-error" role="alert">
          <strong>Could not load trace</strong>
          <span>{loadError}</span>
        </div>
      )}

      {traceFile === null ? (
        <section className="welcome-panel">
          <div className="welcome-icon" aria-hidden="true">
            <span>⌁</span>
          </div>
          <p className="eyebrow">TRACE REPLAY</p>
          <h2>Bring a trace to life.</h2>
          <p className="welcome-copy">
            Open a CrashLab <code>trace.json</code> to inspect its recorded
            events, recovery result, and crash outcomes. The file is read in
            this browser and is never sent to a server.
          </p>
          <label className="button button-primary file-picker">
            Choose trace.json
            <input
              accept=".json,application/json"
              aria-label="Choose trace.json"
              onChange={(event) => {
                void loadFile(event.currentTarget.files?.[0]);
                event.currentTarget.value = "";
              }}
              type="file"
            />
          </label>
          <div className="privacy-note">
            <span>●</span> Local only · no upload
          </div>
        </section>
      ) : (
        <>
          <section className="trace-summary">
            <div className="trace-file-label">
              <span className="file-icon">JSON</span>
              <div>
                <strong>{fileName}</strong>
                <span>
                  Seed {traceFile.seed ?? "hand-written"} ·{" "}
                  {replayTrace?.ops.length ?? 0} operations
                </span>
              </div>
            </div>
            <div className="summary-stats">
              <div>
                <span>EVENTS</span>
                <strong>{traceFile.events.length}</strong>
              </div>
              <div>
                <span>SHRINK RUNS</span>
                <strong>{traceFile.stats.shrinkExecutions}</strong>
              </div>
              <span
                className={`result-pill ${traceFile.result.passed ? "result-pass" : "result-fail"}`}
              >
                <span />{" "}
                {traceFile.result.passed ? "PASS" : traceFile.result.signature}
              </span>
              <button
                className="button button-quiet"
                onClick={() => {
                  setTraceFile(null);
                  setFileName(null);
                }}
                type="button"
              >
                Close trace
              </button>
            </div>
          </section>

          {!traceFile.result.passed && story !== null && (
            <section className="failure-story">
              <div className="failure-icon" aria-hidden="true">
                !
              </div>
              <div>
                <p className="eyebrow">
                  FAILURE STORY · {traceFile.result.signature}
                </p>
                <p>{story}</p>
              </div>
            </section>
          )}

          <div className="replay-heading">
            <div>
              <p className="eyebrow">BYTE-LEVEL INSPECTION</p>
              <h2>Recorded execution</h2>
            </div>
            <span className="local-badge">
              <span /> Loaded locally
            </span>
          </div>
          {replayTrace !== null && (
            <ReplayTimeline file={traceFile} trace={replayTrace} />
          )}
        </>
      )}

      <footer className="app-footer">
        <span>
          CRASHLAB <span className="footer-divider">/</span> DETERMINISTIC
          CRASH-CONSISTENCY TESTING
        </span>
        <span>TRACE DATA STAYS IN YOUR BROWSER</span>
      </footer>
    </main>
  );
}
