import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { RunTable } from '../components/runs.tsx';
import { Empty, EntityLink, Field, Figure, Glyph, IncidentStateMark, Load, MeasureTag, Modal, Notice, PageHead, Risk, Section, SeverityMark, Tabs, Time, type Tone } from '../components/ui.tsx';
import { dateTime, duration, INCIDENT_STATE, plural, when, clock } from '../lib/format.ts';
import { useApi, useKeep, useScope, useSend } from '../lib/scope.tsx';
import type { Catalog, EntityKind, EntityStatus, EvidenceItem, Incident, IncidentDetail, Investigation, InvestigationResult, ProposedAction } from '../lib/types.ts';

export function Incidents() {
  const [params, setParams] = useSearchParams();
  const state = params.get('state') ?? 'open,acknowledged,mitigated';
  const q = useApi<Incident[]>(`/incidents?state=${state}`, { every: 20_000 });
  const keep = useKeep();
  const tabs: (readonly [string, string])[] = [['open,acknowledged,mitigated', 'In progress'], ['resolved', 'Resolved'], ['open,acknowledged,mitigated,resolved', 'All']];
  return (
    <div className="page"><PageHead title="Incidents"><p>Related alerts are grouped by the resources they share. An incident stays in the list after its alerts clear, until someone resolves it.</p></PageHead>
      <div className="stack"><Tabs label="Which incidents" value={state} options={tabs} onPick={(v) => setParams((p) => { const n = new URLSearchParams(p); n.set('state', v); return n; }, { replace: true })} />
        <Load q={q} height={300}>{(list) => list.length ? <div className="table-wrap"><table><thead><tr><th>No.</th><th>Incident</th><th>Severity</th><th>State</th><th>Resource</th><th className="num">Alerts firing</th><th>Started</th><th>Lasted</th></tr></thead><tbody>{list.map((i) => <tr key={i.id}><td className="num left">{i.number}</td><td><Link className="ent" to={keep(`/incidents/${i.id}`)}>{i.title}</Link></td><td><SeverityMark severity={i.severity} /></td><td><IncidentStateMark state={i.state} /></td><td><EntityLink e={i.primary_entity} /></td><td className="num">{i.firing} of {i.alerts}</td><td className="nowrap">{when(i.started_at)}</td><td className="nowrap">{duration(Date.parse(i.mitigated_at ?? i.resolved_at ?? new Date().toISOString()) - Date.parse(i.started_at))}{!i.mitigated_at && !i.resolved_at && ', ongoing'}</td></tr>)}</tbody></table></div> : <Empty title={state === 'resolved' ? 'No resolved incidents' : 'No incidents in progress'}>Alert rules run every 15 seconds. You can change them in <Link to={keep('/settings/alerts')}>Settings</Link>.</Empty>}</Load></div></div>
  );
}

const EVENT: Record<string, Tone> = { alert_fired: 'crit', alert_resolved: 'ok', state: 'info', investigation: 'info', action: 'warn', change_deployment: 'none', change_restart: 'warn', change_node_condition: 'warn' };

