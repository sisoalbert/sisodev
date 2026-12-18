import { useState } from "react";
import { num } from "../format.ts";

/**
 * Single-series column chart (e.g. sign-ups per day). One hue, so no legend; values come from a
 * per-column hover tooltip and the table view toggle.
 */
export function ColumnChart(props: {
  data: { key: string; label: string; value: number }[];
  valueLabel: string;
  height?: number;
}) {
  const { data, valueLabel } = props;
  const height = props.height ?? 160;
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const max = Math.max(1, ...data.map((d) => d.value));
  // A "nice" top for the axis: 1, 2, 5 × 10^n.
  const magnitude = 10 ** Math.floor(Math.log10(max));
  const top = [1, 2, 5, 10].map((m) => m * magnitude).find((v) => v >= max) ?? max;
  const total = data.reduce((sum, d) => sum + d.value, 0);

  return (
    <div className="viz-root">
      <div className="chart-toolbar">
        <span className="muted small">
          {num(total)} {valueLabel} in {data.length} days
        </span>
        <button className="link-btn small" onClick={() => setShowTable((v) => !v)}>
          {showTable ? "Show chart" : "Show table"}
        </button>
      </div>
      {showTable ? (
        <div className="table-scroll" style={{ maxHeight: height + 40 }}>
          <table className="table compact">
            <thead>
              <tr>
                <th>Day</th>
                <th className="num">{valueLabel}</th>
              </tr>
            </thead>
            <tbody>
              {[...data].reverse().map((d) => (
                <tr key={d.key}>
                  <td>{d.label}</td>
                  <td className="num">{num(d.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="column-chart">
          <div className="y-axis" style={{ height }}>
            <span>{num(top)}</span>
            <span>{num(top / 2)}</span>
            <span>0</span>
          </div>
          <div className="plot" style={{ height }} onMouseLeave={() => setHover(null)}>
            <div className="gridline" style={{ bottom: "50%" }} />
            <div className="gridline" style={{ bottom: "100%" }} />
            {data.map((d, i) => (
              <div
                key={d.key}
                className={`col-hit ${hover === i ? "is-hover" : ""}`}
                onMouseEnter={() => setHover(i)}
                aria-label={`${d.label}: ${d.value} ${valueLabel}`}
              >
                <div
                  className="col-bar"
                  style={{ height: d.value === 0 ? 0 : `max(2px, ${(d.value / top) * 100}%)` }}
                />
              </div>
            ))}
            {hover !== null && data[hover] && (
              <div
                className="tooltip"
                style={{ left: `${((hover + 0.5) / data.length) * 100}%` }}
                role="status"
              >
                <div className="tooltip-title">{data[hover].label}</div>
                <div>
                  <span className="swatch" /> {num(data[hover].value)} {valueLabel}
                </div>
              </div>
            )}
            <div className="baseline" />
          </div>
          <div className="x-axis">
            <span>{data[0]?.label}</span>
            <span>{data[data.length - 1]?.label}</span>
          </div>
        </div>
      )}
    </div>
  );
}

/** Ranked horizontal bars with direct value labels; doubles as its own table. */
export function BarList(props: { data: { label: string; value: number }[]; empty?: string }) {
  const max = Math.max(1, ...props.data.map((d) => d.value));
  const total = props.data.reduce((sum, d) => sum + d.value, 0);
  if (props.data.length === 0) {
    return <div className="empty">{props.empty ?? "No data yet"}</div>;
  }
  return (
    <ul className="bar-list viz-root">
      {props.data.map((d) => (
        <li key={d.label} title={`${d.label}: ${num(d.value)}`}>
          <div className="bar-list-row">
            <span className="bar-list-label">{d.label}</span>
            <span className="bar-list-value">
              {num(d.value)}
              <span className="muted"> · {total ? Math.round((d.value / total) * 100) : 0}%</span>
            </span>
          </div>
          <div className="bar-list-track">
            <div className="bar-list-fill" style={{ width: `${(d.value / max) * 100}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
