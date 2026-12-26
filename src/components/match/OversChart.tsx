"use client";

import { useEffect, useRef, useState } from "react";
import type { OverBar } from "@/lib/cricket/scorecard";

interface Series {
  team: string;
  slot: 1 | 2; // the team's colour, the same everywhere on the page
  bars: OverBar[];
}

const MIN_W = 520; // narrower screens scroll sideways instead of shrinking the text
const H = 240;
const PAD = { top: 16, right: 8, bottom: 28, left: 30 };
const BAR_MAX = 14; // thin bars: never fill the slot
const GAP = 2; // surface gap between the two teams' bars

// "Manhattan": runs in each over, the two innings of this game side by side.
// Colour follows the team (team A = series 1, team B = series 2), never the batting order or the rank.
export function OversChart({ series, overs }: { series: Series[]; overs: number }) {
  const [hover, setHover] = useState<number | null>(null);
  // Drawn at the real pixel width, so the text stays 11px on a phone and on a wide screen alike.
  const wrap = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setW(Math.max(MIN_W, Math.round(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const shown = series.filter((s) => s.bars.length > 0);
  const maxRuns = Math.max(6, ...shown.flatMap((s) => s.bars.map((b) => b.runs)));
  const top = Math.ceil(maxRuns / 5) * 5;
  const ticks = Array.from({ length: top / 5 + 1 }, (_, i) => i * 5).filter(
    (t, _, all) => all.length <= 6 || t % 10 === 0,
  );

  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const slot = plotW / overs;
  const barW = Math.min(BAR_MAX, (slot - GAP * 3) / 2);
  const y = (runs: number) => PAD.top + plotH - (runs / top) * plotH;
  const barAt = (team: number, over: number) => shown[team]?.bars.find((b) => b.over === over);

  if (shown.length === 0) return <p className="muted">The chart fills in as the overs are bowled.</p>;

  return (
    <div className="viz-root">
      <ul className="legend" aria-label="Legend">
        {shown.map((s) => (
          <li key={s.team}>
            <span className={`swatch series-${s.slot}`} aria-hidden="true" />
            {s.team}
          </li>
        ))}
      </ul>

      <div
        className="chart-scroll"
        tabIndex={0}
        role="group"
        aria-label="Runs per over chart, scrolls sideways on small screens"
      >
        <div className="chart-wrap" ref={wrap}>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Runs scored in each over" className="chart">
            {ticks.map((t) => (
              <g key={t}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="grid" />
                <text x={PAD.left - 6} y={y(t)} className="axis" textAnchor="end" dominantBaseline="middle">
                  {t}
                </text>
              </g>
            ))}
            {Array.from({ length: overs }, (_, i) => i + 1).map((over) => {
              const x0 = PAD.left + (over - 1) * slot + (slot - (barW * shown.length + GAP * (shown.length - 1))) / 2;
              return (
                <g key={over}>
                  {shown.map((s, i) => {
                    const bar = barAt(i, over);
                    if (!bar || bar.runs === 0) return null;
                    const x = x0 + i * (barW + GAP);
                    const h = PAD.top + plotH - y(bar.runs);
                    const r = Math.min(4, barW / 2, h);
                    // rounded data-end, square at the baseline
                    const d = `M${x},${y(0)} V${y(bar.runs) + r} Q${x},${y(bar.runs)} ${x + r},${y(bar.runs)} H${x + barW - r} Q${x + barW},${y(bar.runs)} ${x + barW},${y(bar.runs) + r} V${y(0)} Z`;
                    return (
                      <g key={s.team}>
                        <path
                          d={d}
                          className={`bar series-${s.slot}${hover !== null && hover !== over ? " dim" : ""}`}
                        />
                        {bar.wickets > 0 && (
                          <circle cx={x + barW / 2} cy={y(bar.runs) - 6} r={3.5} className="wicket-dot" />
                        )}
                      </g>
                    );
                  })}
                  {(over === 1 || over % 5 === 0) && (
                    <text x={PAD.left + (over - 0.5) * slot} y={H - 10} className="axis" textAnchor="middle">
                      {over}
                    </text>
                  )}
                  {/* hit target bigger than the bars */}
                  <rect
                    x={PAD.left + (over - 1) * slot}
                    y={PAD.top}
                    width={slot}
                    height={plotH}
                    className="hit"
                    onMouseEnter={() => setHover(over)}
                    onMouseLeave={() => setHover(null)}
                  />
                </g>
              );
            })}
            <line x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} className="baseline" />
          </svg>
          {hover !== null && (
            <div
              className="tooltip"
              style={{
                left: `${((PAD.left + (hover - 0.5) * slot) / W) * 100}%`,
              }}
              role="status"
            >
              <strong>Over {hover}</strong>
              {shown.map((s, i) => {
                const bar = barAt(i, hover);
                return (
                  <span key={s.team}>
                    <span className={`swatch series-${s.slot}`} aria-hidden="true" /> {s.team}:{" "}
                    {bar
                      ? `${bar.runs} run${bar.runs === 1 ? "" : "s"}${bar.wickets ? `, ${bar.wickets} wkt` : ""}`
                      : "not bowled"}
                  </span>
                );
              })}
            </div>
          )}
        </div>
      </div>
      <p className="muted small">
        <span className="wicket-key" aria-hidden="true" /> marks an over with a wicket. Overs along the bottom, runs up
        the side.
      </p>

      <details className="table-view">
        <summary>Show as a table</summary>
        <div className="table-scroll">
          <table className="stats">
            <caption className="sr-only">Runs and wickets in each over</caption>
            <thead>
              <tr>
                <th scope="col">Over</th>
                {shown.map((s) => (
                  <th key={s.team} scope="col" className="num">
                    {s.team}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: Math.max(...shown.map((s) => s.bars.length)) }, (_, i) => i + 1).map((over) => (
                <tr key={over}>
                  <th scope="row">{over}</th>
                  {shown.map((s, i) => {
                    const bar = barAt(i, over);
                    return (
                      <td key={s.team} className="num">
                        {bar ? `${bar.runs}${bar.wickets ? ` (${bar.wickets}w)` : ""}` : "-"}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
