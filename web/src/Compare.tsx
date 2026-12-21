import { useState } from "react";
import type {
  BugFlags,
  Event,
  Result,
  Trace,
  TraceFile,
} from "../../src/types.js";

interface CompareProps {
  traceFile: TraceFile | null;
}

interface SideResult {
  events: Event[];
  result: Result;
  crashedMidWorkload: boolean;
  story: string | null;
}

interface CompareResponse {
  selected: SideResult;
  fixed: SideResult;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readError(value: unknown): string | null {
  return isRecord(value) && typeof value.error === "string"
    ? value.error
    : null;
}

function parseSide(value: unknown): SideResult | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value.events) ||
    !isRecord(value.result) ||
    typeof value.result.passed !== "boolean" ||
    typeof value.crashedMidWorkload !== "boolean" ||
    !(value.story === null || typeof value.story === "string")
  ) {
    return null;
  }
  return value as unknown as SideResult;
}

function parseResponse(value: unknown): CompareResponse {
  if (!isRecord(value)) {
    throw new Error("The server returned an invalid comparison.");
  }
  const selected = parseSide(value.selected);
  const fixed = parseSide(value.fixed);
  if (selected === null || fixed === null) {
    throw new Error("The server returned an invalid comparison result.");
  }
  return { selected, fixed };
}

function resultLabel(result: Result): string {
  return result.passed ? "PASS" : result.signature;
}

export default function Compare({ traceFile }: CompareProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [comparison, setComparison] = useState<CompareResponse | null>(null);

  async function compareTrace() {
    if (traceFile === null) return;
    const trace: Trace = traceFile.minimal ?? traceFile.original;
    setBusy(true);
    setError(null);
    setComparison(null);
    try {
      const response = await fetch("/api/compare", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ trace, bugs: traceFile.bugs }),
      });
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error("The server returned an unreadable response.");
      }
      if (response.status === 400) {
        throw new Error(
          readError(payload) ?? "The trace could not be compared.",
        );
      }
      if (response.status === 429) {
        throw new Error(
          "Another search or shrink is already running. Wait for it to finish, then try again.",
        );
      }
      if (!response.ok) {
        throw new Error(
          readError(payload) ??
            `Compare failed with server status ${response.status}.`,
        );
      }
      setComparison(parseResponse(payload));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Compare failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="page-intro">
        <div>
          <div className="breadcrumb">
            <span>WORKSPACE</span>
            <span>/</span>
            <strong>COMPARE</strong>
          </div>
          <h1>Compare the fix</h1>
          <p>
            Run the currently open trace with selected bug flags and with all
            flags off.
          </p>
        </div>
      </section>
      {traceFile === null ? (
        <section className="welcome-panel">
          <div className="welcome-icon" aria-hidden="true">
            ⌁
          </div>
          <p className="eyebrow">NO TRACE OPEN</p>
          <h2>Open a trace in Replay first.</h2>
          <p className="welcome-copy">
            Compare runs the same trace with its selected bug flags and again
            with every bug flag disabled.
          </p>
        </section>
      ) : (
        <section className="operation-panel">
          <div className="operation-summary">
            <span className="file-icon">TRACE</span>
            <div>
              <strong>
                {traceFile.seed === null
                  ? "Hand-written trace"
                  : `Seed ${traceFile.seed}`}
              </strong>
              <span>
                {(traceFile.minimal ?? traceFile.original).ops.length}{" "}
                operations
              </span>
            </div>
          </div>
          {error !== null && (
            <div className="notice notice-error" role="alert">
              <strong>Compare could not run</strong>
              <span>{error}</span>
            </div>
          )}
          <div className="operation-actions">
            <p>
              Selected bug flags will be compared against the fully fixed
              behavior.
            </p>
            <button
              className="button button-primary"
              disabled={busy}
              onClick={() => void compareTrace()}
              type="button"
            >
              {busy ? "Comparing…" : "Compare trace"}
            </button>
          </div>
          <p className="compare-crash-note">
            Both runs crash before disk operation{" "}
            <code>
              {(traceFile.minimal ?? traceFile.original).crashBeforeDiskOp}
            </code>
            . A bug may change operation order, so this can be a different
            workload step in each run.
          </p>
          {comparison !== null && (
            <div className="compare-results">
              <CompareCard
                label="Selected bug flags"
                bugs={traceFile.bugs}
                side={comparison.selected}
              />
              <CompareCard
                label="All bugs disabled"
                bugs={{
                  ackBeforeFsync: false,
                  noCrcCheck: false,
                  truncateBeforeSnapshotDurable: false,
                  noDirFsyncAfterRename: false,
                  snapshotInPlace: false,
                }}
                side={comparison.fixed}
              />
            </div>
          )}
        </section>
      )}
    </>
  );
}

function CompareCard({
  label,
  bugs,
  side,
}: {
  label: string;
  bugs: BugFlags;
  side: SideResult;
}) {
  const activeBugs = Object.entries(bugs)
    .filter(([, active]) => active)
    .map(([name]) => name);
  return (
    <article className="compare-card">
      <div className="compare-card-heading">
        <div>
          <p className="eyebrow">{label.toUpperCase()}</p>
          <h2>{resultLabel(side.result)}</h2>
        </div>
        <span
          className={`result-pill ${side.result.passed ? "result-pass" : "result-fail"}`}
        >
          <span /> {side.result.passed ? "PASS" : "FAIL"}
        </span>
      </div>
      <p className="compare-bugs">
        {activeBugs.length === 0
          ? "No active bug flags"
          : activeBugs.join(", ")}
      </p>
      <p className="compare-event-count">
        {side.events.length} recorded events
      </p>
      {side.story !== null && <p className="compare-story">{side.story}</p>}
    </article>
  );
}
