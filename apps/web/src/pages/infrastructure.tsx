import { Download, Search, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { last, MetricChart, Spark } from '../components/chart.tsx';
import { EdgeModal, GraphList, RunTable } from '../components/runs.tsx';
import { Strata } from '../components/strata.tsx';
import { Certainty, Empty, EntityChip, Health, KindIcon, Load, methodLabel, Notice, PageHead, Panel, SeverityMark, Time } from '../components/ui.tsx';
import { duration, KIND, metric, num, plural, REL, shortName, when } from '../lib/format.ts';
import { useApi, useKeep, useScope } from '../lib/scope.tsx';
import type { Entity, EntityDetail, EntityKind, GpuRow, Impact, MetricSeries, Relationship, RunPage, ServingRow, Topology, TopologyNode } from '../lib/types.ts';
import { useDebounced } from './runs.tsx';

const TABS: [string, string, EntityKind[]][] = [
  ['all', 'All', ['kubernetes_cluster', 'node', 'host', 'workload', 'pod', 'gpu_device', 'inference_server']], ['nodes', 'Nodes and hosts', ['node', 'host']], ['workloads', 'Workloads', ['workload']], ['pods', 'Pods', ['pod']], ['clusters', 'Clusters', ['kubernetes_cluster', 'namespace']],
  ['dependencies', 'Dependencies', ['model_endpoint', 'mcp_server', 'tool', 'database', 'cache', 'message_broker']],
];
export function Infrastructure() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t[0] === params.get('view')) ?? TABS[0]!;
  const [search, setSearch] = useState('');
  const text = useDebounced(search);
  const status = params.get('status') ?? '';
  const [page, setPage] = useState(0);
  const f = new URLSearchParams({ kind: tab[2].join(','), limit: '100', offset: String(page * 100) });
  if (text) f.set('search', text);
  if (status) f.set('status', status);
  const q = useApi<{ items: Entity[]; total: number }>(`/entities?${f}`, { every: 30_000 });
  const set = (k: string, v: string) => { setPage(0); setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true }); };
  const keep = useKeep();
  return (
    <div className="page">
      <PageHead title="Infrastructure"><p>What your sources report right now. Resources that need attention come first.</p></PageHead>
      <div className="stack">
        <div className="filters"><div className="seg" style={{ overflowX: 'auto', maxWidth: '100%' }}>{TABS.map(([id, label]) => <button key={id} type="button" aria-pressed={tab[0] === id} onClick={() => set('view', id === 'all' ? '' : id)}>{label}</button>)}</div>
          <div className="search"><Search aria-hidden /><input className="input compact" type="search" aria-label="Search resources" placeholder="Name or ID" value={search} onChange={(e) => { setPage(0); setSearch(e.target.value); }} /></div>
          <select className="select compact" aria-label="State" value={status} onChange={(e) => set('status', e.target.value)}><option value="">State: any</option>{['healthy', 'degraded', 'critical', 'unreachable', 'stale', 'unknown', 'terminated'].map((s) => <option key={s} value={s}>{s === 'terminated' ? 'Ended' : s[0]!.toUpperCase() + s.slice(1)}</option>)}</select></div>
        <Load q={q} height={420}>{(d) => d.items.length ? <><section className="panel"><div className="table-wrap"><table><thead><tr><th>Name</th><th>Type</th><th>State</th><th>Reported as</th><th>Namespace</th><th>Source</th><th>Last seen</th></tr></thead><tbody>{d.items.map((e) => <tr key={e.id}><td><EntityChip e={e} /></td><td className="nowrap">{KIND[e.kind]}</td><td><Health status={e.status} /></td><td className="muted">{String(e.attributes.source_status ?? '')}</td><td className="muted">{e.external_ids.namespace ?? ''}</td><td className="muted">{e.source_refs.map((s) => s.source).join(', ')}</td><td className="nowrap"><Time at={e.last_seen_at} /></td></tr>)}</tbody></table></div></section>
          <div className="row between" style={{ marginTop: 12 }}><span className="small muted">{plural(d.total, 'resource')}</span>{d.total > 100 && <span className="row"><button type="button" className="btn" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button><button type="button" className="btn" disabled={(page + 1) * 100 >= d.total} onClick={() => setPage(page + 1)}>Next</button></span>}</div></>
          : <Empty title={text || status ? 'Nothing matches' : 'No resources yet'} action={<Link className="btn" to={keep('/integrations')}>Connect a source</Link>}>{text || status ? 'Try another name or state.' : 'Connect Kubernetes or Prometheus to see what your agents run on.'}</Empty>}</Load>
      </div>
    </div>
  );
}

