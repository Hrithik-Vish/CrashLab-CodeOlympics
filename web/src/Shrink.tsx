import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { failureStory } from "../../src/story.js";
import type {
  BugFlags,
  Event,
  Op,
  Result,
  Trace,
  TraceFile,
} from "../../src/types.js";
import type { Screen } from "./App";
import type { TraceOrigin } from "./app-state.js";
import { deriveCrashedMidWorkload } from "./crashed.js";
import { getTraceOpCount, getTraceOps, isTrace } from "./trace-utils.js";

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

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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

function activeBugLabel(bugs: BugFlags): string {
  const names = Object.entries(bugs)
    .filter(([, on]) => on)
    .map(([name]) => name);
  return names.length === 0 ? "all bugs off" : names.join(", ");
}

function distinctKeys(ops: readonly Op[]): number {
  return new Set(ops.flatMap((op) => (op.type === "put" ? [op.key] : []))).size;
}

function decisionCount(trace: Trace): number {
  return trace.traceVersion === 1
    ? trace.crashDecisions.length
    : trace.cycles.reduce((sum, c) => sum + c.crashDecisions.length, 0);
}

function recoveryCrashCount(trace: Trace): number {
  return trace.traceVersion === 1
    ? 0
    : trace.cycles.reduce((sum, c) => sum + c.recoveryCrashes.length, 0);
}

function crashPointSummary(trace: Trace): string {
  return trace.traceVersion === 1
    ? `before disk op ${trace.crashBeforeDiskOp}`
    : `${trace.cycles.length} cycles (${trace.cycles.map((c) => c.crashBeforeDiskOp).join(", ")})`;
}

function waves(from: number, to: number): number[] {
  const counts = [from];
  while ((counts[counts.length - 1] ?? to) > to) {
    const last = counts[counts.length - 1] ?? to;
    counts.push(Math.max(to, Math.ceil(last / 2)));
  }
  return counts;
}

function opText(op: Op): string {
  return op.type === "put" ? `put ${op.key} = ${op.value}` : "checkpoint";
}

