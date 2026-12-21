import { useCallback, useEffect, useState } from "react";

const BUG_MODES = [
  "fixed",
  "ackBeforeFsync",
  "noCrcCheck",
  "truncateBeforeSnapshotDurable",
  "noDirFsyncAfterRename",
  "snapshotInPlace",
  "noWalTailRepair",
] as const;
type BugMode = (typeof BUG_MODES)[number];

interface BugStat {
  bug: string;
  failingSeeds: number | null;
  failureRate: number | null;
  firstFailingSeed: number | null;
  seedsToFirstFailure: number | null;
  signature: string | null;
  originalOps: number | null;
  minimalOps: number | null;
  minimalTrace: unknown | null;
  shrinkRatio: number | null;
  shrinkExecutions: number | null;
  wallTimeMs: number;
}

interface VersionStats {
  seeds: number;
  bugs: BugStat[];
}

type ModeCounts = Record<BugMode, number>;

interface RecoveryCrashBoundary {
  boundary: number;
  planned: number;
  firedByMode: ModeCounts;
}

interface StatsReport {
  statsVersion: 2;
  full: boolean;
  maxOps: number;
  versions: {
    v1: VersionStats;
    v2: VersionStats;
  };
  v2Coverage: {
    tracesWithPlannedRecoveryCrash: number;
    tracesWithFiredRecoveryCrash: ModeCounts;
    tracesReachingWalRepair: ModeCounts;
    recoveryCrashesByBoundary: RecoveryCrashBoundary[];
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableNumber(value: unknown): value is number | null {
  return (
    value === null || (typeof value === "number" && Number.isFinite(value))
  );
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isModeCounts(value: unknown): value is ModeCounts {
  return (
    isRecord(value) &&
    BUG_MODES.every((mode) => isCount(value[mode])) &&
    Object.keys(value).length === BUG_MODES.length
  );
}

function isBugStat(value: unknown): value is BugStat {
  return (
    isRecord(value) &&
    typeof value.bug === "string" &&
    isNullableNumber(value.failingSeeds) &&
    isNullableNumber(value.failureRate) &&
    isNullableNumber(value.firstFailingSeed) &&
    isNullableNumber(value.seedsToFirstFailure) &&
    (value.signature === null || typeof value.signature === "string") &&
    isNullableNumber(value.originalOps) &&
    isNullableNumber(value.minimalOps) &&
    (value.minimalTrace === null || isRecord(value.minimalTrace)) &&
    isNullableNumber(value.shrinkRatio) &&
    isNullableNumber(value.shrinkExecutions) &&
    typeof value.wallTimeMs === "number" &&
    Number.isFinite(value.wallTimeMs)
  );
}

function isVersionStats(value: unknown): value is VersionStats {
  return (
    isRecord(value) &&
    isCount(value.seeds) &&
    Array.isArray(value.bugs) &&
    value.bugs.every(isBugStat)
  );
}

function parseStats(value: unknown): StatsReport {
  const validBoundaries =
    isRecord(value) &&
    isRecord(value.v2Coverage) &&
    Array.isArray(value.v2Coverage.recoveryCrashesByBoundary) &&
    value.v2Coverage.recoveryCrashesByBoundary.length === 6 &&
    value.v2Coverage.recoveryCrashesByBoundary.every(
      (row, index) =>
        isRecord(row) &&
        row.boundary === index &&
        isCount(row.planned) &&
        isModeCounts(row.firedByMode),
    );
  if (
    !isRecord(value) ||
    value.statsVersion !== 2 ||
    typeof value.full !== "boolean" ||
    !isCount(value.maxOps) ||
    !isRecord(value.versions) ||
    !isVersionStats(value.versions.v1) ||
    !isVersionStats(value.versions.v2) ||
    !isRecord(value.v2Coverage) ||
    !isCount(value.v2Coverage.tracesWithPlannedRecoveryCrash) ||
    !isModeCounts(value.v2Coverage.tracesWithFiredRecoveryCrash) ||
    !isModeCounts(value.v2Coverage.tracesReachingWalRepair) ||
    !validBoundaries
  ) {
    throw new Error("The stats endpoint returned an invalid report.");
  }
  return value as unknown as StatsReport;
}

function errorMessage(payload: unknown): string | null {
  return isRecord(payload) && typeof payload.error === "string"
    ? payload.error
    : null;
}

function formatNumber(value: number | null): string {
  return value === null ? "—" : value.toLocaleString();
}

function formatRate(value: number | null): string {
  return value === null ? "Not measured" : `${(value * 100).toFixed(2)}%`;
}

function VersionTable({
  label,
  cohort,
}: {
  label: string;
  cohort: VersionStats;
}) {
  return (
    <section className="stats-version">
      <h2>{label} failure rates</h2>
      <div className="stats-table-wrap" aria-label={`${label} bug statistics`}>
        <table className="stats-table">
          <thead>
            <tr>
              <th scope="col">Bug flag</th>
              <th scope="col">Failure rate</th>
              <th scope="col">First failing seed</th>
              <th scope="col">Signature</th>
              <th scope="col">Operations</th>
              <th scope="col">Minimized trace</th>
            </tr>
          </thead>
          <tbody>
            {cohort.bugs.map((row) => (
              <tr key={row.bug}>
                <th scope="row">
                  <code>{row.bug}</code>
                </th>
                <td>
                  {row.failureRate === null ? (
                    "Not measured"
                  ) : (
                    <span className="rate-cell">
                      <span className="rate-track" aria-hidden="true">
                        <span
                          className={`rate-fill${row.failureRate === 0 ? " zero" : ""}`}
                          style={{
                            width: `${Math.min(100, Math.round(row.failureRate * 100))}%`,
                          }}
                        />
                      </span>
                      <span>{formatRate(row.failureRate)}</span>
                    </span>
                  )}
                </td>
                <td>{formatNumber(row.firstFailingSeed)}</td>
                <td>
                  {row.signature === null ? (
                    <span className="stats-muted">No failure found</span>
                  ) : (
                    <span className="stats-signature">{row.signature}</span>
                  )}
                </td>
                <td>
                  {row.originalOps === null
                    ? "—"
                    : `${row.originalOps} → ${formatNumber(row.minimalOps)}`}
                </td>
                <td>
                  {row.minimalTrace === null ? (
                    "—"
                  ) : (
                    <details>
                      <summary>View trace</summary>
                      <pre className="stats-trace">
                        {JSON.stringify(row.minimalTrace, null, 2)}
                      </pre>
                    </details>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="stats-footnote">
        Cohort: {cohort.seeds.toLocaleString()} forced {label} seeds. Rates are
        only available when the report was generated in full mode.
      </p>
    </section>
  );
}

export default function Stats() {
  const [report, setReport] = useState<StatsReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadStats = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/stats");
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error("The stats endpoint returned an unreadable response.");
      }
      if (response.status === 503) {
        throw new Error(
          "Stats have not been precomputed yet. Run `npx tsx server/precompute.ts` and try again.",
        );
      }
      if (!response.ok) {
        throw new Error(
          errorMessage(payload) ??
            `Could not load stats (server status ${response.status}).`,
        );
      }
      setReport(parseStats(payload));
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not load stats.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  return (
    <>
      <section className="page-intro">
        <div>
          <div className="breadcrumb">
            <span>Workspace</span>
            <span>/</span>
            <strong>Stats</strong>
          </div>
          <h1>Failure statistics</h1>
          <p>
            Precomputed results across 10,000 forced <code>v1</code>{" "}
            (single-crash) and 10,000 forced <code>v2</code> (multi-cycle +
            recovery-crash) seeds. Boundaries <code>0–5</code> correspond to the
            5-op copy-on-write WAL repair path plus its post-op boundary.
          </p>
        </div>
        <button
          className="button button-quiet"
          disabled={loading}
          onClick={() => void loadStats()}
          type="button"
        >
          {loading ? "Loading…" : "Refresh"}
        </button>
      </section>

      {error !== null && (
        <section className="stats-error" role="alert">
          <div className="failure-icon" aria-hidden="true">
            !
          </div>
          <div>
            <p className="eyebrow">Stats unavailable</p>
            <p>{error}</p>
          </div>
        </section>
      )}

      {loading && report === null && (
        <section className="stats-loading">Loading precomputed stats…</section>
      )}

      {report !== null && (
        <>
          <section className="stats-summary">
            <div>
              <span>V1 SEEDS</span>
              <strong>{report.versions.v1.seeds.toLocaleString()}</strong>
            </div>
            <div>
              <span>V2 SEEDS</span>
              <strong>{report.versions.v2.seeds.toLocaleString()}</strong>
            </div>
            <div>
              <span>V2 PLANNED RECOVERY CRASHES</span>
              <strong>
                {report.v2Coverage.tracesWithPlannedRecoveryCrash.toLocaleString()}
              </strong>
            </div>
          </section>

          <VersionTable label="V1" cohort={report.versions.v1} />
          <VersionTable label="V2" cohort={report.versions.v2} />

          <section className="stats-version">
            <h2>V2 recovery crashes by boundary</h2>
            <div
              className="stats-table-wrap"
              aria-label="Recovery crashes by boundary"
            >
              <table className="stats-table">
                <thead>
                  <tr>
                    <th scope="col">Boundary</th>
                    <th scope="col">Planned entries</th>
                    {BUG_MODES.map((mode) => (
                      <th scope="col" key={mode}>
                        {mode} fired
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.v2Coverage.recoveryCrashesByBoundary.map((row) => (
                    <tr key={row.boundary}>
                      <th scope="row">{row.boundary}</th>
                      <td>{formatNumber(row.planned)}</td>
                      {BUG_MODES.map((mode) => (
                        <td key={mode}>
                          {formatNumber(row.firedByMode[mode])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="stats-version">
            <h2>V2 recovery and WAL-repair coverage</h2>
            <div className="stats-table-wrap" aria-label="V2 coverage by mode">
              <table className="stats-table">
                <thead>
                  <tr>
                    <th scope="col">Mode</th>
                    <th scope="col">Traces with fired recovery crash</th>
                    <th scope="col">Traces reaching WAL repair</th>
                  </tr>
                </thead>
                <tbody>
                  {BUG_MODES.map((mode) => (
                    <tr key={mode}>
                      <th scope="row">
                        <code>{mode}</code>
                      </th>
                      <td>
                        {formatNumber(
                          report.v2Coverage.tracesWithFiredRecoveryCrash[mode],
                        )}
                      </td>
                      <td>
                        {formatNumber(
                          report.v2Coverage.tracesReachingWalRepair[mode],
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="stats-footnote">
              Random v2 cohort: {report.versions.v2.seeds.toLocaleString()}{" "}
              seeds. A recovery crash is counted only when its planned boundary
              is reached by the actual recovery disk operations.
            </p>
          </section>
        </>
      )}
    </>
  );
}