const NAMES: Partial<Record<string, string>> = { prometheus_instance: 'Scrape target', node_uid: 'Node UID', pod_uid: 'Pod UID', pod_name: 'Pod name', gpu_uuid: 'GPU UUID', address: 'Address', cluster: 'Cluster', namespace: 'Namespace', run_id: 'Run' };
export function EntityPage() {
  const { id = '' } = useParams();
  const { can, windowParams, tenant } = useScope();
  const keep = useKeep();
  const q = useApi<EntityDetail>(`/entities/${id}`, { timed: true });
  const kind = q.data?.entity.kind;
  const isAgent = kind === 'agent';
  const m = useApi<{ window: { from: string; to: string }; series: MetricSeries[] }>(q.data?.metrics.length ? `/entities/${id}/metrics` : null, { timed: true });
  const imp = useApi<Impact>(q.data && !isAgent ? `/entities/${id}/impact` : null, { timed: true });
  const agentRuns = useApi<RunPage>(isAgent ? `/runs?agent=${encodeURIComponent(q.data!.entity.external_ids.agent_id ?? '')}&limit=25` : null, { timed: true });
  const [edge, setEdge] = useState<Relationship | null>(null);
  return (
    <div className="page"><Load q={q} height={420}>{({ entity: e, relationships, alerts, changes }) => (
      <div className="stack" style={{ gap: 26 }}>
        <div className="page-head"><div className="grow"><h1 className="wrap-any">{shortName(e.kind, e.name)}</h1><div className="row wrap" style={{ gap: '4px 16px', marginTop: 5 }}>{!isAgent && <Health status={e.status} />}<span className="muted">{KIND[e.kind]}</span>{Boolean(e.attributes.source_status) && !isAgent && <span className="small muted">{String(e.attributes.source_status)}</span>}<span className="small faint">Last seen <Time at={e.last_seen_at} /></span></div></div>
          {!isAgent && can('export:read') && <a className="btn" href={`/api/v1/entities/${e.id}/impact/export?tenant=${tenant}&${windowParams()}`} download><Download aria-hidden />Export impact</a>}</div>
        {e.status === 'stale' && <Notice tone="warn">No source has reported this resource for a while. It may be fine; AION cannot tell.</Notice>}
        {alerts.filter((a) => a.state === 'firing').map((a) => <Notice key={a.id} tone={a.severity === 'critical' ? 'crit' : 'warn'}>{a.summary}, since {when(a.started_at)}. {a.no_data && 'The metric has since stopped reporting. '}{a.incident_id && <Link to={keep(`/incidents/${a.incident_id}`)}>Open incident</Link>}</Notice>)}
        {q.data!.metrics.length > 0 && <Panel title="Metrics"><Load q={m} height={200}>{(x) => <div style={{ display: 'grid', gap: '26px 30px', gridTemplateColumns: 'repeat(auto-fill, minmax(min(360px, 100%), 1fr))' }}>{x.series.map((s) => <MetricChart key={s.key} s={s} from={Date.parse(x.window.from)} to={Date.parse(x.window.to)} />)}</div>}</Load></Panel>}
        {isAgent && <Panel title="Runs" flush aside={<Link className="small" to={keep(`/runs?agent=${encodeURIComponent(e.external_ids.agent_id ?? '')}`)}>All runs</Link>}><Load q={agentRuns}>{(r) => r.items.length ? <RunTable items={r.items} /> : <p className="muted" style={{ padding: '0 18px 12px' }}>No runs in this time range.</p>}</Load></Panel>}
        {!isAgent && <Panel title="What depends on this" flush><Load q={imp}>{(i) => <div>
          <div style={{ padding: '0 18px 12px' }} className="stack"><p className="muted" style={{ maxWidth: '75ch' }}>{i.resources.length + i.runs_total === 0 ? 'Nothing was seen depending on it in this time range.' : `${plural(i.runs_total, 'run')} and ${plural(i.resources.length, 'resource')} depended on it at some point in this time range. That does not mean each of them failed or slowed down.`}</p>{i.truncated && <Notice tone="warn">The result was cut at the query limit.</Notice>}{i.resources.length > 0 && <GraphList nodes={i.resources.slice(0, 40)} />}</div>
          {i.runs.length > 0 && <RunTable items={i.runs} first={12} impact compact />}
        </div>}</Load></Panel>}
        <div className="cols">
          <Panel className="c7" title="Direct links" flush>{relationships.length ? <div className="table-wrap"><table><thead><tr><th>Relationship</th><th>How it is known</th><th>Valid</th><th><span className="visually-hidden">Details</span></th></tr></thead><tbody>{relationships.map((r) => { const outgoing = r.from_entity_id === e.id; return <tr key={r.id}><td><div className="row wrap">{outgoing ? <><span className="muted small nowrap">{REL[r.relationship_type]}</span>{r.other && <EntityChip e={r.other} />}</> : <>{r.other && <EntityChip e={r.other} />}<span className="muted small nowrap">{REL[r.relationship_type]} this</span></>}</div></td><td><Certainty method={r.resolution_method} confidence={r.confidence} /></td><td className="small muted nowrap">{when(r.valid_from)} to {r.valid_to ? when(r.valid_to) : 'now'}</td><td className="right"><button type="button" className="btn quiet" onClick={() => setEdge(r)}>Evidence</button></td></tr>; })}</tbody></table></div> : <p className="muted" style={{ padding: '0 18px 12px' }}>No links in this time range.</p>}</Panel>
          <div className="c5 stack" style={{ gap: 22 }}>
            <Panel title="Identity"><dl className="kv">{Object.entries({ ...e.external_ids }).map(([k, v]) => [NAMES[k] ?? k.replace(/_/g, ' '), v] as const).map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd className="mono">{v}</dd></div>)}{Object.entries(e.labels).map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k.replace(/_/g, ' ')}</dt><dd>{String(v)}</dd></div>)}<dt>First seen</dt><dd><Time at={e.first_seen_at} relative={false} /></dd><dt>Sources</dt><dd>{e.source_refs.map((s) => s.source).join(', ')}</dd></dl></Panel>
            <Panel title="Changes">{changes.length ? <ul className="stack tight">{changes.map((c) => <li key={c.key} className="row top"><span className="small faint nowrap num">{when(c.at)}</span><span className="grow">{c.message}</span></li>)}</ul> : <p className="muted">None in this time range.</p>}</Panel>
            {alerts.length > 0 && <Panel title="Alert history"><ul className="stack tight">{alerts.map((a) => <li key={a.id} className="row top"><SeverityMark severity={a.severity} /><span className="grow">{a.rule_name}</span><span className="small faint nowrap">{when(a.started_at)}{a.resolved_at ? ` to ${when(a.resolved_at)}` : ', firing'}</span></li>)}</ul></Panel>}
          </div>
        </div>
        <EdgeModal edge={edge} onClose={() => setEdge(null)} />
      </div>)}</Load></div>
  );
}

