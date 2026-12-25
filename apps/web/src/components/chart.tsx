import { type PointerEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ago, clock, clockSec, dateTime, duration, metric } from '../lib/format.ts';
import type { BreakdownPhase, LatencyBreakdown, MetricPoint, MetricSeries } from '../lib/types.ts';
import { MeasureTag } from './ui.tsx';

export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth || 640);
    if (typeof ResizeObserver === 'undefined') return;
    const o = new ResizeObserver(() => setWidth(el.clientWidth || 640));
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return [ref, width] as const;
}

export const SERIES_COLORS = ['var(--phase-model)', 'var(--phase-queue_wait)', 'var(--phase-tool)'];
const nice = (max: number) => { if (max <= 0) return 1; const p = 10 ** Math.floor(Math.log10(max)); return [1, 1.5, 2, 3, 4, 5, 7.5, 10].map((m) => m * p).find((v) => v >= max * 1.02)!; };

/** Counts have no halves, so the middle of the axis has to be a whole number too. */
const evenTop = (max: number) => { const p = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, max)))); return Math.max(4, [2, 4, 6, 8, 10, 20].map((m) => m * p).find((v) => v >= max)!); };

export interface Line { name: string; points: MetricPoint[]; color?: string }
interface PlotProps { lines: Line[]; unit: string; from: number; to: number; height?: number; label: string; max?: number | undefined; band?: { from: number; to: number; label: string } | undefined; threshold?: { value: number; label: string } | undefined; bars?: boolean }