export function IncidentPage() {
  const { id = '' } = useParams();
  const q = useApi<IncidentDetail>(`/incidents/${id}`, { every: 20_000 });
  return <div className="page"><Load q={q} height={520}>{(d) => <IncidentBody d={d} />}</Load></div>;
}
function IncidentBody({ d }: { d: IncidentDetail }) {
  const { can } = useScope();
  const keep = useKeep();
  const i = d.incident;
  const [resolving, setResolving] = useState(false);
  const [note, setNote] = useState('');
  const move = useSend<{ state: string; note?: string }>('POST', `/incidents/${i.id}/state`, { done: 'Incident updated', onDone: () => setResolving(false) });
  const run = useSend<unknown, Investigation>('POST', '/investigations', { body: () => ({ subject_type: 'incident', subject_id: i.id }), done: 'Investigation finished' });
  const latest = d.investigations[0];
  const names = new Map([...d.resources.map((r) => [r.id, r] as const), ...d.alerts.map((a) => [a.entity.id, a.entity] as const)]);
  const nodes = d.resources.filter((r) => r.kind !== 'agent_run');
  return (
    <div className="stack loose">
      <PageHead title={i.title} actions={<>{can('investigations:run') && <button type="button" className={`btn ${latest ? '' : 'primary'}`} disabled={run.isPending} onClick={() => run.mutate({})}>{run.isPending ? 'Investigating' : latest ? 'Investigate again' : 'Investigate'}</button>}
        {can('incidents:write') && (i.state === 'open' || i.state === 'mitigated') && <button type="button" className="btn" disabled={move.isPending} onClick={() => move.mutate({ state: 'acknowledged' })}>Acknowledge</button>}
        {can('incidents:write') && i.state !== 'resolved' && <button type="button" className={`btn ${latest ? 'primary' : ''}`} onClick={() => setResolving(true)}>Resolve</button>}</>}>
        <div className="meta"><SeverityMark severity={i.severity} /><IncidentStateMark state={i.state} /><span>Incident {i.number}</span><span>Started {dateTime(i.started_at)}</span>{i.mitigated_at && <span>Alerts cleared {when(i.mitigated_at)}</span>}{i.resolved_at && <span>Resolved {when(i.resolved_at)}</span>}</div>
      </PageHead>
      <div className="figures">
        <Figure label="Agents affected" value={String(d.agents.length)} note={<span title={d.agents.join(', ')}>{d.agents.join(', ') || 'None seen'}</span>} />
        <Figure label="Runs that depended on it" value={String(d.runs.length)} note={`${d.runs.filter((r) => r.run.status === 'failed').length} failed, ${d.runs.filter((r) => r.run.status === 'unknown').length} without an end`} />
        <Figure label="Resources involved" value={String(nodes.length + 1)} note={i.primary_entity.name} />
        <Figure label="Alerts firing" value={String(i.firing)} bad={i.firing > 0} note={`of ${i.alerts}`} />
        <Figure label="Lasted" value={duration(Date.parse(d.window.to) - Date.parse(d.window.from))} note={INCIDENT_STATE[i.state]} />
      </div>
      {latest ? <InvestigationView v={latest} entities={names} incidentId={i.id} /> : <Section title="Investigation"><p className="muted">Not investigated yet. An investigation reads the traces, metrics, logs and links around this incident and changes nothing.</p></Section>}
      <div className="cols">
        <Section className="c5" title="Timeline"><ol className="timeline">{d.timeline.map((e, k) => { const raised = e.type === 'alert_fired' ? d.alerts.find((a) => a.summary === e.message) : undefined;
          const tone = raised && raised.severity !== 'critical' ? (raised.severity === 'warning' ? 'warn' : 'info') : EVENT[e.type] ?? 'none'; return <li key={k}><time dateTime={e.at} title={dateTime(e.at)}>{clock(e.at)}</time><span className={`dot s-${tone}`}><Glyph tone={tone} /></span><span className="wrap-any">{e.link && !e.link.startsWith('/incidents/') ? <Link to={keep(e.link)} style={{ color: 'inherit' }}>{e.message}</Link> : e.message}{e.actor && <span className="faint"> {e.actor}</span>}</span></li>; })}</ol></Section>
        <div className="c7 stack loose">
          <Section title="Alerts"><ul className="lines">{d.alerts.map((a) => <li key={a.id} className="row top"><span style={{ width: 82, flex: 'none' }}><SeverityMark severity={a.severity} /></span><span className="grow">{a.summary}<span className="faint" style={{ display: 'block' }}>{when(a.started_at)}{a.resolved_at ? ` to ${when(a.resolved_at)}` : ', firing'}{a.no_data && ', no recent data'}</span></span></li>)}</ul></Section>
          {nodes.length > 0 && <Section title="Resources that depended on it"><div className="links" style={{ gap: '8px 26px' }}>{nodes.slice(0, 30).map((n) => <EntityLink key={n.id} e={n} withKind />)}</div></Section>}
        </div>
      </div>
      <Section title="Runs that depended on it">{d.runs.length ? <><p className="small muted" style={{ maxWidth: '80ch', marginBottom: 12 }}>These runs were linked to an affected resource while the incident lasted. That does not mean each one failed or slowed down.</p><RunTable items={d.runs} first={12} impact compact /></> : <p className="muted">None were seen.</p>}</Section>
      <Modal open={resolving} onClose={() => setResolving(false)} title="Resolve incident"><form className="stack" onSubmit={(e) => { e.preventDefault(); move.mutate({ state: 'resolved', ...(note.trim() ? { note: note.trim() } : {}) }); }}>{i.firing > 0 && <Notice tone="warn">{plural(i.firing, 'alert')} still firing. A new incident opens if the condition fires again.</Notice>}<Field label="What fixed it (optional)"><textarea className="input" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></Field><footer><button type="button" className="btn" onClick={() => setResolving(false)}>Cancel</button><button type="submit" className="btn primary" disabled={move.isPending}>Resolve</button></footer></form></Modal>
    </div>
  );
}

type Names = Map<string, { id: string; name: string; kind: EntityKind; status?: EntityStatus }>;
const LEVEL = { low: 1, medium: 2, high: 3 } as const;

function Refs({ ids, by, onShow }: { ids: string[]; by: Map<string, EvidenceItem>; onShow: (e: EvidenceItem) => void }) {
  return <span className="refs">{ids.map((x) => { const e = by.get(x); return e ? <button type="button" key={x} className="ref" title={e.statement} aria-label={`Evidence ${x}: ${e.statement}`} onClick={() => onShow(e)}>{x}</button> : null; })}</span>;
}