export function TopologyPage() {
  const q = useApi<Topology>('/topology', { timed: true });
  const gpus = useApi<{ items: GpuRow[] }>('/gpus', { timed: true });
  const narrow = typeof matchMedia !== 'undefined' && matchMedia('(max-width: 820px)').matches;
  const [view, setView] = useState<'picture' | 'list'>(narrow ? 'list' : 'picture');
  const [filter, setFilter] = useState({ tools: false, ended: false, activeOnly: false });
  const [sel, setSel] = useState<string | null>(null);
  const util = new Map((gpus.data?.items ?? []).map((g) => [g.entity.id, last(g.series.find((s) => s.key === 'gpu_utilization')?.points ?? [])]));
  const box = (k: keyof typeof filter, label: string) => <label className="check small"><input type="checkbox" checked={filter[k]} onChange={(e) => setFilter({ ...filter, [k]: e.target.checked })} />{label}</label>;
  return (
    <div className="page">
      <PageHead title="Topology"><p>Agents, the services they call, and the machines underneath. Select anything to trace what it depends on and what depends on it.</p></PageHead>
      <div className="filters" style={{ gap: 18 }}><div className="seg"><button type="button" aria-pressed={view === 'picture'} onClick={() => setView('picture')}>Picture</button><button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}>List</button></div>{view === 'picture' && <>{box('tools', 'Tools')}{box('ended', 'Ended pods')}{box('activeOnly', 'Only machines in use')}</>}</div>
      <Load q={q} height={520}>{(t) => t.nodes.length === 0 ? <Empty title="Nothing was observed in this time range">Choose a longer time range or connect a source.</Empty> : <>
        {t.truncated && <Notice tone="warn">There are more links than can be shown. Narrow the time range or choose a project.</Notice>}
        {view === 'list' ? <TopologyList t={t} /> : <div className="cols"><div style={{ gridColumn: sel ? 'span 9' : 'span 12' }} className={sel ? 'c8' : ''}><Strata data={t} util={util} filter={filter} selected={sel} onSelect={(n) => setSel(sel === n.id ? null : n.id)} zoomable /></div>{sel && t.nodes.some((n) => n.id === sel) && <div className="c4"><Inspector t={t} n={t.nodes.find((n) => n.id === sel)!} onClose={() => setSel(null)} /></div>}</div>}
      </>}</Load>
    </div>
  );
}
function Inspector({ t, n, onClose }: { t: Topology; n: TopologyNode; onClose: () => void }) {
  const keep = useKeep();
  const by = new Map(t.nodes.map((x) => [x.id, x]));
  const links = t.edges.filter((e) => e.from === n.id || e.to === n.id);
  return <Panel title={<span className="row"><span style={{ width: 16, display: 'inline-flex' }}><KindIcon kind={n.kind} /></span>{shortName(n.kind, n.name)}</span>} aside={<button type="button" className="btn quiet icon" aria-label="Close details" onClick={onClose}><X aria-hidden /></button>}>
    <div className="stack"><div className="row wrap">{n.kind !== 'agent' && <Health status={n.status} detail={n.source_status} />}<span className="small muted">{KIND[n.kind]}</span><span className="small faint">Seen <Time at={n.last_seen_at} /></span></div><Link className="btn" to={keep(`/infrastructure/${n.id}`)}>Open details</Link>
      <ul>{links.slice(0, 30).map((e) => { const o = by.get(e.from === n.id ? e.to : e.from); return o ? <li key={e.id} style={{ padding: '9px 0', borderTop: '1px solid var(--hair)' }}><div className="row wrap" style={{ gap: 7 }}><span className="small muted">{e.from === n.id ? REL[e.type] : `${REL[e.type]} this:`}</span><EntityChip e={o} />{e.count > 1 && <span className="small faint">{plural(e.count, 'run')}</span>}</div><div style={{ marginTop: 4 }}><Certainty method={e.candidate ? 'heuristic' : e.method} confidence={e.confidence} /></div>{e.evidence_refs[0] && <div className="mono tiny faint wrap-any" title={e.evidence_refs.join('\n')}>{e.evidence_refs[0]}</div>}</li> : null; })}</ul></div>
  </Panel>;
}
/** The same information as the picture, for keyboards, screen readers and small screens. */
function TopologyList({ t }: { t: Topology }) {
  const by = new Map(t.nodes.map((n) => [n.id, n]));
  const roots = t.nodes.filter((n) => n.kind === 'agent').sort((a, b) => b.runs - a.runs);
  const tree = (id: string, depth: number, seen: Set<string>) => depth > 5 ? null : <ul>{t.edges.filter((e) => e.from === id && !seen.has(e.to) && e.type !== 'CONTAINS').map((e) => { const n = by.get(e.to); if (!n) return null; return <li key={e.id} style={{ paddingLeft: 22, borderLeft: '1px solid var(--border)', marginLeft: 8 }}><div className="row wrap" style={{ padding: '4px 0', gap: 8 }}><span className="small muted">{REL[e.type]}</span><EntityChip e={n} /><span className="tiny faint">{methodLabel(e.candidate ? 'heuristic' : e.method)}, {Math.round(e.confidence * 100)}%</span></div>{tree(n.id, depth + 1, new Set([...seen, n.id]))}</li>; })}</ul>;
  return <div className="stack" style={{ gap: 20 }}>{roots.map((r) => <section key={r.id} className="panel"><div className="body"><details open={roots.length <= 3}><summary style={{ cursor: 'pointer' }}><span className="row wrap" style={{ display: 'inline-flex' }}><EntityChip e={{ id: r.id, kind: r.kind, name: r.name }} /><span className="small muted">{plural(r.runs, 'run')}{r.failed ? `, ${r.failed} failed` : ''}</span></span></summary><div style={{ marginTop: 8 }}>{tree(r.id, 0, new Set([r.id]))}</div></details></div></section>)}</div>;
}

