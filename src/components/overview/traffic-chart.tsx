/**
 * 24 h traffic as stacked hourly bars (plain SVG, no chart library): 2xx/3xx, 4xx and 5xx in the status tokens
 * (`ok` / `warn` / `err`), with a legend (identity never by colour alone), a labelled y axis with a recessive grid,
 * hour labels every 3 h in Warsaw time, a native tooltip per hour and the same numbers as a table under `<details>`.
 */
import { t } from "@/i18n";
import { formatHour, formatNumber } from "@/lib/format";
import type { TrafficHour } from "@/server/queries/overview";

const W = 720;
const H = 240;
const PAD = { top: 12, right: 8, bottom: 28, left: 52 };
const GAP = 2;

/** A "nice" axis maximum (1, 2, 2.5, 5 × 10^n) at or above `max`. */
function niceMax(max: number): number {
  if (max <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(max));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * pow >= max) return step * pow;
  return 10 * pow;
}

const text = t.overview.traffic;
const SERIES = [
  { key: "ok", label: text.ok, fill: "fill-ok", swatch: "bg-ok" },
  { key: "client4xx", label: text.client4xx, fill: "fill-warn", swatch: "bg-warn" },
  { key: "server5xx", label: text.server5xx, fill: "fill-err", swatch: "bg-err" },
] as const;

export function TrafficChart({ hours }: { hours: TrafficHour[] }) {
  const totals = hours.map((h) => h.ok + h.client4xx + h.server5xx);
  const sum = (k: "ok" | "client4xx" | "server5xx") => hours.reduce((s, h) => s + h[k], 0);
  const all = totals.reduce((a, b) => a + b, 0);
  if (all === 0) return <p className="text-fg-2 m-0">{text.empty}</p>;

  const max = niceMax(Math.max(...totals));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const slot = plotW / hours.length;
  const barW = Math.max(2, slot - 6);
  const y = (v: number) => PAD.top + plotH - (v / max) * plotH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);

  return (
    <div className="grid gap-3">
      <ul className="text-fg-2 m-0 flex list-none flex-wrap gap-4 p-0 text-sm font-semibold" aria-hidden>
        {SERIES.map((s) => (
          <li key={s.key} className="flex items-center gap-2">
            <i className={`${s.swatch} inline-block size-2.5 rounded-[3px]`} />
            {s.label}
          </li>
        ))}
      </ul>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby="traffic-title traffic-desc" className="h-auto w-full">
        <title id="traffic-title">{text.chartTitle}</title>
        <desc id="traffic-desc">{text.chartDesc(all, sum("client4xx"), sum("server5xx"))}</desc>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} className="stroke-line" strokeWidth={1} />
            <text x={PAD.left - 8} y={y(v)} dy="0.32em" textAnchor="end" className="fill-fg-3 text-[11px] tabular-nums">
              {formatNumber(Math.round(v))}
            </text>
          </g>
        ))}
        <text
          x={12}
          y={PAD.top + plotH / 2}
          transform={`rotate(-90 12 ${PAD.top + plotH / 2})`}
          textAnchor="middle"
          className="fill-fg-3 text-[11px]"
        >
          {text.yAxis}
        </text>
        {hours.map((h, i) => {
          const x = PAD.left + i * slot + (slot - barW) / 2;
          let base = 0;
          const segments = SERIES.map((s) => {
            const v = h[s.key];
            const top = base + v;
            const rect =
              v > 0 ? (
                <rect
                  key={s.key}
                  x={x}
                  width={barW}
                  y={y(top)}
                  // A 2 px surface gap between stacked segments.
                  height={Math.max(0, y(base) - y(top) - (base > 0 ? GAP : 0))}
                  rx={2}
                  className={s.fill}
                />
              ) : null;
            base = top;
            return rect;
          });
          return (
            <g key={h.hour.toISOString()}>
              <title>{`${formatHour(h.hour)} – ${text.ok}: ${formatNumber(h.ok)}, ${text.client4xx}: ${formatNumber(h.client4xx)}, ${text.server5xx}: ${formatNumber(h.server5xx)}`}</title>
              {/* Hit target: the whole hour column. */}
              <rect x={PAD.left + i * slot} y={PAD.top} width={slot} height={plotH} fill="transparent" />
              {segments}
              {i % 3 === 0 ? (
                <text x={x + barW / 2} y={H - 8} textAnchor="middle" className="fill-fg-3 text-[11px] tabular-nums">
                  {formatHour(h.hour)}
                </text>
              ) : null}
            </g>
          );
        })}
        <line x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} className="stroke-line-2" strokeWidth={1} />
      </svg>
      <details className="text-sm">
        <summary className="text-fg-2 hover:text-fg cursor-pointer font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal">
          {text.tableToggle}
        </summary>
        <table className="mt-2 w-full border-collapse tabular-nums">
          <thead>
            <tr className="text-fg-3 text-left text-xs uppercase">
              <th className="py-1.5 pr-3 font-bold">{text.hour}</th>
              {SERIES.map((s) => (
                <th key={s.key} className="py-1.5 pr-3 text-right font-bold">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {hours.map((h) => (
              <tr key={h.hour.toISOString()} className="border-line border-t">
                <td className="py-1.5 pr-3">{formatHour(h.hour)}</td>
                <td className="py-1.5 pr-3 text-right">{formatNumber(h.ok)}</td>
                <td className="py-1.5 pr-3 text-right">{formatNumber(h.client4xx)}</td>
                <td className="py-1.5 pr-3 text-right">{formatNumber(h.server5xx)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
