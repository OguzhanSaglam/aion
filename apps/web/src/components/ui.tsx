import { X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../lib/api.ts';
import { ago, fullTime, INCIDENT_STATE, KIND, RUN_STATUS, shortName } from '../lib/format.ts';
import { useKeep, useScope } from '../lib/scope.tsx';
import type { EntityKind, EntityStatus, IncidentState, Measurement, ResolutionMethod, RiskLevel, RunStatus, Severity } from '../lib/types.ts';

export type Tone = 'ok' | 'warn' | 'crit' | 'info' | 'none';

/** Every tone has its own shape, so states stay apart without color: dot, triangle, diamond, half disc, ring. */
export const Glyph = ({ tone, label }: { tone: Tone; label?: string }) => (
  <svg viewBox="0 0 10 10" {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
    {tone === 'ok' ? <circle cx="5" cy="5" r="2.6" fill="currentColor" /> : tone === 'warn' ? <path d="M5 .6 10 9.4H0z" fill="currentColor" /> : tone === 'crit' ? <path d="M5 0 10 5 5 10 0 5z" fill="currentColor" />
      : tone === 'info' ? <><circle cx="5" cy="5" r="4" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M5 1a4 4 0 0 1 0 8z" fill="currentColor" /></> : <circle cx="5" cy="5" r="3.7" fill="none" stroke="currentColor" strokeWidth="1.5" />}
  </svg>
);
export const Status = ({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string | undefined }) => <span className={`status s-${tone}`} title={title}><Glyph tone={tone} />{children}</span>;

const HEALTH: Record<EntityStatus, [Tone, string]> = { healthy: ['ok', 'Healthy'], degraded: ['warn', 'Degraded'], critical: ['crit', 'Critical'], unreachable: ['crit', 'Unreachable'], stale: ['warn', 'Stale'], unknown: ['none', 'Unknown'], terminated: ['none', 'Ended'] };
export const Health = ({ status, detail }: { status: EntityStatus; detail?: string | null | undefined }) => <Status tone={HEALTH[status][0]} title={detail ?? undefined}>{HEALTH[status][1]}</Status>;
const RUN: Record<RunStatus, Tone> = { succeeded: 'ok', failed: 'crit', cancelled: 'none', unknown: 'none', queued: 'info', running: 'info', waiting_model: 'info', waiting_tool: 'info', retrying: 'warn' };
export const RunState = ({ status }: { status: RunStatus }) => <Status tone={RUN[status]}>{RUN_STATUS[status]}</Status>;
const SEVERITY: Record<Severity, [Tone, string]> = { critical: ['crit', 'Critical'], warning: ['warn', 'Warning'], info: ['info', 'Info'] };
export const SeverityMark = ({ severity }: { severity: Severity }) => <Status tone={SEVERITY[severity][0]}>{SEVERITY[severity][1]}</Status>;
/** Severity already carries the alarm, so the state next to it stays plain. */
export const IncidentStateMark = ({ state }: { state: IncidentState }) => <Status tone={state === 'resolved' ? 'ok' : state === 'mitigated' ? 'none' : 'info'}>{INCIDENT_STATE[state]}</Status>;
export const Risk = ({ risk }: { risk: RiskLevel }) => <Status tone={risk === 'high' ? 'crit' : risk === 'medium' ? 'warn' : 'ok'}>{risk[0]!.toUpperCase() + risk.slice(1)} risk</Status>;

const METHOD: Record<ResolutionMethod, string> = { direct: 'Reported directly', deterministic: 'Derived by exact match', heuristic: 'Candidate, not confirmed', manual: 'Set by a person' };
export const methodLabel = (m: ResolutionMethod) => METHOD[m];
export const LinkLine = ({ method, width = 28 }: { method: ResolutionMethod; width?: number }) => <svg width={width} height="8" aria-hidden><path className={`link-line ${method}`} d={`M1 4H${width - 1}`} /></svg>;
export const Certainty = ({ method, confidence }: { method: ResolutionMethod; confidence: number }) => <span className="row nowrap" style={{ display: 'inline-flex' }}><LinkLine method={method} />{METHOD[method]}, {Math.round(confidence * 100)}%</span>;
export const CertaintyLegend = () => <>{(['direct', 'deterministic', 'heuristic'] as const).map((m) => <span key={m}><LinkLine method={m} />{METHOD[m]}</span>)}</>;
export const MeasureTag = ({ measurement, simulated }: { measurement: Measurement; simulated?: boolean | undefined }) => <><span className="tag">{measurement === 'unavailable' ? 'Unavailable' : measurement[0]!.toUpperCase() + measurement.slice(1)}</span>{simulated && <span className="tag sim">Simulated</span>}</>;

/** A resource by name. It is a plain link until the resource needs attention. */
export function EntityLink({ e, withKind }: { withKind?: boolean; e: { id: string; kind: EntityKind; name: string; status?: EntityStatus | undefined } }) {
  const keep = useKeep();
  const tone = e.status ? HEALTH[e.status][0] : 'none';
  const trouble = tone === 'crit' || tone === 'warn';
  const link = <Link className={`ent ${trouble ? `s-${tone}` : ''}`} to={keep(`/infrastructure/${e.id}`)} title={`${KIND[e.kind]}: ${e.name}${e.status ? ` (${HEALTH[e.status][1].toLowerCase()})` : ''}`}>{trouble && <Glyph tone={tone} label={HEALTH[e.status!][1]} />}<span className="truncate">{shortName(e.kind, e.name)}</span></Link>;
  return withKind ? <span className="row" style={{ gap: 7, minWidth: 0 }}>{link}<span className="faint small nowrap">{KIND[e.kind]}</span></span> : link;
}
export const Time = ({ at, relative = true }: { at: string | null | undefined; relative?: boolean }) => (at ? <time dateTime={at} title={fullTime(at)} className="nowrap">{relative ? ago(at) : fullTime(at)}</time> : <span className="faint">never</span>);

export const Section = ({ title, aside, children, className }: { title: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={`section ${className ?? ''}`}><header><h2>{title}</h2>{aside}</header>{children}</section>
);
export const PageHead = ({ title, children, actions }: { title: ReactNode; children?: ReactNode; actions?: ReactNode }) => <div className="page-head"><div className="grow"><h1 className="wrap-any">{title}</h1>{children}</div>{actions && <div className="row wrap">{actions}</div>}</div>;
export const Notice = ({ tone = 'info', children }: { tone?: Tone; children: ReactNode }) => <div className={`notice s-${tone}`} role={tone === 'crit' ? 'alert' : undefined}><Glyph tone={tone} /><div className="grow">{children}</div></div>;
export const Empty = ({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) => <div className="empty"><h3>{title}</h3>{children && <p>{children}</p>}{action}</div>;
export function Figure({ label, value, note, to, bad }: { label: string; value: string | null; note?: ReactNode; to?: string; bad?: boolean }) {
  const inner = <><div className="label">{label}</div><div className={`value ${value === null ? 'na' : bad ? 'bad' : ''}`}>{value ?? 'Not available'}</div><div className="note truncate">{note}</div></>;
  return to ? <Link className="figure" to={to}>{inner}</Link> : <div className="figure">{inner}</div>;
}
export const Tabs = <T extends string>({ label, value, options, onPick }: { label: string; value: T; options: readonly (readonly [T, string])[]; onPick: (v: T) => void }) => <div className="tabs" role="group" aria-label={label}>{options.map(([v, l]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => onPick(v)}>{l}</button>)}</div>;

interface QueryLike<T> { data: T | undefined; error: Error | null; isPending: boolean; isPlaceholderData: boolean; refetch: () => unknown }
/** Loading, error and refreshing look the same everywhere. A failed refresh keeps the last good data on screen and says so. */
export function Load<T>({ q, children, height = 160 }: { q: QueryLike<T>; children: (data: T) => ReactNode; height?: number }) {
  if (q.data !== undefined) return <>{q.error && <Notice tone="warn">These numbers are from the last successful refresh. {q.error.message}</Notice>}<div className={q.isPlaceholderData ? 'refetching' : undefined} aria-busy={q.isPlaceholderData}>{children(q.data)}</div></>;
  if (q.error) return <Notice tone="crit">{q.error.message}{!(q.error instanceof ApiError && [403, 404].includes(q.error.status)) && <> <button type="button" className="btn text" onClick={() => void q.refetch()}>Try again</button></>}</Notice>;
  return <div className="skeleton" style={{ minHeight: height }} role="status"><span className="visually-hidden">Loading</span></div>;
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="btn" onClick={() => { void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1800); }); }}>{done ? 'Copied' : label}</button>;
}
export const Secret = ({ value }: { value: string }) => <div className="secret"><code>{value}</code><CopyButton text={value} /></div>;

export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => { const d = ref.current; if (!d) return; if (open && !d.open) { d.showModal?.(); d.querySelector<HTMLElement>('input:not([type=checkbox]), select, textarea')?.focus(); } if (!open && d.open) d.close(); }, [open]);
  if (!open) return null;
  return <dialog ref={ref} aria-labelledby={id} onClose={onClose} onMouseDown={(e) => { if (e.target === ref.current) onClose(); }}><div className="inner"><div className="row between"><h2 id={id}>{title}</h2><button type="button" className="btn quiet icon" aria-label="Close" onClick={onClose}><X aria-hidden /></button></div>{children}</div></dialog>;
}
export function Confirm({ open, onClose, title, action, onConfirm, busy, children }: { open: boolean; onClose: () => void; title: string; action: string; onConfirm: () => void; busy?: boolean; children: ReactNode }) {
  return <Modal open={open} onClose={onClose} title={title}><div className="muted">{children}</div><footer><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn danger" disabled={busy} onClick={onConfirm}>{action}</button></footer></Modal>;
}
export const Field = ({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) => <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
export function Toasts() {
  const { toasts, dismiss } = useScope();
  return <div className="toasts" role="status" aria-live="polite">{toasts.map((t) => <div key={t.id} className={`toast s-${t.tone}`}><span className="grow">{t.text}</span><button type="button" className="btn quiet icon" aria-label="Dismiss" onClick={() => dismiss(t.id)}><X aria-hidden /></button></div>)}</div>;
}