export function Gpus() {
  const q = useApi<{ window: { from: string; to: string }; items: GpuRow[] }>('/gpus', { timed: true });
  const keep = useKeep();
  const val = (g: GpuRow, k: string) => { const s = g.series.find((x) => x.key === k); return { s, v: s ? last(s.points) : null }; };
  return (
    <div className="page"><PageHead title="GPUs"><p>Utilization, memory, temperature and power are measured per device. When several pods or agents share a device, AION lists them but does not split the numbers between them.</p></PageHead>
      <Load q={q} height={420}>{(d) => { if (!d.items.length) return <Empty title="No GPUs reported" action={<Link className="btn" to={keep('/integrations')}>Connect Prometheus</Link>}>GPU data comes from the NVIDIA DCGM exporter through your Prometheus server.</Empty>;
        const used = d.items.map((g) => val(g, 'gpu_utilization').v).filter((v): v is number => v !== null); const hot = used.filter((v) => v >= 95).length;
        return <div className="stack" style={{ gap: 22 }}><div className="figures"><Fig label="Devices" v={num(d.items.length)} n={plural(new Set(d.items.map((g) => g.node?.id)).size, 'node')} /><Fig label="Average utilization now" v={used.length ? metric(used.reduce((a, b) => a + b, 0) / used.length, 'percent') : 'No data'} n={`${used.length} reporting`} /><Fig label="Saturated now" v={num(hot)} n="At 95% or more" /><Fig label="Without a workload" v={num(d.items.filter((g) => !g.users.some((u) => u.edge.valid_to === null)).length)} n="No pod reported" /></div>
          <section className="panel"><div className="table-wrap"><table><thead><tr><th>Device</th><th style={{ minWidth: 170 }}>Utilization</th><th style={{ minWidth: 150 }}>VRAM used</th><th className="num">Temperature</th><th className="num">Power</th><th>Used by</th></tr></thead><tbody>{d.items.map((g) => { const u = val(g, 'gpu_utilization'); const mem = val(g, 'gpu_memory'); const users = [...g.users].filter((x) => x.edge.valid_to === null); const tone = (v: number | null) => (v !== null && v >= 95 ? 'var(--warning)' : 'var(--accent)'); return <tr key={g.entity.id}>
            <td><EntityChip e={g.entity} /><div className="sub" style={{ marginTop: 3 }}>{String(g.entity.labels.model ?? 'Model not reported')}</div></td>
            {[u, mem].map((x) => <td key={x.s?.key}><div className="row" style={{ gap: 12 }}><span className="num" style={{ minWidth: 42, fontWeight: 550 }}>{x.v === null ? <span className="faint">No data</span> : metric(x.v, 'percent')}</span><div className="grow">{x.s && <Spark points={x.s.points} max={100} tone={tone(x.v)} />}</div></div></td>)}
            <td className="num">{metric(val(g, 'gpu_temperature').v, 'celsius')}</td><td className="num">{metric(val(g, 'gpu_power').v, 'watts')}</td><td>{users.length ? <div className="row wrap" style={{ gap: 5 }}>{users.map((x) => <EntityChip key={x.entity.id} e={x.entity} />)}</div> : <span className="faint">No pod reported</span>}</td></tr>; })}</tbody></table></div></section></div>; }}</Load></div>
  );
}
const Fig = ({ label, v, n }: { label: string; v: string; n: string }) => <div className="figure"><div className="label">{label}</div><div className="value">{v}</div><div className="note">{n}</div></div>;

