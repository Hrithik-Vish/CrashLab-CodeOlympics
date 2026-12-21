import { useEffect, useMemo, useRef, useState } from "react";
import demoTraceFile from "../../demo/trace.json";
import { failureStory } from "../../src/story.js";
import type { Trace, TraceFile } from "../../src/types.js";
import type { Screen } from "./App";
import { Lanes } from "./Lanes.js";
import type { TraceOrigin } from "./app-state.js";
import { deriveCrashedMidWorkload } from "./crashed.js";
import { ackNote, describeEvent } from "./describe.js";
import { simulate } from "./simulate.js";
import { parseTraceFile } from "./trace-file.js";
import { getTraceOpCount, getTraceOps } from "./trace-utils.js";

interface ReplayProps {
  traceFile: TraceFile | null;
  traceFileName: string | null;
  origin: TraceOrigin | null;
  active: boolean;
  onNavigate: (screen: Screen) => void;
  onTraceFileChange: (
    traceFile: TraceFile | null,
    fileName: string | null,
  ) => void;
}

const MAX_OP_CHIPS = 24;

function getStoryTrace(file: TraceFile): Trace {
  return file.minimal ?? file.original;
}

function ReplayWorkspace({
  file,
  trace,
  active,
}: {
  file: TraceFile;
  trace: Trace;
  active: boolean;
}) {
  const events = file.events;
  const total = events.length;
  const ops = useMemo(() => getTraceOps(trace), [trace]);
  const [step, setStep] = useState(total);
  const [playing, setPlaying] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

  // Reset to final state when a different trace is opened.
  useEffect(() => {
    setPlaying(false);
    setStep(events.length);
  }, [events]);

  const sim = useMemo(() => simulate(events, step), [events, step]);
  const last = step - 1;
  const activeOp = last >= 0 ? (events[last]?.opIndex ?? null) : null;

  useEffect(() => {
    if (!playing) {
      return;
    }
    const timer = setInterval(() => {
      setStep((s) => Math.min(s + 1, total));
    }, 850);
    return () => clearInterval(timer);
  }, [playing, total]);

  useEffect(() => {
    if (playing && step >= total) {
      setPlaying(false);
    }
  }, [playing, step, total]);

  // Keep the active row visible inside the scrollable log only.
  useEffect(() => {
    if (step < 0) return;
    const box = logRef.current;
    const row = box?.querySelector<HTMLElement>("li.now");
    if (box === null || row === null || row === undefined) {
      return;
    }
    if (row.offsetTop < box.scrollTop) {
      box.scrollTop = row.offsetTop;
    } else if (
      row.offsetTop + row.offsetHeight >
      box.scrollTop + box.clientHeight
    ) {
      box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
    }
  }, [step]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target !== null && /INPUT|SELECT|TEXTAREA/.test(target.tagName)) {
        return;
      }
      if (e.key === "ArrowRight") {
        setPlaying(false);
        setStep((s) => Math.min(s + 1, total));
      } else if (e.key === "ArrowLeft") {
        setPlaying(false);
        setStep((s) => Math.max(s - 1, 0));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, total]);

  function togglePlay() {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (step >= total) {
      setStep(0);
    }
    setPlaying(true);
  }

  const recovered = sim.recovered;
  const done = recovered !== null;
  const recoveredError =
    recovered !== null &&
    "error" in recovered &&
    typeof recovered.error === "string"
      ? recovered.error
      : null;
  const recoveredState: Record<string, string> =
    recovered !== null && recoveredError === null
      ? (recovered as Record<string, string>)
      : {};
  const keys = [
    ...new Set([...Object.keys(sim.acked), ...Object.keys(recoveredState)]),
  ].sort();

  const shownOps = ops.slice(0, MAX_OP_CHIPS);
  const hiddenOps = ops.length - shownOps.length;
  const activeEvent = last >= 0 ? events[last] : undefined;

  return (
    <section className="replay-visual-grid" aria-label="Trace replay">
      <div className="timeline-panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Event log · click any row</p>
            <h2>Execution steps</h2>
          </div>
          <span className="event-count">{total} events</span>
        </div>
        <div className="visual-log" ref={logRef}>
          <ol aria-label="Trace events">
            {events.map((e, i) => {
              const note = ackNote(events, i);
              const cls = [
                i < step ? "done" : "",
                i === last ? "now" : "",
                e.type === "crash" ? "crash" : "",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <li className={cls} key={e.i}>
                  <button
                    onClick={() => {
                      setPlaying(false);
                      setStep(i + 1);
                    }}
                    type="button"
                  >
                    <span className="log-idx">{i}</span>
                    <span className={`ev-tag tag-${e.type}`}>{e.type}</span>
                    <span className="log-desc">
                      {describeEvent(e)}
                      {note !== "" && <span className="log-note">{note}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      <div className="lanes-column">
        <div className="op-chips" aria-label="Workload operations">
          {shownOps.map((op, i) => (
            <span
              className={`op-chip${i === activeOp ? " active" : ""}`}
              key={`${op.type}-${i.toString(36)}-${op.type === "put" ? op.key : "cp"}`}
            >
              {op.type === "put" ? `put ${op.key}=${op.value}` : "checkpoint"}
            </span>
          ))}
          {hiddenOps > 0 && (
            <span className="op-chip op-chip-more">+{hiddenOps} more ops</span>
          )}
        </div>

        <div className="transport-bar">
          <button
            className="button button-quiet"
            disabled={step === 0}
            onClick={() => {
              setPlaying(false);
              setStep((s) => Math.max(s - 1, 0));
            }}
            type="button"
          >
            ← Back
          </button>
          <button
            className="button button-quiet"
            disabled={step === total}
            onClick={() => {
              setPlaying(false);
              setStep((s) => Math.min(s + 1, total));
            }}
            type="button"
          >
            Step →
          </button>
          <button
            className="button button-primary"
            onClick={togglePlay}
            type="button"
          >
            {playing ? "Pause" : "▶ Play"}
          </button>
          <button
            className="button button-quiet"
            onClick={() => {
              setPlaying(false);
              setStep(0);
            }}
            type="button"
          >
            Reset
          </button>
          <input
            aria-label="Event position"
            max={total}
            min={0}
            onChange={(e) => {
              setPlaying(false);
              setStep(Number(e.target.value));
            }}
            type="range"
            value={step}
          />
          <span className="transport-step">
            {step} / {total}
          </span>
        </div>

        <div className="lanes-legend">
          <span className="leg-d">durable (survives crash)</span>
          <span className="leg-p">pending (may be lost)</span>
          <span className="leg-h">WAL 8-byte header</span>
          <span className="leg-l">dropped or zero-filled</span>
        </div>

        <Lanes ops={ops} sim={sim} />

        <section className="verdict-card" aria-label="Durability verdict">
          <div className="verdict-head">
            <div>
              <p className="eyebrow">
                {sim.recoveryCount > 0
                  ? `Recovery #${sim.recoveryCount} · ${sim.crashCount} crash${sim.crashCount === 1 ? "" : "es"}`
                  : "Waiting for crash & recovery"}
              </p>
              <h3>Told to the caller vs what survived</h3>
            </div>
            <span
              className={`result-pill ${
                !done
                  ? "result-wait"
                  : file.result.passed
                    ? "result-pass"
                    : "result-fail"
              }`}
            >
              <span />
              {!done
                ? "IN PROGRESS"
                : file.result.passed
                  ? "PASS"
                  : file.result.signature}
            </span>
          </div>
          {keys.length === 0 && !done && (
            <p className="verdict-empty">
              Nothing has been acknowledged yet. Use Step or Play (or press ← /
              → keys) to advance through the crash.
            </p>
          )}
          {recoveredError !== null && (
            <p className="verdict-error">Recovery failed: {recoveredError}</p>
          )}
          {keys.length > 0 && (
            <div className="verdict-table-wrap">
              <table className="verdict-table">
                <thead>
                  <tr>
                    <th scope="col">Key</th>
                    <th scope="col">Last ack</th>
                    <th scope="col">After recovery</th>
                    <th scope="col">Check</th>
                  </tr>
                </thead>
                <tbody>
                  {keys.map((key) => {
                    const acked = sim.acked[key];
                    const got = recoveredState[key];
                    let check = "waiting for crash";
                    let cls = "v-wait";
                    if (done && recoveredError === null) {
                      if (acked === got) {
                        check = acked === undefined ? "not acked" : "survived";
                        cls = "v-ok";
                      } else if (got === undefined) {
                        check = "lost";
                        cls = "v-bad";
                      } else if (acked === undefined) {
                        check = "appeared from nowhere";
                        cls = "v-bad";
                      } else {
                        check = "stale value";
                        cls = "v-bad";
                      }
                    }
                    return (
                      <tr key={key}>
                        <td>
                          <code>{key}</code>
                        </td>
                        <td>{acked ?? "none"}</td>
                        <td>{done ? (got ?? "missing") : "not yet"}</td>
                        <td className={cls}>{check}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="verdict-msg">
            {done
              ? file.result.passed
                ? "All invariants held: every acknowledged write survived."
                : file.result.message
              : "Step to the end to inspect recovery and the checker verdict."}
          </p>
          {activeEvent?.type === "write" && (
            <details className="active-hex-details">
              <summary>
                Raw hex for event #{activeEvent.i} ({activeEvent.file},{" "}
                {activeEvent.bytesHex.length / 2} bytes)
              </summary>
              <pre>{activeEvent.bytesHex}</pre>
            </details>
          )}
        </section>
      </div>
    </section>
  );
}

export default function Replay({
  traceFile,
  traceFileName,
  origin,
  active,
  onNavigate,
  onTraceFileChange,
}: ReplayProps) {
  const [loadError, setLoadError] = useState<string | null>(null);
  const story = useMemo(() => {
    if (traceFile === null || traceFile.result.passed) return null;
    const trace = getStoryTrace(traceFile);
    try {
      return failureStory(
        trace,
        traceFile.events,
        traceFile.result,
        deriveCrashedMidWorkload(trace, traceFile.events, traceFile.bugs),
      );
    } catch (error) {
      return `Could not build failure story: ${error instanceof Error ? error.message : String(error)}`;
    }
  }, [traceFile]);

  async function loadFile(file: File | undefined) {
    if (file === undefined) return;
    onTraceFileChange(null, null);
    setLoadError(null);
    try {
      const parsed: unknown = JSON.parse(await file.text());
      loadTraceFile(parsed, file.name);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : "Could not read this file.",
      );
    }
  }

  function loadTraceFile(parsed: unknown, name: string) {
    const normalized = parseTraceFile(parsed);
    if (normalized === null) {
      setLoadError("This file is not a valid CrashLab TraceFile.");
      return;
    }
    setLoadError(null);
    onTraceFileChange(normalized, name);
  }

  function loadDemo() {
    onTraceFileChange(null, null);
    loadTraceFile(demoTraceFile, "Demo trace · seed 2");
  }

  const replayTrace = traceFile === null ? null : getStoryTrace(traceFile);

  return (
    <>
      <section className="page-intro">
        <div>
          <div className="breadcrumb">
            <span>Workspace</span>
            <span>/</span>
            <strong>Replay</strong>
          </div>
          <h1>Replay a crash</h1>
          <p>
            Step through disk events and watch bytes move between pending,
            durable, and dropped/torn states across all four files.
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
          <p className="eyebrow">Trace replay</p>
          <h2>Bring a trace to life.</h2>
          <p className="welcome-copy">
            Open a CrashLab <code>trace.json</code> to inspect its disk lanes,
            recovery result, and crash outcomes. Loading and replaying stays in
            this browser.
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
          <button
            className="button button-quiet demo-button"
            onClick={() => onNavigate("run")}
            type="button"
          >
            Browse sample traces
          </button>
          <button
            className="button button-quiet demo-button"
            onClick={loadDemo}
            type="button"
          >
            Try the default demo
          </button>
          <div className="privacy-note">
            <span>●</span> File loading and replay stay local
          </div>
        </section>
      ) : (
        <>
          <section className="trace-summary">
            <div className="trace-file-label">
              <span className="file-icon">JSON</span>
              <div>
                <strong>{traceFileName}</strong>
                <span>
                  Seed {traceFile.seed ?? "hand-written"} · v
                  {replayTrace?.traceVersion ?? 1} ·{" "}
                  {replayTrace === null ? 0 : getTraceOpCount(replayTrace)}{" "}
                  operations
                </span>
              </div>
            </div>
            <div className="summary-stats">
              <div>
                <span>Events</span>
                <strong>{traceFile.events.length}</strong>
              </div>
              <div>
                <span>Shrink runs</span>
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
                onClick={() => onTraceFileChange(null, null)}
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
                  Failure story: {traceFile.result.signature}
                </p>
                <p>{story}</p>
              </div>
            </section>
          )}

          {traceFile.minimal !== null &&
            traceFile.stats.minimalOps !== null && (
              <output className="shrink-summary">
                <span className="shrink-summary-icon" aria-hidden="true">
                  ↘
                </span>
                <span>
                  {traceFile.stats.originalOps} operations reduced to{" "}
                  {traceFile.stats.minimalOps}
                </span>
              </output>
            )}

          <div className="next-step-bar">
            <span>
              {traceFile.result.passed
                ? "This trace passed all durability checks. Pick a failing sample on Run or compare runs."
                : "Use Play or ← / → keys to watch the crash happen on disk. Next, minimize or compare:"}
            </span>
            <div className="next-step-actions">
              <button
                className="button button-quiet"
                onClick={() => onNavigate("run")}
                type="button"
              >
                Pick another sample
              </button>
              {!traceFile.result.passed && (
                <button
                  className="button button-quiet"
                  onClick={() => onNavigate("shrink")}
                  type="button"
                >
                  Shrink failure
                </button>
              )}
              <button
                className="button button-primary"
                onClick={() => onNavigate("compare")}
                type="button"
              >
                Compare against fixed →
              </button>
            </div>
          </div>

          <div className="replay-heading">
            <div>
              <p className="eyebrow">Interactive disk simulation</p>
              <h2>Live file lanes</h2>
            </div>
            <span className={`trace-origin-badge origin-${origin ?? "none"}`}>
              {origin === "local" && <span />}
              {origin === "search" && <span className="origin-marker" />}
              {origin === "shrink" && <span className="origin-marker" />}
              {origin === "local"
                ? "Loaded locally"
                : origin === "search"
                  ? "Search result"
                  : "Shrunk result"}
            </span>
          </div>
          {replayTrace !== null && (
            <ReplayWorkspace
              active={active}
              file={traceFile}
              trace={replayTrace}
            />
          )}
        </>
      )}
    </>
  );
}