function ShrinkVisualizer({
  traceFile,
  onNavigate,
}: {
  traceFile: TraceFile;
  onNavigate: (screen: Screen) => void;
}) {
  const original = traceFile.original;
  const minimal = traceFile.minimal;
  const originalOps = useMemo(() => getTraceOps(original), [original]);
  const minimalOps = useMemo(
    () => (minimal === null ? [] : getTraceOps(minimal)),
    [minimal],
  );
  const originalCount = originalOps.length;
  const minimalCount = minimal === null ? originalCount : minimalOps.length;

  const [remaining, setRemaining] = useState(minimalCount);
  const [collapsed, setCollapsed] = useState(true);
  const [playing, setPlaying] = useState(false);
  const alive = useRef(true);

  const order = useMemo(
    () =>
      Array.from({ length: originalCount }, (_, i) => i)
        .map((i) => [((i * 2654435761) >>> 0) % 9973, i] as const)
        .sort((a, b) => a[0] - b[0] || a[1] - b[1])
        .map(([, i]) => i),
    [originalCount],
  );

  const out = useMemo(
    () => new Set(order.slice(0, originalCount - remaining)),
    [order, originalCount, remaining],
  );

  const tickIds = useMemo(
    () => Array.from({ length: originalCount }, (_, i) => i),
    [originalCount],
  );

  const play = useCallback(async () => {
    setPlaying(true);
    setCollapsed(false);
    setRemaining(originalCount);
    if (reducedMotion()) {
      setRemaining(minimalCount);
      setCollapsed(true);
      setPlaying(false);
      return;
    }
    for (const count of waves(originalCount, minimalCount)) {
      if (!alive.current) {
        return;
      }
      setRemaining(count);
      await new Promise((r) => setTimeout(r, 340));
    }
    if (alive.current) {
      setCollapsed(true);
      setPlaying(false);
    }
  }, [originalCount, minimalCount]);

  useEffect(() => {
    alive.current = true;
    if (minimal !== null) {
      void play();
    }
    return () => {
      alive.current = false;
    };
  }, [minimal, play]);

  const storyText = useMemo(() => {
    if (traceFile.result.passed || minimal === null) {
      return null;
    }
    try {
      return failureStory(
        minimal,
        traceFile.events,
        traceFile.result,
        deriveCrashedMidWorkload(minimal, traceFile.events, traceFile.bugs),
      );
    } catch {
      return null;
    }
  }, [minimal, traceFile]);

  if (minimal === null) {
    return null;
  }

  const storySteps = storyText === null ? [] : storyText.split(" → ");
  const signature = traceFile.result.passed
    ? "none"
    : traceFile.result.signature;
  const shownOps = minimalOps.slice(0, 12);
  const ratio =
    minimalCount > 0 ? (originalCount / minimalCount).toFixed(1) : null;

  return (
    <section className="shrink-visual-wrap" aria-label="Shrink visualization">
      <div className="shrink-hero">
        <div className="shrink-counter">
          <span className="shrink-counter-num">{remaining}</span>
          <span className="shrink-counter-unit">
            ops {collapsed ? "remaining" : "testing…"}
          </span>
          {ratio !== null && (
            <span className="shrink-ratio-pill">{ratio}× smaller</span>
          )}
        </div>
        <div className="shrink-hero-meta">
          <span>
            Seed {traceFile.seed ?? "hand-written"} ·{" "}
            {activeBugLabel(traceFile.bugs)} · v{minimal.traceVersion}
          </span>
          <button
            className="button button-quiet"
            disabled={playing}
            onClick={() => void play()}
            type="button"
          >
            {playing ? "Animating…" : "↻ Replay shrink"}
          </button>
        </div>
      </div>

      <figure
        aria-label={`${originalCount} ops shrinking down to ${minimalCount}`}
        className="shrink-ticks"
      >
        {tickIds.map((id) => {
          const isOut = out.has(id);
          const cls = [
            "shrink-tick",
            isOut ? "out" : "",
            isOut && collapsed ? "gone" : "",
            !isOut && collapsed ? "kept" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return <span className={cls} key={`t-${id.toString(36)}`} />;
        })}
      </figure>

      <div className="shrink-grid">
        <div className="shrink-col">
          <section className="shrink-card">
            <p className="eyebrow">Reduction summary</p>
            <h2>What changed</h2>
            <table className="kv-table">
              <tbody>
                <tr>
                  <th scope="row">Operations</th>
                  <td>
                    {originalCount} → <strong>{minimalCount}</strong>
                  </td>
                </tr>
                <tr>
                  <th scope="row">Trace version</th>
                  <td>v{minimal.traceVersion}</td>
                </tr>
                {original.traceVersion === 2 && minimal.traceVersion === 2 && (
                  <>
                    <tr>
                      <th scope="row">Cycles</th>
                      <td>
                        {original.cycles.length} → {minimal.cycles.length}
                      </td>
                    </tr>
                    <tr>
                      <th scope="row">Recovery crashes</th>
                      <td>
                        {recoveryCrashCount(original)} →{" "}
                        {recoveryCrashCount(minimal)}
                      </td>
                    </tr>
                  </>
                )}
                <tr>
                  <th scope="row">Crash point</th>
                  <td>
                    {crashPointSummary(original)} → {crashPointSummary(minimal)}
                  </td>
                </tr>
                <tr>
                  <th scope="row">Crash decisions</th>
                  <td>
                    {decisionCount(original)} → {decisionCount(minimal)}
                  </td>
                </tr>
                <tr>
                  <th scope="row">Keys used</th>
                  <td>
                    {distinctKeys(originalOps)} → {distinctKeys(minimalOps)}
                  </td>
                </tr>
                <tr>
                  <th scope="row">Failure</th>
                  <td className="v-bad">{signature} (preserved)</td>
                </tr>
                <tr>
                  <th scope="row">Shrink executions</th>
                  <td>{traceFile.stats.shrinkExecutions}</td>
                </tr>
              </tbody>
            </table>
          </section>

          <section className="shrink-card">
            <p className="eyebrow">Minimal workload</p>
            <h2>
              The {minimalCount} {minimalCount === 1 ? "op" : "ops"} left
            </h2>
            {minimal.traceVersion === 1 ? (
              <table className="kv-table">
                <tbody>
                  {shownOps.map((op, i) => (
                    <tr key={`op-${i.toString(36)}-${op.type}`}>
                      <th scope="row">Op {i + 1}</th>
                      <td>
                        <code>{opText(op)}</code>
                      </td>
                    </tr>
                  ))}
                  {minimalOps.length > shownOps.length && (
                    <tr>
                      <th scope="row">More</th>
                      <td>{minimalOps.length - shownOps.length} more ops</td>
                    </tr>
                  )}
                </tbody>
              </table>
            ) : (
              <div className="shrink-cycles">
                {minimal.cycles.map((cycle, ci) => (
                  <div
                    className="shrink-cycle-box"
                    key={`c-${ci.toString(36)}-${cycle.crashBeforeDiskOp}`}
                  >
                    <div className="shrink-cycle-head">
                      <strong>Cycle {ci + 1}</strong>
                      <span>
                        crash @ op {cycle.crashBeforeDiskOp}
                        {cycle.recoveryCrashes.length > 0
                          ? ` · ${cycle.recoveryCrashes.length} recovery crash${cycle.recoveryCrashes.length === 1 ? "" : "es"}`
                          : ""}
                      </span>
                    </div>
                    {cycle.ops.length === 0 ? (
                      <p className="verdict-empty">No workload ops</p>
                    ) : (
                      <ul className="shrink-cycle-ops">
                        {cycle.ops.map((op, oi) => (
                          <li key={`co-${ci}-${oi.toString(36)}-${op.type}`}>
                            <code>{opText(op)}</code>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <section className="shrink-card">
          <p className="eyebrow">Human-readable replay</p>
          <h2>The failure in plain words</h2>
          {storySteps.length === 0 ? (
            <p className="verdict-empty">
              Could not build a plain-words story for this trace.
            </p>
          ) : (
            <ul className="story-list">
              {storySteps.map((text, i) => (
                <li
                  className={text.startsWith("failure ") ? "bad" : ""}
                  key={`s-${i.toString(36)}-${text.slice(0, 12)}`}
                >
                  {text}
                </li>
              ))}
            </ul>
          )}
          <div className="shrink-card-actions">
            <button
              className="button button-quiet"
              onClick={() => onNavigate("replay")}
              type="button"
            >
              Inspect in Replay
            </button>
            <button
              className="button button-primary"
              onClick={() => onNavigate("compare")}
              type="button"
            >
              Compare against fixed →
            </button>
          </div>
        </section>
      </div>
    </section>
  );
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
            Strip away irrelevant operations and crash decisions while keeping
            the exact same failure signature.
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
        <>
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
              The server deletes chunks of operations (and whole cycles in v2
              traces), remaps crash boundaries, simplifies keys/values, and
              keeps a change only when the same signature still fails (up to
              5,000 executions). For a dramatic live animation, open{" "}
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
              <p>The trace’s original workload is always preserved.</p>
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
                  {busy
                    ? "Shrinking…"
                    : traceFile.minimal === null
                      ? "Shrink trace"
                      : "Re-run shrink"}
                </button>
              </div>
            </div>
          </section>

          {traceFile.minimal !== null && (
            <ShrinkVisualizer onNavigate={onNavigate} traceFile={traceFile} />
          )}
        </>
      )}
    </>
  );
}