export function Models() {
  const q = useApi<{ window: { from: string; to: string }; items: ServingRow[] }>('/model-serving', { timed: true });
  const { live } = useScope();
  return (
    <div className="page"><PageHead title="Model serving"><p>Endpoints your agents called. Call times are measured by the agents; queue and cache figures come from the model server.</p></PageHead>
      <Load q={q} height={420}>{(d) => d.items.length ? <div className="stack" style={{ gap: 22 }}>{d.items.map((x) => { const [from, to] = [Date.parse(d.window.from), Date.parse(d.window.to)]; const pods = x.serving.filter((n) => n.kind === 'pod' && n.status !== 'terminated'); const gpus = x.serving.filter((n) => n.kind === 'gpu_device'); const server = x.serving.find((n) => n.kind === 'inference_server');
        return <Panel key={x.entity.id} title={<EntityChip e={x.entity} />} aside={<span className="mono small faint wrap-any hide-sm">{x.entity.name}</span>}><div className="stack" style={{ gap: 18 }}>
          <div className="figures"><Fig label="Calls" v={num(x.stats?.calls ?? 0)} n={x.stats?.errors ? `${plural(x.stats.errors, 'call')} failed` : 'None failed'} /><Fig label="Median call" v={x.stats ? duration(x.stats.p50_ms) : 'No calls'} n={x.stats ? `95th percentile ${duration(x.stats.p95_ms)}` : ''} /><Fig label="Median time to first token" v={x.stats?.ttft_ms ? duration(x.stats.ttft_ms) : 'Not reported'} n="Seen by agents" />{server && <Fig label={live ? 'Waiting now' : 'Waiting at the end'} v={metric(last(x.series.find((s) => s.key === 'queue_depth')?.points ?? []), 'count')} n="Requests in the queue" />}</div>
          {server ? <><div className="row wrap"><span className="small muted">Served by</span><EntityChip e={server} />{pods.map((p) => <EntityChip key={p.id} e={p} />)}{gpus.map((g) => <EntityChip key={g.id} e={g} />)}</div><div style={{ display: 'grid', gap: '24px 30px', gridTemplateColumns: 'repeat(auto-fill, minmax(min(236px, 100%), 1fr))' }}>{x.series.map((s) => <MetricChart key={s.key} s={s} height={110} from={from} to={to} />)}</div></> : <p className="muted">No connected cluster has a service at this address, so there are no server metrics. That is normal for a hosted model provider.</p>}
        </div></Panel>; })}</div> : <Empty title="No model endpoints yet">Endpoints appear once an agent reports a model call with a server address.</Empty>}</Load></div>
  );
}
