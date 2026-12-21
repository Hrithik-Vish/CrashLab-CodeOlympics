import { useState } from "react";
import type {
  BugFlags,
  Event,
  Result,
  Trace,
  TraceFile,
} from "../../src/types.js";
import type { Screen } from "./App";
import { getTraceOpCount } from "./trace-utils.js";

interface CompareProps {
  traceFile: TraceFile | null;
  onNavigate: (screen: Screen) => void;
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

function firstDifferentEvent(
  left: readonly Event[],
  right: readonly Event[],
): number {
  const sharedLength = Math.min(left.length, right.length);
  for (let index = 0; index < sharedLength; index += 1) {
    if (JSON.stringify(left[index]) !== JSON.stringify(right[index])) {
      return index;
    }
  }
  return left.length === right.length ? -1 : sharedLength;
}

function eventDescription(event: Event): string {
  switch (event.type) {
    case "write":
      return `write ${event.file} · ${event.bytesHex.length / 2} bytes`;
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
      return `crash · ${event.outcomes.length} pending`;
    case "recover":
      return event.ok
        ? "recovery succeeded"
        : `recovery failed · ${event.error ?? "unknown error"}`;
  }
}

export default function Compare({ traceFile, onNavigate }: CompareProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [comparison, setComparison] = useState<CompareResponse | null>(null);
  const trace =
    traceFile === null ? null : (traceFile.minimal ?? traceFile.original);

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
            <span>Workspace</span>
            <span>/</span>
            <strong>Compare</strong>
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
          <p className="eyebrow">No trace open</p>
          <h2>Open a trace in Replay first.</h2>
          <p className="welcome-copy">
            Compare runs the same trace twice — once with its selected bug flags
            and once with every bug flag disabled — and highlights the exact
            event where behavior diverges.
          </p>
          <button
            className="button button-primary"
            onClick={() => onNavigate("run")}
            type="button"
          >
            Choose a sample on Run
          </button>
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
                {trace === null ? 0 : getTraceOpCount(trace)} operations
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
              Click Compare trace to run both versions on the server and
              pinpoint the first event where they diverge.
            </p>
            <div className="next-step-actions">
              <button
                className="button button-quiet"
                onClick={() => onNavigate("replay")}
                type="button"
              >
                Back to Replay
              </button>
              <button
                className="button button-primary"
                disabled={busy}
                onClick={() => void compareTrace()}
                type="button"
              >
                {busy ? "Comparing…" : "Compare trace"}
              </button>
            </div>
          </div>
          <p className="compare-crash-note">
            {trace?.traceVersion === 1
              ? `Both runs crash before disk operation ${trace.crashBeforeDiskOp}.`
              : `Both runs execute ${trace?.cycles.length ?? 0} crash/recovery cycles.`}{" "}
            A bug may change operation order, so this can be a different
            workload step in each run.
          </p>
          {comparison !== null && (
            <>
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
                    noWalTailRepair: false,
                  }}
                  side={comparison.fixed}
                />
              </div>
              <CompareEventLists
                firstDifference={firstDifferentEvent(
                  comparison.selected.events,
                  comparison.fixed.events,
                )}
                selectedEvents={comparison.selected.events}
                fixedEvents={comparison.fixed.events}
              />
            </>
          )}
        </section>
      )}
    </>
  );
}

function CompareEventLists({
  firstDifference,
  selectedEvents,
  fixedEvents,
}: {
  firstDifference: number;
  selectedEvents: readonly Event[];
  fixedEvents: readonly Event[];
}) {
  const differenceDescription =
    firstDifference < 0
      ? "No event differences"
      : selectedEvents[firstDifference] === undefined
        ? `First difference after event ${firstDifference}`
        : `First difference at event ${firstDifference + 1}`;

  function renderEvents(events: readonly Event[], side: string) {
    const rowCount =
      firstDifference < 0
        ? events.length
        : Math.max(events.length, firstDifference + 1);
    return (
      <ol className="compare-event-list" aria-label={`${side} events`}>
        {Array.from({ length: rowCount }, (_, index) => {
          const event = events[index];
          const rowKey =
            event === undefined ? `${side}-missing` : `${side}-${event.i}`;
          return (
            <li
              className={
                index === firstDifference
                  ? "compare-event-row first-difference"
                  : "compare-event-row"
              }
              key={rowKey}
            >
              <span>{String(index).padStart(3, "0")}</span>
              <code>
                {event === undefined
                  ? "No event at this position"
                  : eventDescription(event)}
              </code>
            </li>
          );
        })}
      </ol>
    );
  }

  return (
    <section
      className="compare-event-section"
      aria-label="Event-by-event comparison"
    >
      <div className="compare-event-heading">
        <div>
          <p className="eyebrow">Event by event</p>
          <h2>{differenceDescription}</h2>
        </div>
        {firstDifference >= 0 && (
          <span className="difference-badge">First divergence</span>
        )}
      </div>
      <div className="compare-event-columns">
        <div className="compare-event-column">
          <h3>Selected bug flags</h3>
          {renderEvents(selectedEvents, "selected")}
        </div>
        <div className="compare-event-column">
          <h3>All bugs disabled</h3>
          {renderEvents(fixedEvents, "fixed")}
        </div>
      </div>
    </section>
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
