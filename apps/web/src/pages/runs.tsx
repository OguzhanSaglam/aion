import { Search, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { MetricChart, PhaseBar } from '../components/chart.tsx';
import { PathRibbon, RunTable, Waterfall } from '../components/runs.tsx';
import { Empty, EntityChip, Load, Notice, PageHead, Panel, RunState, Status } from '../components/ui.tsx';
import { clockSec, compact, dateTime, duration, money, NA, num, plural, RUN_STATUS, when } from '../lib/format.ts';
import { useApi, useKeep, useScope, useSend } from '../lib/scope.tsx';
import type { Agent, GraphNode, Investigation, MetricSeries, RunDetail, RunPage } from '../lib/types.ts';
import { AlertOctagon, AlertTriangle, Info } from 'lucide-react';
import { Figure } from './overview.tsx';

export function useDebounced<T>(value: T, ms = 300): T { const [v, set] = useState(value); useEffect(() => { const t = setTimeout(() => set(value), ms); return () => clearTimeout(t); }, [value, ms]); return v; }

export function Runs() {
  const [params, setParams] = useSearchParams();
  const { project } = useScope();
  const [search, setSearch] = useState(params.get('search') ?? '');
  const text = useDebounced(search);
  const [cursors, setCursors] = useState<string[]>([]);
  const set = (k: string, v: string) => { setCursors([]); setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true }); };
  const f = new URLSearchParams({ limit: '50' });
  for (const k of ['status', 'agent', 'model', 'error_type', 'min_duration_ms']) { const v = params.get(k); if (v) f.set(k, v); }
  if (project) f.set('project', project);
  if (text) f.set('search', text);
  const cursor = cursors.at(-1);
  if (cursor) f.set('cursor', cursor);
  const q = useApi<RunPage>(`/runs?${f}`, { timed: true });
  const facets = useApi<{ agents: { id: string; name: string }[]; models: string[]; error_types: string[] }>('/runs/facets', { timed: true });
  const pick = (k: string, label: string, options: [string, string][]) => <select className="select compact" aria-label={label} value={params.get(k) ?? ''} onChange={(e) => set(k, e.target.value)}><option value="">{label}: any</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;
  const filtered = [...f.keys()].some((k) => !['limit', 'cursor'].includes(k));
  return (
    <div className="page">
      <PageHead title="Agent runs" />
      <div className="stack">
        <div className="filters">
          <div className="search"><Search aria-hidden /><input className="input compact" type="search" placeholder="Run, agent or trace ID" aria-label="Search runs" value={search} onChange={(e) => { setCursors([]); setSearch(e.target.value); }} /></div>
          {pick('status', 'Status', [['active', 'In progress'], ...(['succeeded', 'failed', 'cancelled', 'unknown'] as const).map((s) => [s, RUN_STATUS[s]] as [string, string])])}
          {pick('agent', 'Agent', (facets.data?.agents ?? []).map((a) => [a.id, a.name]))}
          {pick('model', 'Model', (facets.data?.models ?? []).map((m) => [m, m]))}
          {pick('error_type', 'Error', (facets.data?.error_types ?? []).map((m) => [m, m]))}
          {pick('min_duration_ms', 'Duration', [['5000', 'Over 5 s'], ['15000', 'Over 15 s'], ['60000', 'Over 1 min']])}
        </div>
        <Load q={q} height={420}>{(d) => d.items.length === 0 ? <Empty title={filtered ? 'No runs match these filters' : 'No runs in this time range'}>{filtered ? 'Remove a filter or choose a longer time range.' : 'Choose a longer time range, or send a first run from the Get started page.'}</Empty> : <>
          <section className="panel"><RunTable items={d.items} /></section>
          <div className="row between" style={{ marginTop: 12 }}><span className="small muted">{plural(d.total, 'run')}</span><span className="row"><button type="button" className="btn" disabled={!cursors.length} onClick={() => setCursors((c) => c.slice(0, -1))}>Newer</button><button type="button" className="btn" disabled={!d.next_cursor} onClick={() => setCursors((c) => [...c, d.next_cursor!])}>Older</button></span></div>
        </>}</Load>
      </div>
    </div>
  );
}

