import { Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link, useParams } from 'react-router';
import { Confirm, Empty, Field, Load, Modal, Notice, PageHead, Panel, Secret, Status, Time } from '../components/ui.tsx';
import { request } from '../lib/api.ts';
import { when } from '../lib/format.ts';
import { useApi, useKeep, useScope, useSend } from '../lib/scope.tsx';
import type { AlertRule, Channel, Connection, IngestToken, Invite, Member, Permission, Role, Severity } from '../lib/types.ts';
import { CircleCheck, CircleSlash, Clock } from 'lucide-react';

export const ROLE_TEXT: Record<Role, string> = { viewer: 'Sees runs, resources and incidents', developer: 'Viewer, and can investigate', operator: 'Developer, and handles incidents and requests actions', approver: 'Viewer, and decides on requested actions', admin: 'Manages members, connections, rules and policies', auditor: 'Reads the audit log only' };
const TABS: [string, string, Permission | null][] = [['organization', 'Organization', 'settings:write'], ['members', 'Members', 'settings:write'], ['projects', 'Projects and tokens', 'integrations:manage'], ['connections', 'Connections', 'integrations:manage'], ['alerts', 'Alert rules', null], ['notifications', 'Notifications', 'settings:write'], ['pricing', 'Model prices', 'settings:write'], ['account', 'Your account', null]];

export function Settings() {
  const { tab = '' } = useParams();
  const { can } = useScope();
  const keep = useKeep();
  const tabs = TABS.filter(([, , p]) => !p || can(p));
  const current = tabs.find((t) => t[0] === tab) ?? tabs[0]!;
  const View = { organization: Organization, members: Members, projects: Projects, connections: Connections, alerts: Alerts, notifications: Notifications, pricing: Pricing, account: Account }[current[0]]!;
  return <div className="page"><PageHead title="Settings" /><nav className="seg" aria-label="Settings" style={{ overflowX: 'auto', width: 'max-content', maxWidth: '100%' }}>{tabs.map(([id, label]) => <Link key={id} to={keep(`/settings/${id}`)} aria-current={current[0] === id ? 'page' : undefined}>{label}</Link>)}</nav><View /></div>;
}
const submit = (fn: (f: FormData) => void) => (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); fn(new FormData(e.currentTarget)); };
const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();

function Organization() {
  const { ctx } = useScope();
  const save = useSend<object>('PATCH', '/settings/organization', { done: 'Organization saved' });
  return <Panel title="Organization" className="narrow"><form className="stack" style={{ maxWidth: 460 }} onSubmit={submit((f) => save.mutate({ name: text(f, 'name'), span_retention_days: Number(f.get('spans')), entity_retention_days: Number(f.get('entities')) }))}>
    <Field label="Name"><input className="input" name="name" required maxLength={100} defaultValue={ctx.tenant.name} /></Field>
    <Field label="Keep run steps and logs for (days)" hint="Older steps and logs are deleted every hour."><input className="input" name="spans" type="number" min={1} max={365} required defaultValue={ctx.tenant.span_retention_days} /></Field>
    <Field label="Keep runs and ended resources for (days)" hint="Anything an incident or approval refers to is kept. The audit log is never deleted."><input className="input" name="entities" type="number" min={1} max={730} required defaultValue={ctx.tenant.entity_retention_days} /></Field>
    <div><button type="submit" className="btn primary" disabled={save.isPending}>Save changes</button></div></form></Panel>;
}

