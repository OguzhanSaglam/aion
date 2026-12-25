import {
  AlertOctagon, AlertTriangle, Bot, Box, BrainCircuit, Check, CircleCheck, CircleDashed, CircleHelp, CircleSlash, Clock, Copy, Cpu, Database, Hammer, HardDrive, Info, Layers, LoaderCircle, type LucideIcon, Microchip, Network, Plug, Server, Siren, Workflow, X, Zap,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../lib/api.ts';
import { ago, fullTime, INCIDENT_STATE, KIND, RUN_STATUS, shortName } from '../lib/format.ts';
import { useKeep, useScope } from '../lib/scope.tsx';
import type { EntityKind, EntityStatus, IncidentState, Measurement, ResolutionMethod, RiskLevel, RunStatus, Severity } from '../lib/types.ts';

export type Tone = 'ok' | 'warn' | 'crit' | 'info' | 'none';
const KIND_ICON: Partial<Record<EntityKind, LucideIcon>> = { agent: Bot, agent_run: Workflow, model_endpoint: BrainCircuit, inference_server: BrainCircuit, tool: Hammer, mcp_server: Plug, host: Server, node: Server, kubernetes_cluster: Network, namespace: Layers, workload: Layers, pod: Box, gpu_device: Microchip, database: Database, cache: Zap, volume: HardDrive, process: Cpu };
export const KindIcon = ({ kind }: { kind: EntityKind }) => { const I = KIND_ICON[kind] ?? Box; return <I aria-hidden />; };

/** Every state has its own shape and word; color only repeats them. */
export const Status = ({ tone, icon: I, children, title }: { tone: Tone; icon: LucideIcon; children: ReactNode; title?: string | undefined }) => <span className={`status s-${tone}`} title={title}><I aria-hidden />{children}</span>;
const HEALTH: Record<EntityStatus, [Tone, LucideIcon, string]> = { healthy: ['ok', CircleCheck, 'Healthy'], degraded: ['warn', AlertTriangle, 'Degraded'], critical: ['crit', AlertOctagon, 'Critical'], unreachable: ['crit', CircleSlash, 'Unreachable'], stale: ['warn', Clock, 'Stale'], unknown: ['none', CircleHelp, 'Unknown'], terminated: ['none', X, 'Ended'] };
export const Health = ({ status, detail }: { status: EntityStatus; detail?: string | null | undefined }) => { const [t, i, l] = HEALTH[status]; return <Status tone={t} icon={i} title={detail ?? undefined}>{l}</Status>; };
export const healthTone = (s: EntityStatus) => HEALTH[s][0];
const RUN: Record<RunStatus, [Tone, LucideIcon]> = { succeeded: ['ok', CircleCheck], failed: ['crit', AlertOctagon], cancelled: ['none', CircleSlash], unknown: ['none', CircleHelp], queued: ['info', Clock], running: ['info', LoaderCircle], waiting_model: ['info', Clock], waiting_tool: ['info', Clock], retrying: ['warn', AlertTriangle] };
export const RunState = ({ status }: { status: RunStatus }) => <Status tone={RUN[status][0]} icon={RUN[status][1]}>{RUN_STATUS[status]}</Status>;
const SEV: Record<Severity, [Tone, LucideIcon, string]> = { critical: ['crit', AlertOctagon, 'Critical'], warning: ['warn', AlertTriangle, 'Warning'], info: ['info', Info, 'Info'] };
export const SeverityMark = ({ severity }: { severity: Severity }) => { const [t, i, l] = SEV[severity]; return <Status tone={t} icon={i}>{l}</Status>; };
export const IncidentStateMark = ({ state }: { state: IncidentState }) => { const m: Record<IncidentState, [Tone, LucideIcon]> = { open: ['crit', Siren], acknowledged: ['warn', Clock], mitigated: ['info', CircleDashed], resolved: ['ok', CircleCheck] }; return <Status tone={m[state][0]} icon={m[state][1]}>{INCIDENT_STATE[state]}</Status>; };
export const Risk = ({ risk }: { risk: RiskLevel }) => <Status tone={risk === 'high' ? 'crit' : risk === 'medium' ? 'warn' : 'ok'} icon={risk === 'low' ? CircleCheck : AlertTriangle}>{risk[0]!.toUpperCase() + risk.slice(1)} risk</Status>;

const METHOD: Record<ResolutionMethod, string> = { direct: 'Reported directly', deterministic: 'Derived by exact match', heuristic: 'Candidate, not confirmed', manual: 'Set by a person' };
export const methodLabel = (m: ResolutionMethod) => METHOD[m];
export const Certainty = ({ method, confidence }: { method: ResolutionMethod; confidence: number }) => (
  <span className="row" style={{ gap: 8, display: 'inline-flex' }}><svg width="30" height="8" aria-hidden><path className={`link-line ${method}`} d="M2 4h26" /></svg><span className="small">{METHOD[method]}, {Math.round(confidence * 100)}%</span></span>
);
export const CertaintyLegend = () => (
  <>{(['direct', 'deterministic', 'heuristic'] as const).map((m) => <span key={m}><svg width="28" height="8" aria-hidden><path className={`link-line ${m}`} d="M2 4h24" /></svg>{METHOD[m]}</span>)}</>
);
export const MeasureTag = ({ measurement, simulated }: { measurement: Measurement; simulated?: boolean | undefined }) => <><span className="tag">{measurement === 'unavailable' ? 'Unavailable' : measurement[0]!.toUpperCase() + measurement.slice(1)}</span>{simulated && <span className="tag sim">Simulated</span>}</>;

export function EntityChip({ e, tone, withKind }: { withKind?: boolean; e: { id: string; kind: EntityKind; name: string; status?: EntityStatus | undefined }; tone?: Tone | undefined }) {
  const keep = useKeep();
  const t = tone ?? (e.status && ['critical', 'unreachable', 'degraded', 'stale'].includes(e.status) ? healthTone(e.status) : undefined);
  return <Link className={`chip ${t && t !== 'ok' && t !== 'none' ? `s-${t}` : ''}`} to={keep(`/infrastructure/${e.id}`)} title={`${KIND[e.kind]}: ${e.name}${e.status ? ` (${HEALTH[e.status][2].toLowerCase()})` : ''}`}><KindIcon kind={e.kind} /><span className="truncate">{shortName(e.kind, e.name)}</span>{withKind && <span className="faint tiny nowrap">{KIND[e.kind]}</span>}</Link>;
}
export const Time = ({ at, relative = true }: { at: string | null | undefined; relative?: boolean }) => (at ? <time dateTime={at} title={fullTime(at)} className="nowrap">{relative ? ago(at) : fullTime(at)}</time> : <span className="faint">never</span>);

export const Panel = ({ title, aside, children, flush, className }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; flush?: boolean; className?: string }) => (
  <section className={`panel ${className ?? ''}`}>{(title || aside) && <header>{title ? <h2>{title}</h2> : <span />}{aside}</header>}<div className={`body ${flush ? 'flush' : ''}`}>{children}</div></section>
);
export const PageHead = ({ title, children, actions }: { title: ReactNode; children?: ReactNode; actions?: ReactNode }) => <div className="page-head"><div className="grow"><h1>{title}</h1>{children}</div>{actions && <div className="row wrap">{actions}</div>}</div>;
export const Notice = ({ tone = 'info', children }: { tone?: Tone; children: ReactNode }) => { const I = tone === 'crit' ? AlertOctagon : tone === 'warn' ? AlertTriangle : tone === 'ok' ? CircleCheck : Info; return <div className={`notice s-${tone}`} role={tone === 'crit' ? 'alert' : undefined}><I aria-hidden /><div className="grow">{children}</div></div>; };
export const Empty = ({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) => <div className="empty"><h3>{title}</h3>{children && <p>{children}</p>}{action}</div>;

interface QueryLike<T> { data: T | undefined; error: Error | null; isPending: boolean; isPlaceholderData: boolean; refetch: () => unknown }
/** Loading, error and refreshing look the same everywhere. A failed refresh keeps the last good data on screen and says so. */
export function Load<T>({ q, children, height = 160 }: { q: QueryLike<T>; children: (data: T) => ReactNode; height?: number }) {
  if (q.data !== undefined) return <>{q.error && <Notice tone="warn">These numbers are from the last successful refresh. {q.error.message}</Notice>}<div className={q.isPlaceholderData ? 'refetching' : undefined} aria-busy={q.isPlaceholderData}>{children(q.data)}</div></>;
  if (q.error) return <Notice tone="crit">{q.error.message}{!(q.error instanceof ApiError && [403, 404].includes(q.error.status)) && <> <button type="button" className="btn quiet" onClick={() => void q.refetch()}>Try again</button></>}</Notice>;
  return <div className="skeleton" style={{ minHeight: height }} role="status"><span className="visually-hidden">Loading</span></div>;
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="btn" onClick={() => { void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1800); }); }}>{done ? <Check aria-hidden /> : <Copy aria-hidden />}{done ? 'Copied' : label}</button>;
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
  return <div className="toasts" role="status" aria-live="polite">{toasts.map((t) => <div key={t.id} className={`toast s-${t.tone}`}>{t.tone === 'ok' ? <CircleCheck aria-hidden /> : <AlertOctagon aria-hidden />}<span className="grow">{t.text}</span><button type="button" className="btn quiet icon" style={{ minHeight: 22, width: 22 }} aria-label="Dismiss" onClick={() => dismiss(t.id)}><X aria-hidden /></button></div>)}</div>;
}