export function Run() {
  const { id = '' } = useParams();
  const q = useApi<RunDetail>(`/runs/${encodeURIComponent(id)}`, {});
  const live = q.data?.run.ended_at === null && q.data.run.status !== 'unknown';
  useEffect(() => { if (!live) return; const t = setInterval(() => void q.refetch(), 5000); return () => clearInterval(t); }, [live, q.refetch]);
  return <div className="page"><Load q={q} height={520}>{(d) => <RunBody d={d} />}</Load></div>;
}

function RunBody({ d }: { d: RunDetail }) {
  const keep = useKeep();
  const go = useNavigate();
  const { can } = useScope();
  const [params] = useSearchParams();
  const m = useApi<{ window: { from: string; to: string }; series: (MetricSeries & { entity_name: string; entity_kind: string })[] }>(`/runs/${encodeURIComponent(d.run.id)}/metrics`);
  const inv = useSend<unknown, Investigation>('POST', '/investigations', { body: () => ({ subject_type: 'run', subject_id: d.run.id }), onDone: (r) => void go(keep(`/investigations/${r.id}`)) });
  const from = Date.parse(d.run.started_at);
  const spanEnd = Math.max(...d.timeline.map((t) => Date.parse(t.started_at) + t.duration_ms), from + 1);
  const to = d.run.ended_at ? Date.parse(d.run.ended_at) : spanEnd;
  const reason = d.run.resource_context as { resolution?: string; reason?: string; status_reason?: string };
  const node = (kind: GraphNode['kind']) => d.graph.nodes.filter((n) => n.kind === kind);
  const next = (idv: string, type: string) => d.graph.edges.filter((e) => e.from_entity_id === idv && e.relationship_type === type).map((e) => d.graph.nodes.find((n) => n.id === e.to_entity_id)).filter((n): n is GraphNode => Boolean(n));
  const self = { id: d.entity_id, kind: 'agent_run' as const, name: 'This run' };
  const calls = node('model_endpoint').filter((n) => n.depth === 1);
  const services = node('mcp_server').filter((n) => n.depth === 1);
  return (
    <div className="stack" style={{ gap: 26 }}>
      <div className="page-head"><div className="grow">
        <h1>{d.agent_name}</h1>
        <div className="row wrap" style={{ gap: '4px 16px', marginTop: 5 }}><RunState status={d.run.status} /><span className="mono muted wrap-any">{d.run.id}</span><span className="small muted">{dateTime(d.run.started_at)}</span>{d.run.agent_version && <span className="small muted">Version {d.run.agent_version}</span>}{d.run.parent_run_id && <Link className="small" to={keep(`/runs/${encodeURIComponent(d.run.parent_run_id)}`)}>Parent run</Link>}</div>
      </div>{can('investigations:run') && <button type="button" className="btn primary" disabled={inv.isPending} onClick={() => inv.mutate({})}><Sparkles aria-hidden />{inv.isPending ? 'Investigating' : 'Investigate'}</button>}</div>
      {d.run.error_type && <Notice tone="crit">Failed with <span className="mono">{d.run.error_type}</span>{d.timeline.find((t) => t.category === 'run' && t.error_message)?.error_message ? `: ${d.timeline.find((t) => t.category === 'run' && t.error_message)!.error_message}` : ''}</Notice>}
      {reason.status_reason && <Notice tone="warn">{reason.status_reason}. It may have crashed or may still be working.</Notice>}
      <div className="figures">
        <Figure label="Duration" value={d.duration_ms === null ? null : duration(d.duration_ms)} note={d.run.ended_at ? `Ended ${clockSec(d.run.ended_at)}` : 'No end reported'} />
        <Figure label="Model calls" value={num(d.model_calls)} note={d.run.model_name ?? 'Model not reported'} />
        <Figure label="Tokens in / out" value={d.run.input_tokens === null && d.run.output_tokens === null ? null : `${compact(d.run.input_tokens)} / ${compact(d.run.output_tokens)}`} note={d.run.input_tokens === null ? 'Not reported by the agent' : 'Reported by the agent'} />
        <Figure label="Tool calls" value={num(d.tool_calls)} note={d.retry_count ? plural(d.retry_count, 'retry', 'retries') : 'No retries'} />
        <Figure label="Cost estimate" value={d.run.estimated_cost === null ? null : money(d.run.estimated_cost, d.run.cost_currency)} note={d.run.estimated_cost === null ? 'Needs tokens and a price' : 'From your price list, not a bill'} />
      </div>
      <Panel title="Where it ran and what it depended on">
        {d.placement.length === 0 && <div className="path-row"><span className="label">Runs on</span><span className="muted">Unknown. {reason.reason}</span></div>}
        {reason.resolution === 'candidates' && <div style={{ marginBottom: 6 }}><Notice tone="warn">{reason.reason} All of them are listed, and none was picked.</Notice></div>}
        {d.placement.map((p, i) => { const pod = d.graph.nodes.find((n) => n.id === p.pod_id); const host = d.graph.nodes.find((n) => n.id === p.node_id); return <PathRibbon key={`${p.pod_id}${p.node_id}`} label={i === 0 ? 'Runs on' : 'Or on'} edges={d.graph.edges} hops={[self, ...(pod ? [pod] : [{ id: p.pod_id, kind: p.kind, name: p.pod }]), ...(host ? [host] : [])]} />; })}
        {calls.map((e) => { const server = next(e.id, 'SERVED_BY')[0]; const pod = server ? next(next(server.id, 'DEPLOYED_AS')[0]?.id ?? '', 'DEPLOYED_AS')[0] : undefined; const gpus = pod ? next(pod.id, 'USES_DEVICE') : []; return <PathRibbon key={e.id} label="Calls model" edges={d.graph.edges} hops={[self, e, ...(server && pod ? [pod] : []), ...gpus.slice(0, 1)]} tail={gpus.length > 1 ? `and ${plural(gpus.length - 1, 'more GPU')}` : ''} />; })}
        {services.map((e) => { const pod = next(next(e.id, 'DEPLOYED_AS')[0]?.id ?? '', 'DEPLOYED_AS')[0]; const db = pod ? next(pod.id, 'CONNECTS_TO') : []; return <PathRibbon key={e.id} label="Calls tool" edges={d.graph.edges} hops={[self, e, ...(pod ? [pod] : []), ...db.slice(0, 1)]} />; })}
        {calls.some((e) => next(e.id, 'SERVED_BY').length) && <p className="tiny faint" style={{ marginTop: 8 }}>A GPU at the end of a model path serves this endpoint for every caller. Its use is measured per device and is not attributed to this run.</p>}
      </Panel>
      <Panel title="Where the time went"><PhaseBar b={d.breakdown} /></Panel>
      <Panel title="Steps" flush><Waterfall items={d.timeline} from={from} to={Math.max(to, spanEnd)} focus={params.get('span')} /></Panel>
      <Panel title="Resources during the run" aside={<span className="legend"><span><span className="swatch" style={{ background: 'var(--accent)', opacity: 0.35 }} />This run</span></span>}>
        <Load q={m}>{(x) => x.series.length ? <div style={{ display: 'grid', gap: '26px 30px', gridTemplateColumns: 'repeat(auto-fill, minmax(min(300px, 100%), 1fr))' }}>{x.series.map((s) => <MetricChart key={`${s.entity_id}${s.key}`} s={s} title={`${s.title}, ${s.entity_name}`} height={120} from={Date.parse(x.window.from)} to={Date.parse(x.window.to)} band={{ from, to, label: 'This run' }} />)}</div> : <p className="muted">No connected resource has metrics for this time.</p>}</Load>
      </Panel>
      <div className="cols">
        <Panel className="c7" title="Logs and errors">{d.logs.length ? <ul>{d.logs.map((l) => <li key={l.id} className="row top" style={{ padding: '6px 0' }}><span className="small faint num nowrap">{clockSec(l.at)}</span><Status tone={l.severity_number >= 17 ? 'crit' : l.severity_number >= 13 ? 'warn' : 'none'} icon={l.severity_number >= 17 ? AlertOctagon : l.severity_number >= 13 ? AlertTriangle : Info}>{l.severity}</Status><span className="mono small wrap-any grow">{l.body}</span></li>)}</ul> : <p className="muted">No log records were linked to this trace.</p>}</Panel>
        <div className="c5 stack" style={{ gap: 22 }}>
          {d.children.length > 0 && <Panel title="Delegated runs"><ul className="stack tight">{d.children.map((c) => <li key={c.run.id} className="row wrap"><RunState status={c.run.status} /><Link to={keep(`/runs/${encodeURIComponent(c.run.id)}`)}>{c.agent_name}</Link><span className="small faint">{duration(c.duration_ms)}</span></li>)}</ul></Panel>}
          <Panel title="Changes around this time">{d.changes.length ? <ul className="stack tight">{d.changes.map((c) => <li key={c.key} className="row top"><span className="small faint nowrap num">{when(c.at)}</span><span className="grow">{c.message}</span></li>)}</ul> : <p className="muted">No rollouts, restarts or node changes on anything this run used.</p>}</Panel>
          {d.missing.length > 0 && <Panel title="Not reported"><ul className="stack tight muted">{d.missing.map((x) => <li key={x}>{x}</li>)}</ul></Panel>}
          <Panel title="Source trace"><span className="mono small wrap-any">{d.run.trace_id ?? NA}</span></Panel>
        </div>
      </div>
    </div>
  );
}