/** Facts, hypotheses and recommendations sit in separate blocks, and every claim links to its evidence. */
export function InvestigationView({ v, entities, incidentId }: { v: Investigation; entities: Names; incidentId?: string }) {
  const [shown, setShown] = useState<EvidenceItem | null>(null);
  const keep = useKeep();
  const by = new Map(v.evidence.map((e) => [e.id, e]));
  const r: InvestigationResult = v.result;
  const refs = { by, onShow: setShown };
  return (
    <section className="stack loose">
      <Section title="Investigation" aside={<span className="faint">{v.engine.startsWith('rules-v1+') ? `Rules, worded by ${v.engine.slice(9)}` : 'Rule-based'}, run by {v.requested_by} <Time at={v.created_at} />, {plural(v.evidence.length, 'piece')} of evidence</span>}><p className="lede">{r.summary}</p></Section>
      <div className="cols">
        <div className="c7 stack loose"><Section title="Hypotheses">{r.hypotheses.length ? r.hypotheses.map((h) => <div className="hyp" key={h.rank}><p>{h.statement}</p>
          <span className="conf"><span aria-hidden>{[1, 2, 3].map((n) => <i key={n} className={n <= LEVEL[h.confidence] ? 'on' : ''} />)}</span>{h.confidence[0]!.toUpperCase() + h.confidence.slice(1)} confidence</span>
          <dl className="kv"><dt>Supported by</dt><dd><Refs {...refs} ids={h.supporting_evidence} /></dd>{h.counter_evidence.length > 0 && <><dt>Speaks against</dt><dd><Refs {...refs} ids={h.counter_evidence} /></dd></>}{h.unknowns.length > 0 && <><dt>Not known</dt><dd><ul className="stack tight">{h.unknowns.map((u) => <li key={u}>{u}</li>)}</ul></dd></>}</dl></div>) : <p className="muted">The evidence does not support a hypothesis.</p>}</Section>
        <Section title="Recommended next"><div className="stack" style={{ gap: 18 }}>
          <ul className="stack">{r.recommended_checks.map((c) => <li key={c.check}><div>{c.check}</div><div className="small muted">{c.reason}</div></li>)}</ul>
          {r.proposed_actions.map((a) => <Proposal key={a.action_id + a.target_entity_id} a={a} target={entities.get(a.target_entity_id)} incidentId={incidentId} />)}</div></Section>
        <Section title="Limits of this investigation"><ul className="stack tight muted">{r.limitations.map((l) => <li key={l}>{l}</li>)}</ul></Section>
        </div>
        <div className="c5 stack loose"><Section title="Observed facts"><ul className="lines facts">{r.observed_facts.map((f) => <li key={f.statement}><span>{f.statement}{f.timestamp && <span className="faint nowrap"> {clock(f.timestamp)}</span>}</span><Refs {...refs} ids={f.evidence_refs} /></li>)}</ul></Section>
        </div>
      </div>
      <Modal open={shown !== null} onClose={() => setShown(null)} title={shown ? `Evidence ${shown.id}` : ''}>{shown && <div className="stack"><p style={{ fontSize: 15 }}>{shown.statement}</p><dl className="kv"><dt>Type</dt><dd style={{ textTransform: 'capitalize' }}>{shown.type}</dd><dt>Time</dt><dd><Time at={shown.timestamp} relative={false} /></dd><dt>Source</dt><dd className="mono wrap-any">{shown.source}</dd><dt>Value</dt><dd><span className="row wrap" style={{ gap: 6 }}><MeasureTag measurement={shown.measurement} simulated={shown.simulated} /></span></dd>{shown.query && <><dt>Query</dt><dd className="mono small">{shown.query}</dd></>}</dl><footer><Link className="btn primary" to={keep(shown.link)} onClick={() => setShown(null)}>Open source</Link></footer></div>}</Modal>
    </section>
  );
}

function Proposal({ a, target, incidentId }: { a: ProposedAction; target: { id: string; name: string; kind: EntityKind } | undefined; incidentId?: string | undefined }) {
  const { can, ctx } = useScope();
  const cat = useApi<Catalog>('/actions/catalog');
  const [open, setOpen] = useState(false);
  const def = cat.data?.find((c) => c.id === a.action_id);
  if (!def || !target) return null;
  const denied = a.policy.outcome === 'deny';
  return (
    <div style={{ borderTop: '1px solid var(--rule)', paddingTop: 16 }} className="stack tight">
      <div className="row wrap between"><span className="strong">{def.title}</span><Risk risk={a.risk} /></div>
      <div className="row wrap"><EntityLink e={target} /></div>
      <p className="muted">{a.rationale}</p>
      <p className="small">{denied ? `${a.policy.reasons.join('. ')}.` : `Needs a decision from an ${a.policy.required_role}. The decision is recorded; Toagis XV does not carry the action out.`}</p>
      {can('actions:request') && !denied && <div><button type="button" className="btn" onClick={() => setOpen(true)}>Request approval</button></div>}
      <ActionForm open={open} onClose={() => setOpen(false)} def={def} target={target} incidentId={incidentId} readOnly={ctx.tenant.read_only_mode} />
    </div>
  );
}

