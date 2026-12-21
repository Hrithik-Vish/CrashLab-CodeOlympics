import { useState } from "react";
import type { TraceFile } from "../../src/types.js";
import Compare from "./Compare";
import Replay from "./Replay";
import Run from "./Run";
import Shrink from "./Shrink";
import Stats from "./Stats";
import type { RunSettings, TraceOrigin } from "./app-state.js";

type Screen = "run" | "replay" | "shrink" | "stats" | "compare";

const INITIAL_SETTINGS: RunSettings = {
  bugs: {
    ackBeforeFsync: true,
    noCrcCheck: false,
    truncateBeforeSnapshotDurable: false,
    noDirFsyncAfterRename: false,
    snapshotInPlace: false,
  },
  firstSeed: "0",
  seedCount: "10000",
  maxOps: "200",
};

export default function App() {
  const [screen, setScreen] = useState<Screen>("run");
  const [traceFile, setTraceFile] = useState<TraceFile | null>(null);
  const [traceFileName, setTraceFileName] = useState<string | null>(null);
  const [traceOrigin, setTraceOrigin] = useState<TraceOrigin | null>(null);
  const [settings, setSettings] = useState(INITIAL_SETTINGS);
  const [lastRunResult, setLastRunResult] = useState<string | null>(null);

  function updateTraceFile(
    file: TraceFile | null,
    name: string | null,
    origin: TraceOrigin | null,
  ) {
    setTraceFile(file);
    setTraceFileName(name);
    setTraceOrigin(origin);
    if (file !== null) setScreen("replay");
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a aria-label="CrashLab home" className="brand" href="/">
          <span className="brand-mark">C</span>
          <span>
            Crash<span className="brand-light">Lab</span>
          </span>
        </a>
        <nav aria-label="Main navigation" className="screen-nav">
          <button
            aria-current={screen === "run" ? "page" : undefined}
            className={`screen-nav-button${screen === "run" ? " active" : ""}`}
            onClick={() => setScreen("run")}
            type="button"
          >
            Run
          </button>
          <button
            aria-current={screen === "replay" ? "page" : undefined}
            className={`screen-nav-button${screen === "replay" ? " active" : ""}`}
            onClick={() => setScreen("replay")}
            type="button"
          >
            Replay
          </button>
          <button
            aria-current={screen === "shrink" ? "page" : undefined}
            className={`screen-nav-button${screen === "shrink" ? " active" : ""}`}
            onClick={() => setScreen("shrink")}
            type="button"
          >
            Shrink
          </button>
          <button
            aria-current={screen === "stats" ? "page" : undefined}
            className={`screen-nav-button${screen === "stats" ? " active" : ""}`}
            onClick={() => setScreen("stats")}
            type="button"
          >
            Stats
          </button>
          <button
            aria-current={screen === "compare" ? "page" : undefined}
            className={`screen-nav-button${screen === "compare" ? " active" : ""}`}
            onClick={() => setScreen("compare")}
            type="button"
          >
            Compare
          </button>
        </nav>
      </header>

      {screen === "run" ? (
        <Run
          lastResult={lastRunResult}
          onFailure={(file, name) => updateTraceFile(file, name, "search")}
          onLastResultChange={setLastRunResult}
          onSettingsChange={setSettings}
          settings={settings}
        />
      ) : screen === "replay" ? (
        <Replay
          onTraceFileChange={(file, name) =>
            updateTraceFile(file, name, file === null ? null : "local")
          }
          origin={traceOrigin}
          traceFile={traceFile}
          traceFileName={traceFileName}
        />
      ) : screen === "shrink" ? (
        <Shrink
          onTraceFileChange={(file, name) =>
            updateTraceFile(file, name, file === null ? null : "shrink")
          }
          traceFile={traceFile}
        />
      ) : screen === "stats" ? (
        <Stats />
      ) : (
        <Compare traceFile={traceFile} />
      )}

      <footer className="app-footer">
        <span>
          CRASHLAB <span className="footer-divider">/</span> DETERMINISTIC
          CRASH-CONSISTENCY TESTING
        </span>
        <span>
          REPLAY IS LOCAL · SHRINK &amp; COMPARE SEND TRACES TO SERVER
        </span>
      </footer>
    </main>
  );
}