export function Agents() {
  const q = useApi<Agent[]>('/agents', { timed: true });
  const { project } = useScope();
  const keep = useKeep();
  return <div className="page"><PageHead title="Agents"><p>Every agent that ran in this time range. Cost is an estimate from your price list and leaves out runs that cannot be priced.</p></PageHead>
    <Load q={q} height={320}>{(all) => { const list = all.filter((a) => !project || a.project_id === project); return list.length ? <section className="panel"><div className="table-wrap"><table><thead><tr><th>Agent</th><th>Project</th><th className="num">Runs</th><th className="num">Failed</th><th className="num">Median</th><th className="num">95th percentile</th><th className="num">Tokens in / out</th><th className="num">Cost estimate</th><th>Last run</th></tr></thead><tbody>{list.map((a) => <tr key={a.entity_id}><td><EntityChip e={{ id: a.entity_id, kind: 'agent', name: a.name }} /><div className="sub" style={{ marginTop: 3 }}>{a.models.join(', ') || 'Model not reported'}</div></td><td>{a.project_id}</td><td className="num"><Link to={keep(`/runs?agent=${encodeURIComponent(a.agent_id)}`)}>{num(a.runs)}</Link></td><td className="num">{a.failed ? <Link style={{ color: 'var(--critical)' }} to={keep(`/runs?agent=${encodeURIComponent(a.agent_id)}&status=failed`)}>{num(a.failed)}</Link> : 0}</td><td className="num nowrap">{duration(a.p50_ms)}</td><td className="num nowrap">{duration(a.p95_ms)}</td><td className="num nowrap">{a.input_tokens === null ? <span className="faint">{NA}</span> : `${compact(a.input_tokens)} / ${compact(a.output_tokens)}`}{a.input_tokens !== null && a.runs_without_tokens > 0 && <div className="sub">{plural(a.runs_without_tokens, 'run')} not counted</div>}</td><td className="num nowrap">{a.cost === null ? <span className="faint">Not available</span> : money(a.cost, a.currency)}{a.cost !== null && a.runs_without_cost > 0 && <div className="sub">{plural(a.runs_without_cost, 'run')} not priced</div>}</td><td className="nowrap">{when(a.last_run_at)}</td></tr>)}</tbody></table></div></section> : <Empty title="No agents ran in this time range">Choose a longer time range.</Empty>; }}</Load></div>;
}
