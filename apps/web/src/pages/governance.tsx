import { CircleCheck, CircleSlash, Clock, Pause, Play, RefreshCw, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Empty, EntityChip, Field, Load, Modal, Notice, PageHead, Panel, Risk, Status, Time, type Tone } from '../components/ui.tsx';
import { duration, num, plural, when } from '../lib/format.ts';
import { useApi, useKeep, useScope, useSend } from '../lib/scope.tsx';
import type { ActionRequest, AuditEvent, Catalog, Ingestion, Integration, Policy } from '../lib/types.ts';

const STATE: Record<ActionRequest['state'], [Tone, typeof Clock, string]> = { pending: ['warn', Clock, 'Waiting for a decision'], approved: ['ok', CircleCheck, 'Approved'], rejected: ['crit', CircleSlash, 'Rejected'], expired: ['none', Clock, 'Expired'], denied_by_policy: ['crit', CircleSlash, 'Blocked by policy'] };
const who = (s: string) => s.replace(/^(local|dev)\|/, '').replace(/^https?:\/\/[^|]+\|/, '');

export function Policies() {
  const { can, me } = useScope();
  const policies = useApi<{ policies: Policy[]; read_only: boolean }>('/policies');
  const requests = useApi<ActionRequest[]>('/approvals', { every: 15_000 });
  const catalog = useApi<Catalog>('/actions/catalog');
  const [open, setOpen] = useState<ActionRequest | null>(null);
  const [note, setNote] = useState('');
  const toggle = useSend<{ id: string; enabled: boolean }>('PATCH', (b) => `/policies/${b.id}`, { body: (b) => ({ enabled: b.enabled }), done: 'Policy updated' });
  const readOnly = useSend<{ enabled: boolean }>('PUT', '/settings/read-only', { done: 'Read-only mode updated' });
  const decide = useSend<{ id: string; decision: string }>('POST', (b) => `/approvals/${b.id}/decision`, { body: (b) => ({ decision: b.decision, ...(note.trim() ? { note: note.trim() } : {}) }), done: 'Decision recorded', onDone: () => { setOpen(null); setNote(''); } });
  const def = (id: string) => catalog.data?.find((c) => c.id === id);
  return (
    <div className="page"><PageHead title="Policies and approvals"><p>Every action is a typed request that passes policy first. This release records decisions and never changes your systems.</p></PageHead>
      <Panel title="Requests" flush><Load q={requests}>{(l) => l.length ? <div className="table-wrap"><table><thead><tr><th>Action</th><th>Target</th><th>Risk</th><th>State</th><th>Requested by</th><th>When</th><th><span className="visually-hidden">Open</span></th></tr></thead><tbody>{l.map((r) => { const [t, I, label] = STATE[r.state]; return <tr key={r.id}><td style={{ fontWeight: 550 }}>{r.action_title}</td><td><EntityChip e={r.target} /></td><td><Risk risk={r.risk} /></td><td><Status tone={t} icon={I}>{label}</Status></td><td>{who(r.requested_by)}</td><td className="nowrap"><Time at={r.requested_at} /></td><td className="right"><button type="button" className={`btn ${r.state === 'pending' && can('actions:decide') ? 'primary' : ''}`} onClick={() => setOpen(r)}>{r.state === 'pending' && can('actions:decide') ? 'Review' : 'Details'}</button></td></tr>; })}</tbody></table></div> : <p className="muted" style={{ padding: '0 18px 12px' }}>No requests yet. They start from an investigation.</p>}</Load></Panel>
      <div className="cols">
        <Panel className="c6" title="Policies"><Load q={policies}>{(p) => <ul>
          <li className="row top" style={{ padding: '10px 0', borderBottom: '1px solid var(--hair)' }}><div className="grow"><div style={{ fontWeight: 550 }}>Read-only mode</div><div className="small muted">Marks this organization as read-only. Turning it off does not enable execution, because this release has none.</div></div><input type="checkbox" className="switch" role="switch" aria-label="Read-only mode" checked={p.read_only} disabled={!can('settings:write') || readOnly.isPending} onChange={(e) => readOnly.mutate({ enabled: e.target.checked })} /></li>
          {p.policies.map((x) => <li key={x.id} className="row top" style={{ padding: '10px 0' }}><div className="grow"><div style={{ fontWeight: 550 }}>{x.name}</div><div className="small muted">{x.description}</div><div className="small faint">Changed <Time at={x.updated_at} /> by {x.updated_by}</div></div><input type="checkbox" className="switch" role="switch" aria-label={x.name} checked={x.enabled} disabled={!can('policies:write') || toggle.isPending} onChange={(e) => toggle.mutate({ id: x.id, enabled: e.target.checked })} /></li>)}</ul>}</Load></Panel>
        <Panel className="c6" title="Action catalog"><Load q={catalog}>{(l) => <ul>{l.map((a) => <li key={a.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--hair)' }}><div className="row between wrap"><span style={{ fontWeight: 550 }}>{a.title}</span><Risk risk={a.risk} /></div><div className="small muted">{a.description}</div><details className="query" style={{ marginTop: 4 }}><summary>Definition</summary><dl className="kv" style={{ marginTop: 8 }}><dt>ID</dt><dd className="mono">{a.id} v{a.version}</dd><dt>Targets</dt><dd>{a.allowed_target_kinds.join(', ').replace(/_/g, ' ')}</dd><dt>Inputs</dt><dd>{Object.keys(a.input_schema.properties).join(', ')}</dd><dt>Preconditions</dt><dd>{a.preconditions.join('. ') || 'None'}</dd><dt>To undo</dt><dd>{a.rollback}</dd><dt>Limit</dt><dd>{a.rate_limit}</dd></dl></details></li>)}</ul>}</Load></Panel>
      </div>
      <Modal open={open !== null} onClose={() => setOpen(null)} title={open?.action_title ?? ''}>{open && (() => { const d = def(open.action_id); const mine = open.requested_by === me.user.subject; const [t, I, label] = STATE[open.state]; return <div className="stack">
        <div className="row wrap"><Status tone={t} icon={I}>{label}</Status><Risk risk={open.risk} /></div>
        <dl className="kv"><dt>Target</dt><dd><EntityChip e={open.target} /></dd>{Object.entries(open.params).map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt style={{ textTransform: 'capitalize' }}>{k}</dt><dd>{String(v)}</dd></div>)}<dt>Requested by</dt><dd>{who(open.requested_by)}, {when(open.requested_at)}</dd>{open.state === 'pending' && <><dt>Expires</dt><dd>{when(open.expires_at)}</dd></>}<dt>Policy</dt><dd>{open.policy.reasons.join('. ')}</dd>{d && <><dt>Preconditions</dt><dd>{d.preconditions.join('. ') || 'None'}</dd><dt>Before you act</dt><dd>{d.dry_run}</dd><dt>To undo</dt><dd>{d.rollback}</dd></>}{open.decided_by && <><dt>Decided by</dt><dd>{who(open.decided_by)}, {when(open.decided_at!)}{open.decision_note && <div className="muted">{open.decision_note}</div>}</dd></>}</dl>
        {open.state === 'pending' && can('actions:decide') && (mine ? <Notice>You made this request, so someone else has to decide.</Notice> : <><Field label="Note (optional)"><textarea className="input" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></Field><Notice>Approving records the decision. AION does not carry the action out.</Notice><footer><button type="button" className="btn danger" disabled={decide.isPending} onClick={() => decide.mutate({ id: open.id, decision: 'reject' })}>Reject</button><button type="button" className="btn primary" disabled={decide.isPending} onClick={() => decide.mutate({ id: open.id, decision: 'approve' })}>Approve</button></footer></>)}
      </div>; })()}</Modal>
    </div>
  );
}

export function Integrations() {
  const q = useApi<{ ingestion: Ingestion; items: Integration[] }>('/integrations', { every: 15_000 });
  const { can } = useScope();
  const keep = useKeep();
  const sync = useSend<{ id: string }, { ok: boolean }>('POST', (b) => `/integrations/${encodeURIComponent(b.id)}/sync`, { body: () => undefined, done: 'Collection finished' });
  const toggle = useSend<{ id: string; enabled: boolean }>('PATCH', (b) => `/integrations/${encodeURIComponent(b.id)}`, { body: (b) => ({ enabled: b.enabled }), done: 'Source updated' });
  const manage = can('integrations:manage');
  return (
    <div className="page"><PageHead title="Integrations" actions={manage && <Link className="btn primary" to={keep('/settings/connections')}>Add a connection</Link>}><p>All collection is read-only.</p></PageHead>
      <Load q={q} height={420}>{({ ingestion: g, items }) => <div className="stack" style={{ gap: 22 }}>
        <Panel title={`Agent telemetry, last ${g.window_minutes} minutes`}>{g.signals.length ? <div className="table-wrap"><table><thead><tr><th>Signal</th><th className="num">Accepted</th><th className="num">Rejected</th><th className="num">Attributes removed</th><th className="num">Longest delay</th><th>Last received</th></tr></thead><tbody>{g.signals.map((s) => <tr key={s.signal}><td style={{ textTransform: 'capitalize' }}>{s.signal}</td><td className="num">{num(s.accepted)}</td><td className="num" style={s.rejected ? { color: 'var(--warning)' } : {}}>{num(s.rejected)}</td><td className="num">{num(s.attributes_dropped)}</td><td className="num">{duration(s.max_lag_ms)}</td><td><Time at={s.last_at} /></td></tr>)}</tbody></table></div> : <p className="muted">Nothing received. <Link to={keep('/start')}>Send a first run</Link></p>}
          {g.recent_rejections.length > 0 && <details className="query" style={{ marginTop: 12 }}><summary>Recent rejections</summary><ul className="stack tight" style={{ marginTop: 8 }}>{g.recent_rejections.map((r, i) => <li key={i}>{when(r.at)}: {r.reason}, {plural(r.count, 'item')}</li>)}</ul></details>}</Panel>
        {items.map((i) => { const s = i.status; const m = i.manifest; const fed = i.id === 'opentelemetry' ? g.signals.length > 0 : i.configured; return <Panel key={i.id} title={<span className="row wrap">{m.title}{i.id !== m.type && i.manageable && i.id.includes(':') && <span className="muted" style={{ fontWeight: 400 }}>{i.id.split(':')[1]}</span>}{i.simulated && <span className="tag sim">Simulated</span>}</span>}
          aside={<span className="row wrap">{s ? !s.enabled ? <Status tone="none" icon={Pause}>Paused</Status> : s.last_error ? <Status tone="crit" icon={CircleSlash}>Failing</Status> : <Status tone="ok" icon={CircleCheck}>Collecting</Status> : fed ? <Status tone="ok" icon={CircleCheck}>{i.id === 'opentelemetry' ? 'Receiving' : 'Connected'}</Status> : <Status tone="none" icon={CircleSlash}>{i.id === 'opentelemetry' ? 'Nothing received' : 'Not connected'}</Status>}
            {i.manageable && manage && <><button type="button" className="btn" disabled={sync.isPending} onClick={() => sync.mutate({ id: i.id })}><RefreshCw aria-hidden />Collect now</button>{s && <button type="button" className="btn" onClick={() => toggle.mutate({ id: i.id, enabled: !s.enabled })}>{s.enabled ? <Pause aria-hidden /> : <Play aria-hidden />}{s.enabled ? 'Pause' : 'Resume'}</button>}</>}</span>}>
          <div className="stack">{s?.last_error && <Notice tone="crit">{s.last_error}. Last worked <Time at={s.last_success_at} />.</Notice>}
            {s && <p className="small muted">Last collected <Time at={s.last_success_at} />{s.last_duration_ms !== null && ` in ${duration(s.last_duration_ms)}`}: {plural(s.entities ?? 0, 'resource')}, {plural(s.edges ?? 0, 'link')}{s.unresolved ? `, ${plural(s.unresolved, 'link')} could not be resolved` : ''}.</p>}
            <dl className="kv"><dt>Collects</dt><dd>{m.data_collected.join('. ')}</dd><dt>Works with</dt><dd>{m.supported}</dd></dl>
            <details className="query"><summary>Permissions and limits</summary><dl className="kv" style={{ marginTop: 8 }}><dt>Permissions</dt><dd>{m.required_permissions.join('. ')}</dd><dt>If it fails</dt><dd>{m.retry}</dd><dt>Limits</dt><dd><ul className="stack tight">{m.limitations.map((l) => <li key={l}>{l}</li>)}</ul></dd></dl></details></div></Panel>; })}
      </div>}</Load></div>
  );
}

export function Audit() {
  const [before, setBefore] = useState<number[]>([]);
  const cur = before.at(-1);
  const q = useApi<AuditEvent[]>(`/audit?limit=50${cur ? `&before=${cur}` : ''}`);
  const [check, setCheck] = useState(false);
  const v = useApi<{ valid: boolean; events: number; broken_at: number | null }>(check ? '/audit/verify' : null);
  return (
    <div className="page"><PageHead title="Audit log" actions={<button type="button" className="btn" onClick={() => setCheck(true)}><ShieldCheck aria-hidden />Verify log</button>}><p>Append-only. Each entry contains a hash of the one before it, so a change or a gap can be detected.</p></PageHead>
      {check && v.data && (v.data.valid ? <Notice tone="ok">All {num(v.data.events)} entries are intact.</Notice> : <Notice tone="crit">The log does not match from entry {v.data.broken_at} on. Someone changed it directly in the database.</Notice>)}
      <Load q={q} height={420}>{(l) => l.length ? <><section className="panel"><div className="table-wrap"><table><thead><tr><th>#</th><th>Time</th><th>Who</th><th>Action</th><th>Target</th><th>Result</th><th>Details</th></tr></thead><tbody>{l.map((e) => <tr key={e.seq}><td className="num" style={{ textAlign: 'left' }}>{e.seq}</td><td className="nowrap">{when(e.at)}</td><td>{who(e.actor)}</td><td className="mono nowrap">{e.action}</td><td className="mono small wrap-any" style={{ maxWidth: 260 }}>{who(e.target)}</td><td><Status tone={e.outcome === 'success' ? 'ok' : e.outcome === 'denied' ? 'warn' : 'crit'} icon={e.outcome === 'success' ? CircleCheck : CircleSlash}>{e.outcome[0]!.toUpperCase() + e.outcome.slice(1)}</Status></td><td className="mono tiny muted wrap-any" style={{ maxWidth: 360 }}>{Object.keys(e.detail).length ? JSON.stringify(e.detail) : ''}</td></tr>)}</tbody></table></div></section><div className="row" style={{ marginTop: 12 }}><button type="button" className="btn" disabled={!before.length} onClick={() => setBefore((b) => b.slice(0, -1))}>Newer</button><button type="button" className="btn" disabled={l.length < 50} onClick={() => setBefore((b) => [...b, l.at(-1)!.seq])}>Older</button></div></> : <Empty title="Nothing recorded yet" />}</Load></div>
  );
}
