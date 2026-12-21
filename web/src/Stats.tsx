import { useCallback, useEffect, useState } from "react";

interface BugStat {
  bug: string;
  failingSeeds: number | null;
  failureRate: number | null;
  firstFailingSeed: number | null;
  seedsToFirstFailure: number | null;
  signature: string | null;
  originalOps: number | null;
  minimalOps: number | null;
  shrinkRatio: number | null;
  shrinkExecutions: number | null;
  wallTimeMs: number;
}

interface StatsReport {
  statsVersion: 1;
  full: boolean;
  seeds: number;
  maxOps: number;
  bugs: BugStat[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableNumber(value: unknown): value is number | null {
  return (
    value === null || (typeof value === "number" && Number.isFinite(value))
  );
}

function parseStats(value: unknown): StatsReport {
  if (
    !isRecord(value) ||
    value.statsVersion !== 1 ||
    typeof value.full !== "boolean" ||
    typeof value.seeds !== "number" ||
    !Number.isSafeInteger(value.seeds) ||
    typeof value.maxOps !== "number" ||
    !Number.isSafeInteger(value.maxOps) ||
    !Array.isArray(value.bugs) ||
    !value.bugs.every(
      (row) =>
        isRecord(row) &&
        typeof row.bug === "string" &&
        isNullableNumber(row.failingSeeds) &&
        isNullableNumber(row.failureRate) &&
        isNullableNumber(row.firstFailingSeed) &&
        isNullableNumber(row.seedsToFirstFailure) &&
        (row.signature === null || typeof row.signature === "string") &&
        isNullableNumber(row.originalOps) &&
        isNullableNumber(row.minimalOps) &&
        isNullableNumber(row.shrinkRatio) &&
        isNullableNumber(row.shrinkExecutions) &&
        typeof row.wallTimeMs === "number" &&
        Number.isFinite(row.wallTimeMs),
    )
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
            <span>WORKSPACE</span>
            <span>/</span>
            <strong>STATS</strong>
          </div>
          <h1>Failure statistics</h1>
          <p>Precomputed failure rates and minimized traces by bug flag.</p>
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
            <p className="eyebrow">STATS UNAVAILABLE</p>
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
              <span>SEEDS CHECKED</span>
              <strong>{report.seeds.toLocaleString()}</strong>
            </div>
            <div>
              <span>MAX OPERATIONS</span>
              <strong>{report.maxOps}</strong>
            </div>
            <div>
              <span>FAILURE COUNTS</span>
              <strong>{report.full ? "Complete" : "First failure only"}</strong>
            </div>
          </section>
          <section
            className="stats-table-wrap"
            aria-label="Bug failure statistics"
          >
            <table className="stats-table">
              <thead>
                <tr>
                  <th scope="col">Bug flag</th>
                  <th scope="col">Failure rate</th>
                  <th scope="col">First failing seed</th>
                  <th scope="col">Signature</th>
                  <th scope="col">Operations</th>
                </tr>
              </thead>
              <tbody>
                {report.bugs.map((row) => (
                  <tr key={row.bug}>
                    <th scope="row">
                      <code>{row.bug}</code>
                    </th>
                    <td>{formatRate(row.failureRate)}</td>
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
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <p className="stats-footnote">
            “Original → minimized” operation counts refer to the first failing
            trace. Rates are only available when the report was generated in
            full mode.
          </p>
        </>
      )}
    </>
  );
}
