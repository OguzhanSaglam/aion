import { ArrowUpRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { last, Plot, Spark } from '../components/chart.tsx';
import { Strata } from '../components/strata.tsx';
import { IncidentStateMark, KindIcon, Load, Notice, Panel, SeverityMark, Status, Time } from '../components/ui.tsx';
import { duration, num, plural, when } from '../lib/format.ts';
import { useApi, useKeep, useScope } from '../lib/scope.tsx';
import type { Overview as Data, Topology } from '../lib/types.ts';
import { CircleCheck, CircleSlash, Clock } from 'lucide-react';

export function Overview() {
  const q = useApi<Data>('/overview', { timed: true });
  const topo = useApi<Topology>('/topology', { timed: true });
  const { ctx } = useScope();
  const keep = useKeep();
  const go = useNavigate();
  // A new organization has nothing to look at, so it starts with what to do.
  if (q.data && q.data.runs.total === 0 && q.data.health.length === 0 && q.data.incidents.length === 0 && ctx.permissions.includes('integrations:manage')) return <Navigate to={keep('/start')} replace />;
  return <Load q={q} height={560}>{(d) => <Body d={d} topo={topo} onOpen={(id) => void go(keep(`/infrastructure/${id}`))} />}</Load>;
}

/** The first line says how things are, in words. Numbers come after it. */
function headline(d: Data): { title: string; body: ReactNode } {
  const open = d.incidents.filter((i) => i.state === 'open' || i.state === 'acknowledged');
  const lead = open[0];
  if (lead) return { title: open.length === 1 ? `${lead.title}` : `${plural(open.length, 'open incident')}. Most severe: ${lead.title}`, body: <>Started {when(lead.started_at)}, {plural(lead.firing, 'alert')} firing.</> };
  if (d.runs.total === 0) return { title: 'No agent runs in this time range', body: 'Choose a longer range, or check that your agents are sending telemetry.' };
  if (d.runs.failed) return { title: `No open incidents. ${plural(d.runs.failed, 'run')} failed.`, body: `${num(d.runs.total)} runs in this time range.` };
  return { title: 'All agents are running normally', body: `${num(d.runs.total)} runs in this time range, none failed.` };
}

function Body({ d, topo, onOpen }: { d: Data; topo: ReturnType<typeof useApi<Topology>>; onOpen: (id: string) => void }) {
  const keep = useKeep();
  const h = headline(d);
  const lead = d.incidents.find((i) => i.state === 'open' || i.state === 'acknowledged');
  const [from, to] = [Date.parse(d.window.from), Date.parse(d.window.to)];
  const total = d.health.reduce((a, x) => a + x.n, 0);
  const ok = d.health.filter((x) => x.status === 'healthy').reduce((a, x) => a + x.n, 0);
  const bad = d.adapters.filter((a) => a.enabled && a.last_error);
  const util = new Map(d.gpus.map((g) => [g.id, last(g.series.points)]));
  // One line for the busiest device at each moment: "is anything saturated" matters here, not which one.
  const times = d.gpus[0]?.series.points.map((p) => p.t) ?? [];
  const peak = times.map((t, i) => { const v = d.gpus.map((g) => g.series.points[i]?.v ?? null).filter((x): x is number => x !== null); return { t, v: v.length ? Math.max(...v) : null }; });
  const top = (s: Data['queue_depth']['servers'][number]) => Math.max(-1, ...s.series.points.map((p) => p.v ?? -1));
  const queue = [...d.queue_depth.servers].sort((a, b) => top(b) - top(a)).find((s) => top(s) >= 0);
  return (
    <div className="page">
      <div className="page-head"><div className="grow"><h1>{h.title}</h1><p>{h.body}</p></div>{lead && <Link className="btn primary" to={keep(`/incidents/${lead.id}`)}>Open incident</Link>}</div>
      {bad.length > 0 && <Notice tone="warn">{bad.map((a) => a.id).join(', ')} {bad.length === 1 ? 'is' : 'are'} not collecting. Infrastructure state may be out of date. <Link to={keep('/integrations')}>View integrations</Link></Notice>}
      <div className="figures">
        <Figure to={keep('/runs?status=active')} label="Active runs" value={num(d.runs.active)} note={`${num(d.runs.total)} in range`} />
        <Figure to={keep('/runs?status=failed')} label="Failed runs" value={num(d.runs.failed)} note={d.runs.total ? `${((100 * d.runs.failed) / d.runs.total).toFixed(1)}% of runs` : 'No runs'} />
        <Figure to={keep('/runs')} label="Run time, 95th percentile" value={d.runs.p95_ms === null ? null : duration(d.runs.p95_ms)} note="Finished runs" />
        <Figure to={keep('/models')} label="Requests waiting" value={d.queue_depth.total === null ? null : num(d.queue_depth.total)} note={queue ? <Spark points={queue.series.points} height={18} /> : 'No model server connected'} />
        <Figure to={keep('/infrastructure')} label="Healthy resources" value={total ? `${ok} of ${total}` : null} note={total ? (ok === total ? 'As reported by your sources' : `${total - ok} need attention`) : 'No infrastructure connected'} />
      </div>
      <section className="stack">
        <div className="row between wrap"><h2>What is running, and on what</h2><Link className="small" to={keep('/topology')}>Open topology</Link></div>
        <Load q={topo} height={420}>{(t) => (t.nodes.length ? <Strata data={t} util={util} onSelect={(n) => onOpen(n.id)} /> : <p className="muted">Nothing was observed in this time range.</p>)}</Load>
      </section>
      <div className="cols">
        <div className="c7 stack" style={{ gap: 22 }}>
          <Panel title="Runs started">
            <Plot bars unit="count" from={from} to={to} height={176} label="Runs started over time" lines={[{ name: `started per ${d.throughput.bucket_seconds / 60} min`, points: d.throughput.points.map((p) => ({ t: p.t, v: p.started })) }]} />
          </Panel>
          <Panel title="Busiest GPU">
            {peak.some((p) => p.v !== null) ? <Plot unit="percent" max={100} from={from} to={to} height={176} label="Highest GPU utilization over time" lines={[{ name: 'highest utilization', points: peak }]} threshold={{ value: 95, label: 'Saturated, 95%' }} /> : <p className="muted">No GPU metrics. Connect a Prometheus server that scrapes the DCGM exporter.</p>}
          </Panel>
        </div>
        <div className="c5 stack" style={{ gap: 22 }}>
          <Panel title="Incidents" aside={<Link className="small" to={keep('/incidents')}>All incidents</Link>}>
            {d.incidents.length ? <ul className="stack">{d.incidents.slice(0, 4).map((i) => <li key={i.id}><Link to={keep(`/incidents/${i.id}`)} className="row top" style={{ color: 'inherit' }}><div className="grow"><div style={{ fontWeight: 550 }}>{i.title}</div><div className="row wrap" style={{ gap: 12, marginTop: 2 }}><SeverityMark severity={i.severity} /><IncidentStateMark state={i.state} /><span className="small faint">{when(i.started_at)}</span></div></div><ArrowUpRight size={15} aria-hidden style={{ color: 'var(--faint)', marginTop: 3 }} /></Link></li>)}</ul> : <p className="muted">None in progress.</p>}
          </Panel>
          <Panel title="Recent changes">
            {d.changes.length ? <ul className="stack">{d.changes.slice(0, 6).map((c) => <li key={c.key} className="row top"><span style={{ color: 'var(--muted)', paddingTop: 2 }}><KindIconSmall kind={c.entity_kind} /></span><Link className="grow wrap-any" style={{ color: 'inherit' }} to={keep(`/infrastructure/${c.entity_id}`)}>{c.message}</Link><span className="small faint nowrap">{when(c.at)}</span></li>)}</ul> : <p className="muted">No rollouts, restarts or node changes in this time range.</p>}
          </Panel>
          <Panel title="Sources" aside={<Link className="small" to={keep('/integrations')}>Integrations</Link>}>
            <ul className="stack tight">
              <li className="row between"><span>Agent telemetry</span>{d.ingestion.signals.length ? <span className="small muted">last <Time at={d.ingestion.signals.map((s) => s.last_at).sort().at(-1)} /></span> : <span className="small faint">Nothing in the last hour</span>}</li>
              {d.adapters.map((a) => <li key={a.id} className="row between"><span className="truncate">{a.id}</span>{!a.enabled ? <Status tone="none" icon={CircleSlash}>Paused</Status> : a.last_error ? <Status tone="crit" icon={CircleSlash} title={a.last_error}>Failing</Status> : a.last_success_at ? <Status tone="ok" icon={CircleCheck}><Time at={a.last_success_at} /></Status> : <Status tone="none" icon={Clock}>Waiting</Status>}</li>)}
            </ul>
          </Panel>
        </div>
      </div>
    </div>
  );
}
const KindIconSmall = ({ kind }: { kind: Data['changes'][number]['entity_kind'] }) => <span style={{ display: 'inline-flex', width: 15 }}><KindIcon kind={kind} /></span>;
export function Figure({ label, value, note, to }: { label: string; value: string | null; note?: ReactNode; to?: string }) {
  const inner = <><div className="label">{label}</div><div className={`value ${value === null ? 'na' : ''}`}>{value ?? 'Not available'}</div><div className="note">{note}</div></>;
  return to ? <Link className="figure" to={to}>{inner}</Link> : <div className="figure">{inner}</div>;
}