/** Time series with a crosshair. A stretch without samples is hatched, so it cannot be read as zero. */
export function Plot({ lines, unit, from, to, height = 150, label, max, band, threshold, bars }: PlotProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);
  const hatch = useId();
  const pad = { l: unit === 'bytes' ? 56 : 42, r: 10, t: 8, b: 20 };
  const w = Math.max(80, width - pad.l - pad.r);
  const h = height - pad.t - pad.b;
  const values = lines.flatMap((l) => l.points.map((p) => p.v)).filter((v): v is number => v !== null);
  const bytes = unit === 'bytes';
  const top = max ?? (bytes ? nice(Math.max(...values, 1) / 2 ** 30) * 2 ** 30 : unit === 'count' ? evenTop(Math.max(...values, 0)) : nice(Math.max(...values, threshold?.value ?? 0, 0)));
  const x = (t: number) => pad.l + ((t - from) / Math.max(1, to - from)) * w;
  const y = (v: number) => pad.t + h - (Math.min(v, top) / top) * h;
  const times = useMemo(() => [...new Set(lines.flatMap((l) => l.points.map((p) => p.t)))].sort((a, b) => a - b), [lines]);
  const paths = lines.map((l) => {
    let d = '';
    let pen = false;
    const alone: MetricPoint[] = [];
    l.points.forEach((p, i) => {
      if (p.v === null) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`;
      if (!pen && (l.points[i + 1]?.v ?? null) === null) alone.push(p);
      pen = true;
    });
    return { d, alone };
  });
  const gaps: [number, number][] = [];
  if (!bars) {
    let open: number | null = null;
    const has = times.map((t) => lines.some((l) => (l.points.find((p) => p.t === t)?.v ?? null) !== null));
    times.forEach((t, i) => { if (!has[i] && open === null) open = times[i - 1] ?? t; if (has[i] && open !== null) { gaps.push([open, t]); open = null; } });
    if (open !== null) gaps.push([open, times.at(-1)!]);
  }
  const nearest = at === null ? null : times.reduce((a, b) => (Math.abs(b - at) < Math.abs(a - at) ? b : a), times[0] ?? 0);
  const move = (e: PointerEvent<SVGSVGElement>) => { const r = e.currentTarget.getBoundingClientRect(); setAt(from + ((e.clientX - r.left - pad.l) / w) * (to - from)); };
  const count = Math.max(2, Math.min(6, Math.floor(w / 110)));
  const ticks = Array.from({ length: count }, (_, i) => from + ((to - from) * i) / (count - 1));
  const long = to - from > 86_400_000;
  const barW = Math.max(2, Math.min(24, w / Math.max(1, times.length) - 2));
  return (
    <div className="chart" ref={ref}>
      <svg height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)}>
        <defs><pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><path d="M0 0H6" stroke="var(--rule)" strokeWidth="1.5" /></pattern></defs>
        {[0, 0.5, 1].map((f) => <g key={f}><line className={f === 0 ? 'base' : 'grid'} x1={pad.l} x2={pad.l + w} y1={y(top * f)} y2={y(top * f)} /><text x={pad.l - 7} y={y(top * f) + 4} textAnchor="end">{metric(top * f, unit).replace(/ (cores|MB\/s|kB\/s)$/, '')}</text></g>)}
        {ticks.map((t, i) => <text key={t} x={x(t)} y={height - 4} textAnchor={i === 0 ? 'start' : i === ticks.length - 1 ? 'end' : 'middle'}>{long ? dateTime(t).replace(/,.*/, '') : clock(t)}</text>)}
        {band && <g><rect x={x(Math.max(from, band.from))} width={Math.max(2, x(Math.min(to, band.to)) - x(Math.max(from, band.from)))} y={pad.t} height={h} fill="var(--accent)" opacity=".13" /><title>{band.label}</title></g>}
        {gaps.map(([a, b]) => <rect key={a} x={x(a)} width={Math.max(3, x(b) - x(a))} y={pad.t} height={h} fill={`url(#${hatch})`}><title>No samples</title></rect>)}
        {bars ? lines.map((l, i) => l.points.map((p) => p.v ? <path key={`${l.name}${p.t}`} fill={l.color ?? SERIES_COLORS[i]} d={roundTop(Math.max(pad.l + 1, x(p.t)), y(p.v), Math.max(2, Math.min(barW, pad.l + w - x(p.t), barW - (pad.l + 1 - x(p.t)))), pad.t + h - y(p.v))} /> : null))
          : paths.map((p, i) => <g key={lines[i]!.name}><path d={p.d} fill="none" stroke={lines[i]!.color ?? SERIES_COLORS[i % 3]} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />{p.alone.map((q) => <circle key={q.t} cx={x(q.t)} cy={y(q.v!)} r="2.5" fill={lines[i]!.color ?? SERIES_COLORS[i % 3]} />)}</g>)}
        {threshold && threshold.value <= top && <g><line className="ref" x1={pad.l} x2={pad.l + w} y1={y(threshold.value)} y2={y(threshold.value)} /><text x={pad.l + 5} y={y(threshold.value) + 13}>{threshold.label}</text></g>}
        {nearest !== null && times.length > 0 && <g><line className="cross" x1={x(nearest)} x2={x(nearest)} y1={pad.t} y2={pad.t + h} />{!bars && lines.map((l, i) => { const v = l.points.find((p) => p.t === nearest)?.v; return v === null || v === undefined ? null : <circle key={l.name} cx={x(nearest)} cy={y(v)} r="4" fill={l.color ?? SERIES_COLORS[i % 3]} stroke="var(--paper)" strokeWidth="2" />; })}</g>}
      </svg>
      {nearest !== null && times.length > 0 && (
        <div className="tip" style={{ top: 4, ...(x(nearest) > width / 2 ? { right: width - x(nearest) + 12 } : { left: x(nearest) + 12 }) }}>
          <div className="when">{long ? dateTime(nearest) : clockSec(nearest)}</div>
          {lines.map((l, i) => <div key={l.name}><span className="k" style={{ background: l.color ?? SERIES_COLORS[i % 3] }} /><b>{metric(l.points.find((p) => p.t === nearest)?.v ?? null, unit)}</b> {l.name}</div>)}
        </div>
      )}
    </div>
  );
}
const roundTop = (cx: number, y: number, w: number, h: number) => { const r = Math.min(1.5, w / 2, h); const x = cx; return `M${x} ${y + h}v${-(h - r)}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}v${h - r}z`; };

export const last = (points: MetricPoint[]) => points.findLast((p) => p.v !== null)?.v ?? null;

/** One metric with everything needed to judge it: value now, source, age, step, how it was obtained and the query. */
export function MetricChart({ s, from, to, band, height, title }: { s: MetricSeries; from: number; to: number; band?: PlotProps['band']; height?: number; title?: string }) {
  const known = s.points.some((p) => p.v !== null);
  return (
    <figure style={{ minWidth: 0 }}>
      <figcaption className="chart-head"><span>{title ?? s.title}</span><span className="now">{known ? metric(last(s.points), s.unit) : ''}</span></figcaption>
      {known ? <Plot lines={[{ name: s.title, points: s.points, color: 'var(--accent)' }]} unit={s.unit} from={from} to={to} label={`${title ?? s.title} over time`} max={s.unit === 'percent' ? 100 : undefined} band={band} {...(height ? { height } : {})} />
        : <div className="hatch nodata" style={{ minHeight: height ?? 110 }}><span className="small muted">{s.error ?? 'No samples in this window.'}</span></div>}
      <details className="query source"><summary>{s.measurement === 'unavailable' ? 'Unavailable from' : s.measurement === 'derived' ? 'Calculated from' : s.measurement === 'estimated' ? 'Estimated from' : 'Measured by'} {s.source}{s.last_sample_at ? `, ${ago(s.last_sample_at)}` : ''}</summary>
        <div className="stack tight" style={{ marginTop: 8 }}><span className="row wrap" style={{ gap: 6 }}><MeasureTag measurement={s.measurement} simulated={s.simulated} /><span>One sample every {s.step_seconds} s</span></span>{s.query && <code className="mono">{s.query}</code>}</div></details>
    </figure>
  );
}

export function Spark({ points, height = 30, tone = 'var(--accent)', max }: { points: MetricPoint[]; height?: number; tone?: string; max?: number }) {
  const known = points.filter((p) => p.v !== null);
  if (known.length < 2) return <div className="hatch" style={{ height }} title="No samples" />;
  const [t0, t1] = [points[0]!.t, points.at(-1)!.t];
  const top = max ?? Math.max(...known.map((p) => p.v!), 1);
  let pen = false;
  const d = points.map((p) => { if (p.v === null) { pen = false; return ''; } const c = `${pen ? 'L' : 'M'}${(((p.t - t0) / (t1 - t0)) * 100).toFixed(2)} ${(height - 2 - (p.v / top) * (height - 4)).toFixed(1)}`; pen = true; return c; }).join('');
  return <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" style={{ display: 'block', width: '100%', height }} aria-hidden><path d={d} fill="none" stroke={tone} strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" /></svg>;
}

export const PHASE: Record<BreakdownPhase, string> = { queue_wait: 'Queue wait', model: 'Model', tool: 'Tools', delegated: 'Delegated runs', retry: 'Retry back-off', orchestration: 'Orchestration', unknown: 'Unknown' };
export function PhaseBar({ b }: { b: LatencyBreakdown }) {
  if (!b.total_ms) return <p className="muted">{b.notes[0] ?? 'The breakdown is not available.'}</p>;
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="phase" role="img" aria-label={b.phases.map((p) => `${PHASE[p.phase]} ${duration(p.ms)}`).join(', ')}>{b.phases.map((p) => <div key={p.phase} className={p.phase === 'unknown' ? 'hatch' : ''} style={{ flex: p.ms, ...(p.phase === 'unknown' ? {} : { background: `var(--phase-${p.phase})` }) }} title={`${PHASE[p.phase]}: ${duration(p.ms)}`} />)}</div>
      <ul className="legend" style={{ gap: '8px 22px' }}>{b.phases.map((p) => <li key={p.phase} className="row" style={{ gap: 7 }}><span className={`swatch ${p.phase === 'unknown' ? 'hatch' : ''}`} style={p.phase === 'unknown' ? {} : { background: `var(--phase-${p.phase})` }} />{PHASE[p.phase]} <b className="num" style={{ color: 'var(--ink)', fontWeight: 620 }}>{duration(p.ms)}</b><span className="faint num">{Math.round((p.ms / b.total_ms!) * 100)}%</span></li>)}</ul>
      {b.notes.length > 0 && <p className="tiny faint">{b.notes.join(' ')}</p>}
    </div>
  );
}
