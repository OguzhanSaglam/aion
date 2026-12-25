import type { ReactNode } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { last, Plot } from '../components/chart.tsx';
import { Strata } from '../components/strata.tsx';
import { Figure, IncidentStateMark, Load, Notice, PageHead, Section, SeverityMark, Status, Time } from '../components/ui.tsx';
import { duration, num, plural, sourceName, when } from '../lib/format.ts';
import { useApi, useKeep, useScope } from '../lib/scope.tsx';
import type { Overview as Data, Topology } from '../lib/types.ts';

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
  return (
    <div className="page">
      <PageHead title={h.title} actions={lead && <Link className="btn primary" to={keep(`/incidents/${lead.id}`)}>Open incident</Link>}><p>{h.body}</p></PageHead>
      {bad.length > 0 && <Notice tone="warn">{bad.map((a) => sourceName(a.id)).join('; ')} {bad.length === 1 ? 'is' : 'are'} not collecting. Infrastructure state may be out of date. <Link to={keep('/integrations')}>View integrations</Link></Notice>}
      <div className="figures">
        <Figure to={keep('/runs?status=active')} label="Active runs" value={num(d.runs.active)} note={`${num(d.runs.total)} in range`} />
        <Figure to={keep('/runs?status=failed')} label="Failed runs" value={num(d.runs.failed)} bad={d.runs.failed > 0} note={d.runs.total ? `${((100 * d.runs.failed) / d.runs.total).toFixed(1)}% of runs` : 'No runs'} />
        <Figure to={keep('/runs')} label="Run time, 95th percentile" value={d.runs.p95_ms === null ? null : duration(d.runs.p95_ms)} note="Finished runs" />
        <Figure to={keep('/models')} label="Requests waiting" value={d.queue_depth.total === null ? null : num(d.queue_depth.total)} note={d.queue_depth.total === null ? 'No model server connected' : 'In model server queues'} />
        <Figure to={keep('/infrastructure')} label="Healthy resources" value={total ? `${ok} of ${total}` : null} note={total ? (ok === total ? 'As reported by your sources' : `${total - ok} need attention`) : 'No infrastructure connected'} />
      </div>
      <Section title="What is running, and on what" aside={<Link to={keep('/topology')}>Open topology</Link>}>
        <Load q={topo} height={420}>{(t) => (t.nodes.length ? <Strata data={t} util={util} onSelect={(n) => onOpen(n.id)} /> : <p className="muted">Nothing was observed in this time range.</p>)}</Load>
      </Section>
      <div className="cols">
        <Section className="c6" title={`Runs started, per ${d.throughput.bucket_seconds / 60} minutes`}>
          <Plot bars unit="count" from={from} to={to} height={190} label="Runs started over time" lines={[{ name: 'started', color: 'var(--accent)', points: d.throughput.points.map((p) => ({ t: p.t, v: p.started })) }]} />
        </Section>
        <Section className="c6" title="Busiest GPU">
          {peak.some((p) => p.v !== null) ? <Plot unit="percent" max={100} from={from} to={to} height={190} label="Highest GPU utilization over time" lines={[{ name: 'highest utilization', color: 'var(--accent)', points: peak }]} threshold={{ value: 95, label: 'Saturated, 95%' }} /> : <p className="muted">No GPU metrics. Connect a Prometheus server that scrapes the DCGM exporter.</p>}
        </Section>
        <Section className="c4" title="Incidents" aside={<Link to={keep('/incidents')}>All incidents</Link>}>
          {d.incidents.length ? <ul className="lines">{d.incidents.slice(0, 4).map((i) => <li key={i.id}><Link className="ent" to={keep(`/incidents/${i.id}`)}>{i.title}</Link><div className="links" style={{ marginTop: 3 }}><SeverityMark severity={i.severity} /><IncidentStateMark state={i.state} /><span className="faint">{when(i.started_at)}</span></div></li>)}</ul> : <p className="muted">None in progress.</p>}
        </Section>
        <Section className="c4" title="Recent changes">
          {d.changes.length ? <ul className="lines">{d.changes.slice(0, 5).map((c) => <li key={c.key} className="row top between"><Link className="wrap-any" style={{ color: 'inherit' }} to={keep(`/infrastructure/${c.entity_id}`)}>{c.message}</Link><span className="faint nowrap">{when(c.at)}</span></li>)}</ul> : <p className="muted">No rollouts, restarts or node changes in this time range.</p>}
        </Section>
        <Section className="c4" title="Sources" aside={<Link to={keep('/integrations')}>Integrations</Link>}>
          <ul className="lines">
            <li className="row between"><span>Agent telemetry</span>{d.ingestion.signals.length ? <span className="muted">Received <Time at={d.ingestion.signals.map((s) => s.last_at).sort().at(-1)} /></span> : <span className="faint">Nothing in the last hour</span>}</li>
            {d.adapters.map((a) => <li key={a.id} className="row between"><span className="truncate">{sourceName(a.id)}</span>{!a.enabled ? <Status tone="none">Paused</Status> : a.last_error ? <Status tone="crit" title={a.last_error}>Failing</Status> : a.last_success_at ? <span className="muted">Collected <Time at={a.last_success_at} /></span> : <Status tone="none">Waiting</Status>}</li>)}
          </ul>
        </Section>
      </div>
    </div>
  );
}
