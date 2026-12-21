import { useEffect, useState } from "react";
import demoTraceFile from "../../demo/trace.json";
import type { TraceFile } from "../../src/types.js";
import Compare from "./Compare";
import Replay from "./Replay";
import Run from "./Run";
import Shrink from "./Shrink";
import Stats from "./Stats";
import type { RunSettings, TraceOrigin } from "./app-state.js";
import { normalizeTraceFile } from "./trace-file.js";

export type Screen = "run" | "replay" | "shrink" | "stats" | "compare";

const SCREENS: readonly Screen[] = [
  "run",
  "replay",
  "shrink",
  "stats",
  "compare",
];

function screenFromHash(): Screen {
  const name = window.location.hash.replace(/^#\/?/, "");
  return SCREENS.find((screen) => screen === name) ?? "run";
}

// The bundled demo is a known-good TraceFile (checked by the tests), so Replay
// starts populated instead of empty.
const DEMO_TRACE = normalizeTraceFile(demoTraceFile as unknown as TraceFile);
const DEMO_NAME = "Demo trace · seed 2";

const INITIAL_SETTINGS: RunSettings = {
  bugs: {
    ackBeforeFsync: true,
    noCrcCheck: false,
    truncateBeforeSnapshotDurable: false,
    noDirFsyncAfterRename: false,
    snapshotInPlace: false,
    noWalTailRepair: false,
  },
  firstSeed: "0",
  seedCount: "10000",
  maxOps: "200",
};

export default function App() {
  const [screen, setScreenState] = useState<Screen>(screenFromHash);
  const [traceFile, setTraceFile] = useState<TraceFile | null>(DEMO_TRACE);
  const [traceFileName, setTraceFileName] = useState<string | null>(DEMO_NAME);
  const [traceOrigin, setTraceOrigin] = useState<TraceOrigin | null>("local");
  const [settings, setSettings] = useState(INITIAL_SETTINGS);
  const [lastRunResult, setLastRunResult] = useState<string | null>(null);

  function setScreen(next: Screen) {
    setScreenState(next);
    if (screenFromHash() !== next) {
      window.location.hash = next;
    }
  }

  useEffect(() => {
    const onHashChange = () => setScreenState(screenFromHash());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  function updateTraceFile(
    file: TraceFile | null,
    name: string | null,
    origin: TraceOrigin | null,
    nextScreen: Screen = "replay",
  ) {
    setTraceFile(file);
    setTraceFileName(name);
    setTraceOrigin(origin);
    if (file !== null) setScreen(nextScreen);
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a aria-label="CrashLab home" className="brand" href="#run">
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
          activeTraceName={traceFileName}
          lastResult={lastRunResult}
          onFailure={(file, name) => updateTraceFile(file, name, "search")}
          onLastResultChange={setLastRunResult}
          onLoadLocal={(file, name, target = "replay") =>
            updateTraceFile(file, name, "local", target)
          }
          onNavigate={setScreen}
          onSettingsChange={setSettings}
          settings={settings}
        />
      ) : screen === "replay" ? (
        <Replay
          active={screen === "replay"}
          onNavigate={setScreen}
          onTraceFileChange={(file, name) =>
            updateTraceFile(file, name, file === null ? null : "local")
          }
          origin={traceOrigin}
          traceFile={traceFile}
          traceFileName={traceFileName}
        />
      ) : screen === "shrink" ? (
        <Shrink
          onNavigate={setScreen}
          onTraceFileChange={(file, name) =>
            updateTraceFile(
              file,
              name,
              file === null ? null : "shrink",
              "shrink",
            )
          }
          traceFile={traceFile}
        />
      ) : screen === "stats" ? (
        <Stats />
      ) : (
        <Compare onNavigate={setScreen} traceFile={traceFile} />
      )}

      <footer className="app-footer">
        <span>
          CrashLab <span className="footer-divider">/</span> deterministic
          crash-consistency testing
        </span>
        <span>
          Loading samples and replaying stays in your browser. Search, Shrink,
          and Compare run on the server.
        </span>
      </footer>
    </main>
  );
}
