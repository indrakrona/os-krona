import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Width of an element, kept up to date. */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export interface Point {
  label: string;
  value: number | null;
  tip?: string;
}

/** Bar top with 4px rounded corners, flat on the baseline. */
function barPath(x: number, y: number, w: number, h: number) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function Tip({ x, children }: { x: number; children: ReactNode }) {
  return (
    <div className="chart__tip" style={{ left: x }}>
      {children}
    </div>
  );
}

/**
 * One series of bars over time. The last bar is the current period and reads darker;
 * earlier ones are quieter so the trend shows without shouting.
 */
export function Bars({ data, height = 120, format = (n) => String(n), label }: { data: Point[]; height?: number; format?: (n: number) => string; label: string }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.value ?? 0));
  const padB = 18;
  const plot = height - padB;
  const slot = w / Math.max(1, data.length);
  const bw = Math.max(4, Math.min(28, slot * 0.56));
  return (
    <div className="chart" ref={ref} onMouseLeave={() => setHover(null)}>
      {w > 0 && (
        <svg width={w} height={height} role="img" aria-label={label}>
          <line x1={0} x2={w} y1={plot + 0.5} y2={plot + 0.5} className="chart__base" />
          {data.map((d, i) => {
            const v = d.value ?? 0;
            const h = v ? Math.max(2, (v / max) * (plot - 14)) : 0;
            const x = i * slot + (slot - bw) / 2;
            const last = i === data.length - 1;
            return (
              <g key={i} onMouseEnter={() => setHover(i)}>
                <rect x={i * slot} y={0} width={slot} height={height} fill="transparent" />
                {h > 0 && <path d={barPath(x, plot - h, bw, h)} className={last ? 'chart__bar chart__bar--now' : hover === i ? 'chart__bar chart__bar--hover' : 'chart__bar'} />}
                {(last || hover === i) && v > 0 && (
                  <text x={x + bw / 2} y={plot - h - 5} textAnchor="middle" className="chart__val">
                    {format(v)}
                  </text>
                )}
                {(i === 0 || last || data.length <= 8) && (
                  <text x={x + bw / 2} y={height - 4} textAnchor="middle" className="chart__axis">
                    {d.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}
      {hover !== null && w > 0 && (
        <Tip x={Math.min(w - 70, Math.max(70, hover * slot + slot / 2))}>
          <b>{data[hover].value === null ? 'No data' : format(data[hover].value ?? 0)}</b>
          <span>{data[hover].tip ?? data[hover].label}</span>
        </Tip>
      )}
    </div>
  );
}

/** A rate (0–100%) over time against a target line. Gaps where there was nothing to measure. */
export function RateLine({ data, target, height = 120, label }: { data: Point[]; target?: number; height?: number; label: string }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const padB = 18;
  const padT = 10;
  const plot = height - padB;
  const vals = data.map((d) => d.value).filter((v): v is number => v !== null);
  const lo = Math.max(0, Math.min(target ?? 100, ...vals) - 10);
  const y = (v: number) => padT + (1 - (v - lo) / (100 - lo)) * (plot - padT);
  const slot = w / Math.max(1, data.length);
  const x = (i: number) => i * slot + slot / 2;
  let path = '';
  data.forEach((d, i) => {
    if (d.value === null) return;
    const prev = i > 0 && data[i - 1].value !== null;
    path += `${prev ? 'L' : 'M'}${x(i)},${y(d.value)}`;
  });
  const lastIdx = data.map((d) => d.value !== null).lastIndexOf(true);
  return (
    <div className="chart" ref={ref} onMouseLeave={() => setHover(null)}>
      {w > 0 && (
        <svg width={w} height={height} role="img" aria-label={label}>
          <line x1={0} x2={w} y1={plot + 0.5} y2={plot + 0.5} className="chart__base" />
          {target !== undefined && (
            <>
              <line x1={0} x2={w} y1={y(target)} y2={y(target)} className="chart__target" />
              <text x={w - 2} y={y(target) - 5} textAnchor="end" className="chart__axis">
                Target {target}%
              </text>
            </>
          )}
          <path d={path} className="chart__line" />
          {data.map((d, i) => (
            <g key={i} onMouseEnter={() => setHover(i)}>
              <rect x={i * slot} y={0} width={slot} height={height} fill="transparent" />
              {d.value !== null && (i === lastIdx || hover === i) && <circle cx={x(i)} cy={y(d.value)} r={4.5} className="chart__dot" />}
              {d.value !== null && i === lastIdx && (
                <text x={x(i)} y={y(d.value) - 9} textAnchor="middle" className="chart__val">
                  {d.value}%
                </text>
              )}
              {(i === 0 || i === data.length - 1 || data.length <= 8) && (
                <text x={x(i)} y={height - 4} textAnchor="middle" className="chart__axis">
                  {d.label}
                </text>
              )}
            </g>
          ))}
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={padT} y2={plot} className="chart__cross" />}
        </svg>
      )}
      {hover !== null && w > 0 && (
        <Tip x={Math.min(w - 70, Math.max(70, x(hover)))}>
          <b>{data[hover].value === null ? 'Nothing due' : `${data[hover].value}% on time`}</b>
          <span>{data[hover].tip ?? data[hover].label}</span>
        </Tip>
      )}
    </div>
  );
}

/** Two stacked parts of one total in a thin bar (for workload: overdue, then due this week). */
export function SplitBar({ parts, max }: { parts: { value: number; cls: string; label: string }[]; max: number }) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  return (
    <span className="split" title={parts.map((p) => `${p.value} ${p.label}`).join(', ')}>
      {parts.map((p, i) => (p.value ? <i key={i} className={p.cls} style={{ width: `${(p.value / Math.max(1, max)) * 100}%` }} /> : null))}
      {!total && <i className="split__none" />}
    </span>
  );
}

/** Week label like "7 Dec" from an ISO day. */
export const shortDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
