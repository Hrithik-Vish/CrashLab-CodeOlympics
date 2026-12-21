import { useState } from "react";
import type { Event, Result, Trace, TraceFile } from "../../src/types.js";
import type { Screen } from "./App";
import type { TraceOrigin } from "./app-state.js";
import { getTraceOpCount, isTrace } from "./trace-utils.js";

interface ShrinkProps {
  traceFile: TraceFile | null;
  onNavigate: (screen: Screen) => void;
  onTraceFileChange: (
    traceFile: TraceFile | null,
    fileName: string | null,
    origin: TraceOrigin | null,
  ) => void;
}

interface ShrinkResponse {
  trace: Trace;
  executions: number;
  output: {
    events: Event[];
    result: Result;
    crashedMidWorkload: boolean;
  };
  story: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseResponse(value: unknown): ShrinkResponse {
  if (
    !isRecord(value) ||
    !isTrace(value.trace) ||
    typeof value.executions !== "number" ||
    !Number.isSafeInteger(value.executions) ||
    !isRecord(value.output) ||
    !Array.isArray(value.output.events) ||
    !isRecord(value.output.result) ||
    typeof value.output.result.passed !== "boolean" ||
    typeof value.output.crashedMidWorkload !== "boolean" ||
    typeof value.story !== "string"
  ) {
    throw new Error("The server returned an invalid shrink response.");
  }
  return value as unknown as ShrinkResponse;
}

function errorText(value: unknown): string | null {
  return isRecord(value) && typeof value.error === "string"
    ? value.error
    : null;
}

export default function Shrink({
  traceFile,
  onNavigate,
  onTraceFileChange,
}: ShrinkProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const hasFailure = traceFile !== null && !traceFile.result.passed;

  async function shrinkTrace() {
    if (traceFile === null || traceFile.result.passed) return;
    const trace = traceFile.minimal ?? traceFile.original;
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const response = await fetch("/api/shrink", {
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
          errorText(payload) ??
            "This trace cannot be shrunk with these bug flags.",
        );
      }
      if (response.status === 429) {
        throw new Error(
          "Another search or shrink is already running. Wait for it to finish, then try again.",
        );
      }
      if (!response.ok) {
        throw new Error(
          errorText(payload) ??
            `Shrink failed with server status ${response.status}.`,
        );
      }
      const result = parseResponse(payload);
      if (result.output.result.passed) {
        throw new Error("The shrink response unexpectedly passed.");
      }
      const updated: TraceFile = {
        ...traceFile,
        original: traceFile.original,
        minimal: result.trace,
        events: result.output.events,
        result: result.output.result,
        stats: {
          ...traceFile.stats,
          originalOps: getTraceOpCount(traceFile.original),
          minimalOps: getTraceOpCount(result.trace),
          shrinkExecutions: result.executions,
        },
      };
      setMessage(
        `${getTraceOpCount(trace)} operations reduced to ${getTraceOpCount(result.trace)} in ${result.executions} shrink executions.`,
      );
      onTraceFileChange(
        updated,
        `Shrunk trace · seed ${traceFile.seed ?? "manual"}`,
        "shrink",
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Shrink failed.");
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
            <strong>Shrink</strong>
          </div>
          <h1>Minimize a failure</h1>
          <p>
            Reduce the currently open failing trace while preserving its
            failure.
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
            Shrink removes unneeded operations, cycles, and crash decisions from
            a failing trace while keeping the same failure signature. Pick a
            sample or upload a file on Run to begin.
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
                {getTraceOpCount(traceFile.minimal ?? traceFile.original)}{" "}
                operations ·{" "}
                {traceFile.result.passed
                  ? "passing"
                  : `failure ${traceFile.result.signature}`}
              </span>
            </div>
          </div>
          <p className="operation-explain">
            The server repeatedly deletes chunks of operations (and whole cycles
            in v2 traces), remaps crash boundaries, simplifies keys/values, and
            keeps a smaller trace only when it still fails with the same
            signature (up to 5,000 executions). For a dramatic demo, try{" "}
            <code>08-unshrunk-ack-before-fsync-v1.json</code> from Run.
          </p>
          {!hasFailure && (
            <output className="notice notice-result">
              Shrink is available only for a failing trace. Pick a failing
              sample on Run to try it.
            </output>
          )}
          {error !== null && (
            <div className="notice notice-error" role="alert">
              <strong>Shrink could not run</strong>
              <span>{error}</span>
            </div>
          )}
          {message !== null && (
            <output className="notice notice-result">{message}</output>
          )}
          <div className="operation-actions">
            <p>The trace’s original workload will be preserved.</p>
            <div className="next-step-actions">
              <button
                className="button button-quiet"
                onClick={() => onNavigate("run")}
                type="button"
              >
                Pick another sample
              </button>
              <button
                className="button button-primary"
                disabled={!hasFailure || busy}
                onClick={() => void shrinkTrace()}
                type="button"
              >
                {busy ? "Shrinking…" : "Shrink trace"}
              </button>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