function ActionForm({ open, onClose, def, target, incidentId, readOnly }: { open: boolean; onClose: () => void; def: Catalog[number]; target: { id: string; name: string }; incidentId?: string | undefined; readOnly: boolean }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [key] = useState(() => crypto.randomUUID());
  const go = useNavigate();
  const keep = useKeep();
  const send = useSend<unknown>('POST', '/actions', { done: 'Approval requested', onDone: () => { onClose(); void go(keep('/policies')); }, body: () => ({ action_id: def.id, target_entity_id: target.id, idempotency_key: key, incident_id: incidentId ?? null, params: Object.fromEntries(Object.entries(def.input_schema.properties).filter(([k]) => values[k]).map(([k, p]) => [k, p.type === 'integer' ? Number(values[k]) : values[k]])) }) });
  return <Modal open={open} onClose={onClose} title={`${def.title}: ${target.name}`}><form className="stack" onSubmit={(e) => { e.preventDefault(); send.mutate({}); }}>
    {Object.entries(def.input_schema.properties).map(([k, p]) => <Field key={k} label={k[0]!.toUpperCase() + k.slice(1)} hint={p.description}>{p.type === 'integer' ? <input className="input" type="number" required min={p.minimum} max={p.maximum} value={values[k] ?? ''} onChange={(e) => setValues({ ...values, [k]: e.target.value })} /> : <textarea className="input" required maxLength={p.maxLength} value={values[k] ?? ''} onChange={(e) => setValues({ ...values, [k]: e.target.value })} />}</Field>)}
    <dl className="kv"><dt>Preconditions</dt><dd>{def.preconditions.join('. ') || 'None'}</dd><dt>To undo</dt><dd>{def.rollback}</dd></dl>
    <Notice>Someone else has to approve this. {readOnly ? 'Read-only mode is on. ' : ''}An approval is a record for your team: carry the action out with your own tools.</Notice>
    <footer><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="submit" className="btn primary" disabled={send.isPending}>Request approval</button></footer></form></Modal>;
}

export function Investigations() {
  const q = useApi<Investigation[]>('/investigations');
  const keep = useKeep();
  return <div className="page"><PageHead title="Investigations" /><Load q={q} height={300}>{(l) => l.length ? <div className="table-wrap"><table><thead><tr><th>Leading hypothesis</th><th>Confidence</th><th>About</th><th>Run by</th><th>When</th></tr></thead><tbody>{l.map((v) => <tr key={v.id}><td style={{ minWidth: 320 }}><Link to={keep(`/investigations/${v.id}`)}>{v.result.hypotheses[0]?.statement ?? 'Not enough evidence for a hypothesis'}</Link></td><td className="nowrap" style={{ textTransform: 'capitalize' }}>{v.result.hypotheses[0]?.confidence ?? 'None'}</td><td className="nowrap"><Link to={keep(v.subject_type === 'incident' ? `/incidents/${v.subject_id}` : `/runs/${encodeURIComponent(v.subject_id)}`)}>{v.subject_type === 'incident' ? 'Incident' : 'Run'}</Link></td><td>{v.requested_by}</td><td className="nowrap"><Time at={v.created_at} /></td></tr>)}</tbody></table></div> : <Empty title="No investigations yet">Open an incident or a run and choose Investigate.</Empty>}</Load></div>;
}
export function InvestigationPage() {
  const { id = '' } = useParams();
  const keep = useKeep();
  const q = useApi<{ investigation: Investigation; entities: Record<string, { id: string; name: string; kind: EntityKind; status: EntityStatus; run_id: string | null }> }>(`/investigations/${id}`);
  return <div className="page"><Load q={q} height={420}>{({ investigation: v, entities }) => <div className="stack loose"><PageHead title={v.subject_type === 'incident' ? 'Incident investigation' : 'Run investigation'} actions={<Link className="btn" to={keep(v.subject_type === 'incident' ? `/incidents/${v.subject_id}` : `/runs/${encodeURIComponent(v.subject_id)}`)}>Open {v.subject_type}</Link>}><p>Covers {dateTime(v.window.from)} to {dateTime(v.window.to)}.</p></PageHead><InvestigationView v={v} entities={new Map(Object.entries(entities))} {...(v.subject_type === 'incident' ? { incidentId: v.subject_id } : {})} /></div>}</Load></div>;
}