function Members() {
  const { ctx, me } = useScope();
  const q = useApi<{ members: Member[]; invites: Invite[] }>('/settings/members');
  const [adding, setAdding] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [edit, setEdit] = useState<Member | null>(null);
  const invite = useSend<object, { link: string }>('POST', '/settings/invites', { onDone: (r) => { setAdding(false); setLink(r.link); } });
  const revoke = useSend<{ id: string }>('DELETE', (b) => `/settings/invites/${b.id}`, { body: () => undefined, done: 'Invitation withdrawn' });
  const pname = (id: string | null) => (id ? ctx.projects.find((p) => p.id === id)?.name ?? id : 'All projects');
  return <div className="stack" style={{ gap: 22 }}>
    <Panel title="Members" flush aside={<button type="button" className="btn primary" onClick={() => setAdding(true)}><Plus aria-hidden />Invite someone</button>}><Load q={q}>{(d) => <div className="table-wrap"><table><thead><tr><th>Name</th><th>Roles</th><th>Last sign-in</th><th><span className="visually-hidden">Edit</span></th></tr></thead><tbody>{d.members.map((m) => <tr key={m.id}><td><span style={{ fontWeight: 550 }}>{m.name}</span><div className="sub">{m.email}</div></td><td>{m.grants.map((g) => <div key={g.role + g.project_id}><span style={{ textTransform: 'capitalize' }}>{g.role}</span> <span className="faint small">{pname(g.project_id)}</span></div>)}</td><td><Time at={m.last_login_at} /></td><td className="right"><button type="button" className="btn" onClick={() => setEdit(m)}>Edit roles</button></td></tr>)}</tbody></table></div>}</Load></Panel>
    {q.data && q.data.invites.length > 0 && <Panel title="Open invitations" flush><div className="table-wrap"><table><thead><tr><th>Email</th><th>Role</th><th>Expires</th><th><span className="visually-hidden">Withdraw</span></th></tr></thead><tbody>{q.data.invites.map((i) => <tr key={i.id}><td>{i.email}</td><td><span style={{ textTransform: 'capitalize' }}>{i.role}</span> <span className="faint small">{pname(i.project_id)}</span></td><td>{when(i.expires_at)}</td><td className="right"><button type="button" className="btn danger" onClick={() => revoke.mutate({ id: i.id })}>Withdraw</button></td></tr>)}</tbody></table></div></Panel>}
    <Modal open={adding} onClose={() => setAdding(false)} title="Invite someone"><form className="stack" onSubmit={submit((f) => invite.mutate({ email: text(f, 'email'), role: text(f, 'role'), project_id: text(f, 'project') || null }))}><Field label="Email"><input className="input" type="email" name="email" required /></Field><RolePick /><footer><button type="button" className="btn" onClick={() => setAdding(false)}>Cancel</button><button type="submit" className="btn primary" disabled={invite.isPending}>Create invitation link</button></footer></form></Modal>
    <Modal open={link !== null} onClose={() => setLink(null)} title="Send this link">{link && <><p className="muted">AION does not send email. Pass this link on yourself. It works once, for that email address, for 7 days, and is not shown again.</p><Secret value={link} /><footer><button type="button" className="btn primary" onClick={() => setLink(null)}>Done</button></footer></>}</Modal>
    {edit && <EditMember m={edit} self={edit.name === me.user.name} onClose={() => setEdit(null)} />}
  </div>;
}
function RolePick() {
  const { ctx } = useScope();
  const [role, setRole] = useState<Role>('viewer');
  return <><Field label="Role" hint={ROLE_TEXT[role]}><select className="select" name="role" value={role} onChange={(e) => setRole(e.target.value as Role)}>{(Object.keys(ROLE_TEXT) as Role[]).map((r) => <option key={r} value={r}>{r[0]!.toUpperCase() + r.slice(1)}</option>)}</select></Field><Field label="Projects" hint="Someone limited to a project still sees shared infrastructure."><select className="select" name="project"><option value="">All projects</option>{ctx.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field></>;
}
function EditMember({ m, self, onClose }: { m: Member; self: boolean; onClose: () => void }) {
  const { ctx } = useScope();
  const [g, setG] = useState(m.grants);
  const [removing, setRemoving] = useState(false);
  const save = useSend<object>('PUT', `/settings/members/${m.id}`, { done: 'Member updated', onDone: onClose });
  if (removing) return <Confirm open onClose={() => setRemoving(false)} title={`Remove ${m.name}?`} action="Remove member" busy={save.isPending} onConfirm={() => save.mutate({ grants: [] })}>They lose access to this organization immediately.</Confirm>;
  return <Modal open onClose={onClose} title={`Roles of ${m.name}`}>
    <ul className="stack">{g.map((x, i) => <li key={i} className="row"><select className="select" aria-label="Role" value={x.role} onChange={(e) => setG(g.map((y, k) => (k === i ? { ...y, role: e.target.value as Role } : y)))}>{(Object.keys(ROLE_TEXT) as Role[]).map((r) => <option key={r} value={r}>{r[0]!.toUpperCase() + r.slice(1)}</option>)}</select><select className="select" aria-label="Projects" value={x.project_id ?? ''} onChange={(e) => setG(g.map((y, k) => (k === i ? { ...y, project_id: e.target.value || null } : y)))}><option value="">All projects</option>{ctx.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select><button type="button" className="btn icon" aria-label="Remove this role" disabled={g.length === 1} onClick={() => setG(g.filter((_, k) => k !== i))}><Trash2 aria-hidden /></button></li>)}</ul>
    <div><button type="button" className="btn" onClick={() => setG([...g, { role: 'viewer', project_id: null }])}><Plus aria-hidden />Add role</button></div>
    <footer style={{ justifyContent: 'space-between' }}><button type="button" className="btn danger" disabled={self} title={self ? 'Ask another admin to remove you' : undefined} onClick={() => setRemoving(true)}>Remove member</button><span className="row"><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={save.isPending} onClick={() => save.mutate({ grants: g })}>Save roles</button></span></footer></Modal>;
}

function Projects() {
  const { ctx, can } = useScope();
  const tokens = useApi<IngestToken[]>('/ingest-tokens');
  const [modal, setModal] = useState<'project' | 'token' | null>(null);
  const [envFor, setEnvFor] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [gone, setGone] = useState<IngestToken | null>(null);
  const project = useSend<object>('POST', '/settings/projects', { done: 'Project created', onDone: () => setModal(null) });
  const env = useSend<{ name: string }>('POST', () => `/settings/projects/${envFor}/environments`, { done: 'Environment created', onDone: () => setEnvFor(null) });
  const token = useSend<object, { token: string }>('POST', '/ingest-tokens', { onDone: (r) => { setModal(null); setSecret(r.token); } });
  const revoke = useSend<{ id: string }>('DELETE', (b) => `/ingest-tokens/${b.id}`, { body: () => undefined, done: 'Token revoked', onDone: () => setGone(null) });
  const envName = (id: string) => { const e = ctx.environments.find((x) => x.id === id); return e ? `${ctx.projects.find((p) => p.id === e.project_id)?.name}, ${e.name}` : id; };
  return <div className="stack" style={{ gap: 22 }}>
    <Panel title="Ingest tokens" flush aside={<button type="button" className="btn primary" onClick={() => setModal('token')}><Plus aria-hidden />Create token</button>}><p className="muted" style={{ padding: '0 18px 6px', maxWidth: '75ch' }}>Agents and collectors send telemetry with a token. The token decides the project and environment, whatever the telemetry says.</p><Load q={tokens}>{(l) => l.length ? <div className="table-wrap"><table><thead><tr><th>Name</th><th>Project and environment</th><th>Created</th><th>State</th><th><span className="visually-hidden">Revoke</span></th></tr></thead><tbody>{l.map((t) => <tr key={t.id}><td style={{ fontWeight: 550 }}>{t.name}</td><td>{envName(t.environment_id)}</td><td>{when(t.created_at)}</td><td>{t.revoked_at ? <Status tone="none" icon={CircleSlash}>Revoked</Status> : <Status tone="ok" icon={CircleCheck}>Active</Status>}</td><td className="right">{!t.revoked_at && <button type="button" className="btn danger" onClick={() => setGone(t)}>Revoke</button>}</td></tr>)}</tbody></table></div> : <p className="muted" style={{ padding: '6px 18px 12px' }}>No tokens yet.</p>}</Load></Panel>
    <Panel title="Projects" aside={can('settings:write') && <button type="button" className="btn" onClick={() => setModal('project')}><Plus aria-hidden />Create project</button>}><ul>{ctx.projects.map((p) => <li key={p.id} className="row between wrap" style={{ padding: '9px 0', borderBottom: '1px solid var(--hair)' }}><div><span style={{ fontWeight: 550 }}>{p.name}</span><div className="small muted">{ctx.environments.filter((e) => e.project_id === p.id).map((e) => e.name).join(', ')}</div></div>{can('settings:write') && <button type="button" className="btn" onClick={() => setEnvFor(p.id)}>Add environment</button>}</li>)}</ul></Panel>
    <Modal open={modal === 'project'} onClose={() => setModal(null)} title="Create project"><form className="stack" onSubmit={submit((f) => project.mutate({ name: text(f, 'name'), environment: text(f, 'env') }))}><Field label="Project name"><input className="input" name="name" required maxLength={100} /></Field><Field label="First environment"><input className="input" name="env" required maxLength={100} defaultValue="production" /></Field><footer><button type="submit" className="btn primary" disabled={project.isPending}>Create project</button></footer></form></Modal>
    <Modal open={envFor !== null} onClose={() => setEnvFor(null)} title="Add environment"><form className="stack" onSubmit={submit((f) => env.mutate({ name: text(f, 'name') }))}><Field label="Environment name"><input className="input" name="name" required maxLength={100} placeholder="staging" /></Field><footer><button type="submit" className="btn primary" disabled={env.isPending}>Add environment</button></footer></form></Modal>
    <Modal open={modal === 'token'} onClose={() => setModal(null)} title="Create token"><form className="stack" onSubmit={submit((f) => { const e = ctx.environments.find((x) => x.id === f.get('env'))!; token.mutate({ name: text(f, 'name'), project_id: e.project_id, environment_id: e.id }); })}><Field label="Name" hint="Where this token will be used."><input className="input" name="name" required maxLength={80} placeholder="Collector in cluster A" /></Field><Field label="Project and environment"><select className="select" name="env">{ctx.environments.map((e) => <option key={e.id} value={e.id}>{envName(e.id)}</option>)}</select></Field><footer><button type="submit" className="btn primary" disabled={token.isPending}>Create token</button></footer></form></Modal>
    <Modal open={secret !== null} onClose={() => setSecret(null)} title="Copy your token">{secret && <><p className="muted">Store it now. AION keeps only a fingerprint and cannot show it again.</p><Secret value={secret} /><footer><button type="button" className="btn primary" onClick={() => setSecret(null)}>Done</button></footer></>}</Modal>
    <Confirm open={gone !== null} onClose={() => setGone(null)} title={`Revoke ${gone?.name}?`} action="Revoke token" busy={revoke.isPending} onConfirm={() => gone && revoke.mutate({ id: gone.id })}>Everything that sends with this token stops being accepted right away. This cannot be undone.</Confirm>
  </div>;
}

export function Connections() {
  const q = useApi<{ managed_by_file: boolean; items: Connection[] }>('/connections');
  const [type, setType] = useState<'prometheus' | 'kubernetes' | null>(null);
  const [edit, setEdit] = useState<Connection | null>(null);
  const [gone, setGone] = useState<Connection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = () => { setType(null); setEdit(null); setError(null); };
  const save = useSend<object, { ok: boolean; error: string | null }>('PUT', '/connections', { onDone: (r) => { if (r.ok) close(); else setError(r.error); } });
  const del = useSend<{ id: string }>('DELETE', (b) => `/connections/${encodeURIComponent(b.id)}`, { body: () => undefined, done: 'Connection removed', onDone: () => setGone(null) });
  const kind = edit?.type ?? type;
  return <Load q={q}>{(d) => <div className="stack" style={{ gap: 22 }}>
    {d.managed_by_file && <Notice>Connections for this organization come from a configuration file on the server and cannot be changed here.</Notice>}
    <Panel title="Connections" flush aside={!d.managed_by_file && <span className="row wrap"><button type="button" className="btn" onClick={() => setType('kubernetes')}><Plus aria-hidden />Kubernetes</button>{!d.items.some((c) => c.type === 'prometheus') && <button type="button" className="btn" onClick={() => setType('prometheus')}><Plus aria-hidden />Prometheus</button>}</span>}>{d.items.length ? <div className="table-wrap"><table><thead><tr><th>Source</th><th>Address</th><th>Token</th><th>Changed</th><th><span className="visually-hidden">Actions</span></th></tr></thead><tbody>{d.items.map((c) => <tr key={c.id}><td style={{ fontWeight: 550 }}>{c.type === 'prometheus' ? 'Prometheus' : `Kubernetes, ${c.config.cluster}`}</td><td className="mono small wrap-any">{c.config.url}</td><td>{c.has_token ? 'Stored, encrypted' : <span className="faint">None</span>}</td><td className="nowrap"><Time at={c.updated_at} /></td><td className="right nowrap"><button type="button" className="btn" onClick={() => setEdit(c)}>Edit</button> <button type="button" className="btn danger" onClick={() => setGone(c)}>Remove</button></td></tr>)}</tbody></table></div> : <Empty title="No connections yet">Connect Kubernetes to see where agents run, and Prometheus to see metrics. Both are read-only.</Empty>}</Panel>
    <Modal open={kind !== null && kind !== undefined} onClose={close} title={kind === 'prometheus' ? 'Prometheus' : 'Kubernetes'}>{kind && <form className="stack" onSubmit={submit((f) => { setError(null); save.mutate({ type: kind, token: text(f, 'token') || null, config: { url: text(f, 'url'), ...(text(f, 'cluster') ? { cluster: text(f, 'cluster') } : {}), ...(text(f, 'ca') ? { ca: text(f, 'ca') } : {}), ...(kind === 'prometheus' ? { linux: f.has('linux'), nvidia_gpu: f.has('gpu'), ...(text(f, 'org') ? { org_id: text(f, 'org') } : {}) } : {}) } }); })}>
      <Field label={kind === 'prometheus' ? 'Server address' : 'API server address'} hint="It has to be reachable from the AION server."><input className="input" name="url" type="url" required defaultValue={edit?.config.url} placeholder={kind === 'prometheus' ? 'http://prometheus.monitoring.svc:9090' : 'https://kubernetes.default.svc'} /></Field>
      <Field label="Cluster name" hint={kind === 'prometheus' ? 'The cluster these hosts and GPUs belong to. Use the same name as in the Kubernetes connection.' : 'Any short name, such as prod-eu.'}><input className="input" name="cluster" required={kind === 'kubernetes'} readOnly={kind === 'kubernetes' && edit !== null} maxLength={63} defaultValue={edit?.config.cluster} /></Field>
      <Field label="Bearer token" hint={edit?.has_token ? 'Leave empty to keep the stored token. Changing the address removes it.' : kind === 'kubernetes' ? 'From a service account that can only list. The install guide has the manifest.' : 'Only if your server asks for one.'}><input className="input" name="token" type="password" autoComplete="off" /></Field>
      {kind === 'kubernetes' && <Field label="Cluster certificate (optional)" hint="The ca.crt of the service account, in PEM format. Needed when the API server has its own certificate authority, which is usual."><textarea className="input mono" name="ca" rows={3} defaultValue={edit?.config.ca} placeholder="-----BEGIN CERTIFICATE-----" /></Field>}
      {kind === 'prometheus' && <><Field label="Tenant header (optional)" hint="Sent as X-Scope-OrgID, for Mimir, Cortex or Thanos setups that need it."><input className="input" name="org" defaultValue={edit?.config.org_id} /></Field><label className="check"><input type="checkbox" name="linux" defaultChecked={edit?.config.linux ?? true} /><span>Read hosts from node_exporter</span></label><label className="check"><input type="checkbox" name="gpu" defaultChecked={edit?.config.nvidia_gpu ?? false} /><span>Read NVIDIA GPUs from the DCGM exporter</span></label></>}
      {error && <Notice tone="crit">Saved, but the first collection failed: {error}</Notice>}
      <footer><button type="button" className="btn" onClick={close}>{error ? 'Close' : 'Cancel'}</button><button type="submit" className="btn primary" disabled={save.isPending}>{save.isPending ? 'Testing connection' : 'Save and test'}</button></footer></form>}</Modal>
    <Confirm open={gone !== null} onClose={() => setGone(null)} title="Remove this connection?" action="Remove connection" busy={del.isPending} onConfirm={() => gone && del.mutate({ id: gone.id })}>AION stops collecting from it and deletes the stored token. Resources already collected become stale.</Confirm>
  </div>}</Load>;
}

function Alerts() {
  const { can } = useScope();
  const q = useApi<AlertRule[]>('/alert-rules');
  const [edit, setEdit] = useState<AlertRule | null>(null);
  const save = useSend<{ id: string; [k: string]: unknown }>('PATCH', (b) => `/alert-rules/${b.id}`, { body: ({ id: _id, ...b }) => b, done: 'Rule updated', onDone: () => setEdit(null) });
  const limit = (r: AlertRule) => r.condition.threshold ?? r.condition.threshold_percent ?? r.condition.factor ?? null;
  const unit = (r: AlertRule) => (r.condition.factor ? 'times the usual run time' : r.condition.threshold_percent ? '% of runs' : r.condition.metric === 'gpu_utilization' ? '%' : 'requests');
  return <Panel title="Alert rules" flush><Load q={q}>{(l) => <div className="table-wrap"><table><thead><tr><th>Rule</th><th>Severity</th><th>Threshold</th><th>Has to last</th><th>On</th><th><span className="visually-hidden">Edit</span></th></tr></thead><tbody>{l.map((r) => <tr key={r.id}><td><span style={{ fontWeight: 550 }}>{r.name}</span><div className="sub">{r.description}</div></td><td style={{ textTransform: 'capitalize' }}>{r.severity}</td><td className="nowrap">{limit(r) === null ? <span className="faint">None</span> : `${limit(r)}${unit(r).startsWith('%') ? '' : ' '}${unit(r)}`}</td><td className="nowrap">{r.for_seconds ? `${r.for_seconds / 60} min` : 'At once'}</td><td><input type="checkbox" className="switch" role="switch" aria-label={`${r.name} on`} checked={r.enabled} disabled={!can('settings:write') || save.isPending} onChange={(e) => save.mutate({ id: r.id, enabled: e.target.checked })} /></td><td className="right">{can('settings:write') && <button type="button" className="btn" onClick={() => setEdit(r)}>Edit</button>}</td></tr>)}</tbody></table></div>}</Load>
    <Modal open={edit !== null} onClose={() => setEdit(null)} title={edit?.name ?? ''}>{edit && <form className="stack" onSubmit={submit((f) => save.mutate({ id: edit.id, severity: text(f, 'severity'), for_seconds: Math.round(Number(f.get('for')) * 60), ...(limit(edit) === null ? {} : { threshold: Number(f.get('threshold')) }) }))}><p className="muted">{edit.description}</p>{limit(edit) !== null && <Field label={`Threshold (${unit(edit)})`}><input className="input" name="threshold" type="number" step="any" min={0} required defaultValue={limit(edit)!} /></Field>}<Field label="Has to last (minutes)"><input className="input" name="for" type="number" min={0} max={60} step="any" required defaultValue={edit.for_seconds / 60} /></Field><Field label="Severity"><select className="select" name="severity" defaultValue={edit.severity}><option value="critical">Critical</option><option value="warning">Warning</option><option value="info">Info</option></select></Field><footer><button type="button" className="btn" onClick={() => setEdit(null)}>Cancel</button><button type="submit" className="btn primary" disabled={save.isPending}>Save rule</button></footer></form>}</Modal></Panel>;
}

function Notifications() {
  const q = useApi<Channel[]>('/channels');
  const { toast } = useScope();
  const [type, setType] = useState<'slack' | 'webhook' | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [gone, setGone] = useState<Channel | null>(null);
  const create = useSend<object, { id: string; signing_key: string | null }>('POST', '/channels', { onDone: (r) => { setType(null); if (r.signing_key) setKey(r.signing_key); else toast('ok', 'Channel added'); } });
  const test = useSend<{ id: string }, { state: string; error: string | null }>('POST', (b) => `/channels/${b.id}/test`, { body: () => undefined, onDone: (r) => toast(r.state === 'sent' ? 'ok' : 'crit', r.state === 'sent' ? 'Test message delivered' : `Test message was not delivered. ${r.error ?? ''}`) });
  const del = useSend<{ id: string }>('DELETE', (b) => `/channels/${b.id}`, { body: () => undefined, done: 'Channel removed', onDone: () => setGone(null) });
  return <Panel title="Notifications" flush aside={<span className="row wrap"><button type="button" className="btn" onClick={() => setType('slack')}><Plus aria-hidden />Slack</button><button type="button" className="btn" onClick={() => setType('webhook')}><Plus aria-hidden />Webhook</button></span>}>
    <p className="muted" style={{ padding: '0 18px 6px', maxWidth: '75ch' }}>Sent when an incident opens, gets worse, reopens, clears or is resolved. Failed deliveries are retried for about an hour and a half.</p>
    <Load q={q}>{(l) => l.length ? <div className="table-wrap"><table><thead><tr><th>Channel</th><th>Type</th><th>Sends</th><th>Last delivery</th><th><span className="visually-hidden">Actions</span></th></tr></thead><tbody>{l.map((c) => <tr key={c.id}><td style={{ fontWeight: 550 }}>{c.name}</td><td>{c.type === 'slack' ? 'Slack' : 'Webhook'}</td><td>{c.min_severity === 'critical' ? 'Critical only' : c.min_severity === 'warning' ? 'Warning and critical' : 'Everything'}</td><td>{c.last_delivery ? <Status tone={c.last_delivery.state === 'sent' ? 'ok' : c.last_delivery.state === 'failed' ? 'crit' : 'warn'} icon={c.last_delivery.state === 'sent' ? CircleCheck : c.last_delivery.state === 'failed' ? CircleSlash : Clock} title={c.last_delivery.error ?? undefined}>{c.last_delivery.state === 'sent' ? 'Delivered' : c.last_delivery.state === 'failed' ? 'Gave up' : 'Retrying'} {when(c.last_delivery.at)}</Status> : <span className="faint">None yet</span>}</td><td className="right nowrap"><button type="button" className="btn" disabled={test.isPending} onClick={() => test.mutate({ id: c.id })}>Send test</button> <button type="button" className="btn danger" onClick={() => setGone(c)}>Remove</button></td></tr>)}</tbody></table></div> : <Empty title="Nobody is notified yet">Add a Slack channel or a webhook to hear about incidents without watching this page.</Empty>}</Load>
    <Modal open={type !== null} onClose={() => setType(null)} title={type === 'slack' ? 'Add a Slack channel' : 'Add a webhook'}><form className="stack" onSubmit={submit((f) => create.mutate({ type, name: text(f, 'name'), url: text(f, 'url'), min_severity: text(f, 'sev') as Severity }))}><Field label="Name"><input className="input" name="name" required maxLength={80} placeholder={type === 'slack' ? '#ops-alerts' : 'On-call'} /></Field><Field label={type === 'slack' ? 'Incoming webhook URL' : 'URL'} hint={type === 'slack' ? 'Create it in Slack under Incoming Webhooks. It is stored encrypted.' : 'Has to use https. It is stored encrypted.'}><input className="input" name="url" type="url" required pattern="https://.*" autoComplete="off" /></Field><Field label="Send"><select className="select" name="sev" defaultValue="warning"><option value="critical">Critical only</option><option value="warning">Warning and critical</option><option value="info">Everything</option></select></Field><footer><button type="button" className="btn" onClick={() => setType(null)}>Cancel</button><button type="submit" className="btn primary" disabled={create.isPending}>Add channel</button></footer></form></Modal>
    <Modal open={key !== null} onClose={() => setKey(null)} title="Signing key">{key && <><p className="muted">Each request carries an X-Aion-Signature header. Check it with this key to be sure a message came from AION. The key is not shown again.</p><Secret value={key} /><footer><button type="button" className="btn primary" onClick={() => setKey(null)}>Done</button></footer></>}</Modal>
    <Confirm open={gone !== null} onClose={() => setGone(null)} title={`Remove ${gone?.name}?`} action="Remove channel" busy={del.isPending} onConfirm={() => gone && del.mutate({ id: gone.id })}>It gets no more messages, including any still being retried.</Confirm></Panel>;
}

interface Price { key: string; input: string; output: string; currency: string }
function Pricing() {
  const q = useApi<Record<string, { input_per_million: number; output_per_million: number; currency: string }>>('/settings/pricing');
  return <Panel title="Model prices"><Load q={q}>{(d) => <PriceForm initial={Object.entries(d).map(([key, p]) => ({ key, input: String(p.input_per_million), output: String(p.output_per_million), currency: p.currency }))} />}</Load></Panel>;
}
function PriceForm({ initial }: { initial: Price[] }) {
  const [rows, setRows] = useState<Price[]>(initial.length ? initial : [{ key: '', input: '', output: '', currency: 'USD' }]);
  const save = useSend<unknown>('PUT', '/settings/pricing', { done: 'Prices saved. They apply to new runs.' });
  const set = (i: number, k: keyof Price, v: string) => setRows(rows.map((r, n) => (n === i ? { ...r, [k]: v } : r)));
  return <form className="stack" onSubmit={(e) => { e.preventDefault(); save.mutate(Object.fromEntries(rows.filter((r) => r.key.trim()).map((r) => [r.key.trim(), { input_per_million: Number(r.input), output_per_million: Number(r.output), currency: r.currency.toUpperCase() }]))); }}>
    <p className="muted" style={{ maxWidth: '72ch' }}>Used to estimate what a run cost. Enter provider and model exactly as your agents report them, for example <span className="mono">openai/gpt-4o</span>. A run with a model that is not listed shows no estimate.</p>
    <div className="table-wrap"><table><thead><tr><th style={{ paddingLeft: 0, minWidth: 220 }}>Provider / model</th><th style={{ minWidth: 120 }}>Input per million</th><th style={{ minWidth: 120 }}>Output per million</th><th style={{ minWidth: 90 }}>Currency</th><th><span className="visually-hidden">Remove</span></th></tr></thead><tbody>{rows.map((r, i) => <tr key={i}><td style={{ paddingLeft: 0 }}><input className="input" aria-label="Provider and model" value={r.key} onChange={(e) => set(i, 'key', e.target.value)} /></td><td><input className="input" aria-label="Input price" type="number" min={0} step="any" required={Boolean(r.key)} value={r.input} onChange={(e) => set(i, 'input', e.target.value)} /></td><td><input className="input" aria-label="Output price" type="number" min={0} step="any" required={Boolean(r.key)} value={r.output} onChange={(e) => set(i, 'output', e.target.value)} /></td><td><input className="input" aria-label="Currency" pattern="[A-Za-z]{3}" required maxLength={3} value={r.currency} onChange={(e) => set(i, 'currency', e.target.value)} /></td><td><button type="button" className="btn icon" aria-label="Remove price" onClick={() => setRows(rows.filter((_, n) => n !== i))}><Trash2 aria-hidden /></button></td></tr>)}</tbody></table></div>
    <div className="row"><button type="button" className="btn" onClick={() => setRows([...rows, { key: '', input: '', output: '', currency: 'USD' }])}><Plus aria-hidden />Add model</button><button type="submit" className="btn primary" disabled={save.isPending}>Save prices</button></div></form>;
}

function Account() {
  const { me, ctx, toast } = useScope();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return <div className="cols"><Panel className="c6" title="Your account"><dl className="kv"><dt>Name</dt><dd>{me.user.name}</dd><dt>Sign-in</dt><dd className="mono wrap-any">{me.user.subject.replace(/^local\|/, '')}</dd><dt>Roles here</dt><dd>{ctx.roles.map((r) => <div key={r.role + r.projectId}><span style={{ textTransform: 'capitalize' }}>{r.role}</span> <span className="faint small">{r.projectId ? ctx.projects.find((p) => p.id === r.projectId)?.name ?? r.projectId : 'All projects'}</span></div>)}</dd></dl></Panel>
    {me.auth_mode === 'local' && <Panel className="c6" title="Change password"><form className="stack" onSubmit={(e) => { e.preventDefault(); const form = e.currentTarget; const f = new FormData(form); setBusy(true); setError(null); request('POST', '/auth/password', { body: { current: f.get('current'), next: f.get('next') } }).then(() => { form.reset(); toast('ok', 'Password changed. Other devices were signed out.'); }, (x: Error) => setError(x.message)).finally(() => setBusy(false)); }}><Field label="Current password"><input className="input" type="password" name="current" required autoComplete="current-password" /></Field><Field label="New password" hint="At least 12 characters."><input className="input" type="password" name="next" required minLength={12} maxLength={200} autoComplete="new-password" /></Field>{error && <Notice tone="crit">{error}</Notice>}<div><button type="submit" className="btn primary" disabled={busy}>Change password</button></div></form></Panel>}</div>;
}
