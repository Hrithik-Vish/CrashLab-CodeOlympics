import type { FileName, Op } from "../../src/types.js";
import {
  type DiskState,
  FILES,
  type PendingChange,
  type Segment,
} from "./simulate.js";

type Kind = "durable" | "pending" | "lost";

const MAX_SHOWN_BYTES = 48;

function caption(
  segment: Segment,
  file: FileName,
  ops: readonly Op[],
  kind: Kind,
): string {
  let text: string;
  if (file === "snapshot") {
    text = "snapshot of full state";
  } else if (file === "snapshot.tmp") {
    text = "snapshot being staged";
  } else if (file === "wal.tmp") {
    text = "repaired WAL prefix being staged";
  } else {
    const op = segment.opIndex === null ? undefined : ops[segment.opIndex];
    text = op?.type === "put" ? `put ${op.key}=${op.value}` : "wal record";
  }
  if (kind === "lost") {
    text += " (dropped at crash)";
  } else if (segment.tornAfter !== null) {
    text += `, torn after ${segment.tornAfter}/${segment.bytes.length} bytes`;
  }
  return text;
}

function pendingLabel(change: PendingChange): string {
  return change.kind === "truncate"
    ? "truncate pending"
    : `rename → ${change.to} pending`;
}

function SegmentView({
  segment,
  file,
  ops,
  kind,
}: {
  segment: Segment;
  file: FileName;
  ops: readonly Op[];
  kind: Kind;
}) {
  const torn = segment.tornAfter !== null;
  const shown = segment.bytes.slice(0, MAX_SHOWN_BYTES);
  const hidden = segment.bytes.length - shown.length;
  return (
    <div className={`seg ${kind}${torn ? " torn" : ""}`}>
      <div className="seg-cap">{caption(segment, file, ops, kind)}</div>
      <div className="seg-cells">
        {shown.map((byte, index) => {
          const isHeader =
            (file === "wal" || file === "wal.tmp") && index < 8;
          const isZero = torn && index >= (segment.tornAfter ?? 0);
          return (
            <span
              className={`b${isHeader ? " hd" : ""}${isZero ? " z" : ""}`}
              key={`${segment.id}-${index.toString(36)}`}
              title={`byte ${index}${isHeader ? " (header)" : ""}${isZero ? " (zero-filled tail)" : ""}`}
            >
              {byte}
            </span>
          );
        })}
        {hidden > 0 && (
          <span className="b more" title={`${hidden} more bytes hidden`}>
            +{hidden}
          </span>
        )}
      </div>
    </div>
  );
}

export function Lanes({
  sim,
  ops,
}: {
  sim: DiskState;
  ops: readonly Op[];
}) {
  return (
    <div className="lanes">
      {FILES.map((file) => {
        const pending = sim.pending.filter((change) => change.file === file);
        const durableBytes = sim.durable[file].reduce(
          (total, segment) => total + segment.bytes.length,
          0,
        );
        const pendingBytes = pending.reduce(
          (total, change) => total + (change.segment?.bytes.length ?? 0),
          0,
        );
        const lost = sim.lost[file];
        const hasContent =
          sim.exists[file] || pending.length > 0 || lost.length > 0;
        return (
          <div className="lane" key={file}>
            <div className="lane-head">
              <span className="lane-file">{file}</span>
              <span className="lane-stats">
                <span className="stat-durable">{durableBytes} durable</span>
                <span className="lane-dot">·</span>
                <span className="stat-pending">{pendingBytes} pending</span>
                {lost.length > 0 && (
                  <>
                    <span className="lane-dot">·</span>
                    <span className="stat-lost">{lost.length} dropped</span>
                  </>
                )}
              </span>
            </div>
            <div className="lane-body">
              {sim.durable[file].map((segment) => (
                <SegmentView
                  file={file}
                  key={segment.id}
                  kind="durable"
                  ops={ops}
                  segment={segment}
                />
              ))}
              {pending.map((change) =>
                change.segment !== undefined ? (
                  <SegmentView
                    file={file}
                    key={change.id}
                    kind="pending"
                    ops={ops}
                    segment={change.segment}
                  />
                ) : (
                  <span className="lane-chip" key={change.id}>
                    {pendingLabel(change)}
                  </span>
                ),
              )}
              {lost.map((segment) => (
                <SegmentView
                  file={file}
                  key={segment.id}
                  kind="lost"
                  ops={ops}
                  segment={segment}
                />
              ))}
              {!hasContent && (
                <span className="lane-empty">no file on disk yet</span>
              )}
              {hasContent &&
                sim.exists[file] &&
                sim.durable[file].length === 0 &&
                pending.length === 0 &&
                lost.length === 0 && (
                  <span className="lane-empty">empty file (0 bytes)</span>
                )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
