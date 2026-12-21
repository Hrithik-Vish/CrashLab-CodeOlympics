import { useState } from "react";
import type { TraceFile } from "../../src/types.js";
import Replay from "./Replay";
import Run from "./Run";

type Screen = "run" | "replay";

export default function App() {
  const [screen, setScreen] = useState<Screen>("run");
  const [traceFile, setTraceFile] = useState<TraceFile | null>(null);
  const [traceFileName, setTraceFileName] = useState<string | null>(null);

  function updateTraceFile(file: TraceFile | null, name: string | null) {
    setTraceFile(file);
    setTraceFileName(name);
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
        </nav>
      </header>

      {screen === "run" ? (
        <Run onFailure={(file, name) => updateTraceFile(file, name)} />
      ) : (
        <Replay
          onTraceFileChange={updateTraceFile}
          traceFile={traceFile}
          traceFileName={traceFileName}
        />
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
