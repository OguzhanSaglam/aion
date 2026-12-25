import { type CSSProperties, useMemo, useState } from 'react';
import { KIND, plural, shortName } from '../lib/format.ts';
import type { Topology, TopologyEdge, TopologyNode } from '../lib/types.ts';
import { useWidth } from './chart.tsx';
import { CertaintyLegend, Glyph } from './ui.tsx';

/**
 * Toagis XV's main picture: a cross-section of the running system. Agents on top, the services they call
 * below them, and at the bottom the machines, drawn as bays that physically hold their pods and GPUs.
 * Placement is shown by position, so lines are left for what matters: who depends on whom, and how
 * that is known.
 */
type Tone = '' | 's-warn' | 's-crit';
interface Placed { node: TopologyNode; x: number; y: number; w: number; h: number; bay?: string }
interface Wire { id: string; d: string; from: string; to: string; method: string; via: string[] }
const SERVICE = new Set(['model_endpoint', 'mcp_server', 'database', 'cache', 'message_broker']);
const AGENT_H = 46; const SERVICE_H = 38; const POD_H = 28; const GPU_H = 30; const GAP = 12;
const toneOf = (n: TopologyNode): Tone => (n.status === 'critical' || n.status === 'unreachable' ? 's-crit' : n.active_alerts > 0 ? 's-warn' : n.status === 'degraded' || n.status === 'stale' ? 's-warn' : '');

export interface StrataFilter { tools?: boolean; ended?: boolean; activeOnly?: boolean }

export function layout(t: Topology, width: number, f: StrataFilter = {}) {
  const byId = new Map(t.nodes.map((n) => [n.id, n]));
  const out = (type: string, from?: string) => t.edges.filter((e) => e.type === type && (!from || e.from === from));
  // A model server and its endpoint are one thing to the reader: draw the endpoint, wearing the server's alerts.
  const merged = new Map<string, string>();
  for (const e of out('SERVED_BY')) merged.set(e.to, e.from);
  const face = (id: string) => merged.get(id) ?? id;
  const tone = (n: TopologyNode): Tone => { const own = toneOf(n); if (own || n.kind !== 'model_endpoint') return own; const s = out('SERVED_BY', n.id).map((e) => byId.get(e.to)).find(Boolean); return s ? toneOf(s) : ''; };

  let agents = t.nodes.filter((n) => n.kind === 'agent').sort((a, b) => b.runs - a.runs);
  const hiddenAgents = Math.max(0, agents.length - 9);
  agents = agents.slice(0, 9);
  const agentIds = new Set(agents.map((a) => a.id));
  const usedServices = new Set(t.edges.filter((e) => e.type === 'CALLS' && agentIds.has(e.from)).map((e) => e.to));
  const pods = t.nodes.filter((n) => n.kind === 'pod' && (f.ended || n.status !== 'terminated'));
  const podIds = new Set(pods.map((p) => p.id));
  for (const e of out('CONNECTS_TO')) if (podIds.has(e.from)) usedServices.add(e.to);
  const services = t.nodes.filter((n) => (SERVICE.has(n.kind) || (f.tools && n.kind === 'tool')) && usedServices.has(n.id));
  const home = new Map<string, string>();
  for (const e of out('SCHEDULED_ON')) if (!home.has(e.from) || e.valid_to === null) home.set(e.from, e.to);
  for (const e of [...out('CONTAINS'), ...t.edges.filter((x) => x.type === 'RUNS_AS' && byId.get(x.to)?.kind === 'host')]) if (byId.get(e.to)?.kind === 'gpu_device') home.set(e.to, e.from);
  const active = new Set(t.edges.filter((e) => e.type === 'RUNS_AS' || e.type === 'DEPLOYED_AS').map((e) => e.to));
  let machines = t.nodes.filter((n) => (n.kind === 'node' || (n.kind === 'host' && t.edges.some((e) => e.type === 'RUNS_AS' && e.to === n.id))) && n.status !== 'terminated');
  if (f.activeOnly) machines = machines.filter((m) => pods.some((p) => home.get(p.id) === m.id && active.has(p.id)));
  machines.sort((a, b) => Number(t.nodes.some((g) => g.kind === 'gpu_device' && home.get(g.id) === a.id)) - Number(t.nodes.some((g) => g.kind === 'gpu_device' && home.get(g.id) === b.id)) || a.name.localeCompare(b.name));
  const names = Map.groupBy(pods, (p) => p.group ?? p.name);
  const twice = new Set([...names].filter(([, l]) => new Set(l.map((p) => p.labels.namespace)).size > 1).map(([n]) => n));
  const hiddenMachines = Math.max(0, machines.length - 12);
  machines = machines.slice(0, 12);

  const held = new Map(machines.map((m) => [m.id, {
    p: pods.filter((p) => home.get(p.id) === m.id).sort((a, b) => Number(active.has(b.id)) - Number(active.has(a.id)) || a.name.localeCompare(b.name)),
    g: t.nodes.filter((n) => n.kind === 'gpu_device' && home.get(n.id) === m.id && n.status !== 'terminated').sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })),
  }]));
  // A machine is as wide as what it holds: idle ones stay narrow, busy ones get a second column of pods.
  const weight = (m: TopologyNode) => { const { p, g } = held.get(m.id)!; return p.length > 4 ? 1.9 : p.length || g.length ? 1.15 : 0.7; };
  // On a narrow screen the picture scrolls sideways instead of folding, so lines never cross a machine they do not enter.
  const W = Math.max(width, 780, Math.min(1240, machines.reduce((a, m) => a + weight(m) * 168 + 18, 0)));

  const cells: Placed[] = [];
  const at = new Map<string, Placed>();
  const place = (p: Placed) => { cells.push(p); at.set(p.node.id, p); };
  const line = (list: TopologyNode[], y: number, h: number, maxW: number) => { const w = Math.min(maxW, (W - GAP * (list.length - 1)) / Math.max(1, list.length)); const free = W - w * list.length; const gap = list.length > 1 ? Math.min(free / (list.length - 1), 56) : 0; const used = w * list.length + gap * (list.length - 1); list.forEach((node, i) => { place({ node, x: (W - used) / 2 + i * (w + gap), y, w, h }); }); };

  // Machines first, then order the rows above them by where their lines go, which keeps crossings down.
  const rows: TopologyNode[][] = [[]];
  let room = W;
  for (const m of machines) { const need = weight(m) * 168; if (room < need && rows.at(-1)!.length) { rows.push([]); room = W; } rows.at(-1)!.push(m); room -= need + 18; }
  const bayX = new Map<string, number>();
  const bayAt = new Map<string, { x: number; w: number }>();
  for (const row of rows) {
    const sum = row.reduce((a, m) => a + weight(m), 0);
    let x = 0;
    for (const m of row) { const w = Math.min(((W - 18 * (row.length - 1)) * weight(m)) / sum, 620); bayAt.set(m.id, { x, w }); bayX.set(m.id, x + w / 2); x += w + 18; }
  }
  const centre = (ids: string[]) => { const xs = ids.map((id) => bayX.get(home.get(id) ?? id)).filter((v): v is number => v !== undefined); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : W; };
  const targets = (id: string): string[] => [...out('SERVED_BY', id).flatMap((e) => out('DEPLOYED_AS', e.to)), ...out('DEPLOYED_AS', id)].map((e) => e.to).filter((x) => podIds.has(x));
  const serviceX = new Map(services.map((s) => [s.id, centre(targets(s.id))]));
  services.sort((a, b) => serviceX.get(a.id)! - serviceX.get(b.id)!);
  agents.sort((a, b) => centre(out('RUNS_AS', a.id).map((e) => e.to)) - centre(out('RUNS_AS', b.id).map((e) => e.to)) || a.name.localeCompare(b.name));
  line(agents, 0, AGENT_H, 188);
  const serviceY = AGENT_H + 74;
  line(services, serviceY, SERVICE_H, 196);
  let y = (services.length ? serviceY + SERVICE_H : AGENT_H) + 72;
  const bays: (Placed & { empty: boolean; more: number })[] = [];
  for (const row of rows) {
    if (!row.length) continue;
    const shape = row.map((m) => { const { p, g } = held.get(m.id)!; const { x, w } = bayAt.get(m.id)!; const cols = p.length > 4 && w > 300 ? 2 : 1; const shown = p.slice(0, cols * 7); return { m, x, w, cols, g, shown, more: p.length - shown.length, tall: 42 + Math.ceil(shown.length / cols) * (POD_H + 6) + (p.length > shown.length ? 20 : 0) + (g.length ? GPU_H + 16 : 6) }; });
    const tall = Math.max(...shape.map((k) => k.tall), 78);
    for (const { m, x, w, cols, g, shown, more } of shape) {
      const bay = { node: m, x, y, w, h: tall, empty: !shown.length, more };
      bays.push(bay);
      at.set(m.id, bay);
      const pw = (w - 44 - (cols - 1) * 24) / cols;
      shown.forEach((node, k) => { place({ node, x: x + 22 + (k % cols) * (pw + 24), y: y + 38 + Math.floor(k / cols) * (POD_H + 6), w: pw, h: POD_H, bay: m.id }); });
      const gn = Math.min(g.length, 4);
      const gw = (w - 44 - 8 * (gn - 1)) / Math.max(1, gn);
      g.slice(0, 4).forEach((node, k) => { place({ node, x: x + 22 + k * (gw + 8), y: y + tall - GPU_H - 12, w: gw, h: GPU_H, bay: m.id }); });
    }
    y += tall + 22;
  }

  // Lines into a machine enter through its left gutter and turn into the pod, like a cable tray.
  const wires: Wire[] = [];
  const add = (e: TopologyEdge, from: string, to: string, via: string[] = []) => {
    const a = at.get(from);
    const b = at.get(to);
    if (!a || !b || a === b) return;
    const ax = a.x + a.w / 2;
    let d: string;
    if (a.bay && a.bay === b.bay) { const gx = a.x + a.w + 10; const top = b.y; const bx = b.x + b.w / 2; d = `M${a.x + a.w} ${a.y + a.h / 2}H${gx - 4}Q${gx} ${a.y + a.h / 2} ${gx} ${a.y + a.h / 2 + 4}V${top - 10}Q${gx} ${top - 6} ${gx - 4} ${top - 6}H${bx + (bx < gx ? 4 : -4)}Q${bx} ${top - 6} ${bx} ${top - 2}V${top}`; }
    else if (b.bay) { const bay = at.get(b.bay)!; const gx = b.x - 11; const sy = a.y + a.h; const mid = (sy + bay.y) / 2; const py = b.y + b.h / 2; d = `M${ax} ${sy}C${ax} ${mid} ${gx} ${mid} ${gx} ${bay.y}V${py - 5}Q${gx} ${py} ${gx + 5} ${py}H${b.x}`; }
    else if (Math.abs(a.y - b.y) < 4) { const [l, r] = a.x < b.x ? [a, b] : [b, a]; const x1 = l.x + l.w / 2 + 14; const x2 = r.x + r.w / 2 - 14; const yy = l.y + l.h; d = `M${x1} ${yy}C${x1} ${yy + 26} ${x2} ${yy + 26} ${x2} ${yy}`; }
    else { const sy = a.y + a.h; const mid = (sy + b.y) / 2; const bx = b.x + b.w / 2; d = `M${ax} ${sy}C${ax} ${mid} ${bx} ${mid} ${bx} ${b.y}`; }
    wires.push({ id: `${e.id}:${to}`, d, from, to, method: e.candidate ? 'heuristic' : e.method, via: [e.id, ...via] });
  };
  for (const e of t.edges) {
    if (e.type === 'CALLS' || e.type === 'RUNS_AS') add(e, e.from, e.to);
    else if (e.type === 'DEPLOYED_AS') { const from = face(e.from); add(e, from, e.to, from === e.from ? [] : out('SERVED_BY', from).map((x) => x.id)); }
    else if (e.type === 'USES_DEVICE') add(e, e.from, e.to);
    else if (e.type === 'CONNECTS_TO') { const owner = t.edges.find((x) => x.type === 'DEPLOYED_AS' && x.to === e.from && byId.get(x.from)?.kind === 'mcp_server'); if (owner && podIds.has(e.from)) add(e, owner.from, e.to); }
  }
  const layers = [...(agents.length ? [{ name: 'Agents', y: AGENT_H / 2 }] : []), ...(services.length ? [{ name: 'Services they call', y: serviceY + SERVICE_H / 2 }] : []), ...(bays[0] ? [{ name: 'Machines, with their pods and GPUs', y: bays[0].y + bays[0].h / 2 }] : [])];
  return { layers, twice, W, height: machines.length ? Math.max(y - 22, 120) : y - 66, cells, bays, wires: [...new Map(wires.map((x) => [`${x.from}>${x.to}`, x])).values()], tone, hiddenAgents, hiddenMachines };
}

/** Everything upstream and downstream of one cell, following lines in one direction at a time. */
export function connected(id: string, wires: { from: string; to: string }[], held: Map<string, string[]>): Set<string> {
  const seen = new Set([id]);
  const go = (start: string[], next: (x: string) => string[]) => { const q = [...start]; while (q.length) for (const n of next(q.pop()!)) if (!seen.has(n)) { seen.add(n); q.push(n); } };
  const inside = held.get(id) ?? [];
  for (const i of inside) seen.add(i);
  go([id, ...inside], (x) => wires.filter((w) => w.to === x).map((w) => w.from));
  go([id, ...inside], (x) => wires.filter((w) => w.from === x).map((w) => w.to));
  return seen;
}

export function Strata({ data, util, selected, onSelect, filter, zoomable }: { data: Topology; util?: Map<string, number | null>; selected?: string | null; onSelect: (n: TopologyNode) => void; filter?: StrataFilter; zoomable?: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  // Layer names stand in a margin of their own where there is room for one.
  const margin = width > 1000 ? 112 : 0;
  const l = useMemo(() => layout(data, width - 4 - margin, filter), [data, width, margin, filter]);
  const held = useMemo(() => { const m = new Map<string, string[]>(); for (const c of l.cells) if (c.bay) m.set(c.bay, [...(m.get(c.bay) ?? []), c.node.id]); return m; }, [l]);
  const focus = hover ?? selected ?? null;
  const lit = useMemo(() => (focus ? connected(focus, l.wires, held) : null), [focus, l, held]);
  // Without a selection, trouble picks the focus: lines from an alerting resource up to the agents that depend on it.
  const hot = useMemo(() => {
    const m = new Map<string, Tone>();
    for (const c of l.cells) {
      if (c.node.kind === 'agent') continue;
      const t = l.tone(c.node);
      if (!t) continue;
      const q = [c.node.id];
      const seen = new Set(q);
      while (q.length) { const x = q.pop()!; for (const w of l.wires) if (w.to === x) { if (m.get(w.id) !== 's-crit') m.set(w.id, t); if (!seen.has(w.from)) { seen.add(w.from); q.push(w.from); } } }
    }
    return m;
  }, [l]);
  const cls = (n: TopologyNode) => `${l.tone(n)} ${lit ? (lit.has(n.id) ? '' : 'dim') : ''} ${selected === n.id ? 'lit' : ''} ${n.status === 'terminated' ? 'ended' : ''}`;
  const events = (n: TopologyNode) => ({ onMouseEnter: () => setHover(n.id), onMouseLeave: () => setHover(null), onFocus: () => setHover(n.id), onBlur: () => setHover(null), onClick: () => onSelect(n), 'aria-pressed': selected === n.id, title: `${KIND[n.kind]}: ${n.name}${n.source_status ? ` (${n.source_status})` : ''}` });
  const wrap: CSSProperties = { width: (l.W + margin) * zoom, height: (l.height + 4) * zoom };
  return (
    <div>
      <div className="strata" ref={ref}>
        <div style={wrap}><div className="plane" style={{ width: l.W, height: l.height, marginLeft: margin * zoom, transform: `scale(${zoom})` }}>
          {margin > 0 && l.layers.map((x) => <span key={x.name} className="stratum" style={{ left: -margin, top: x.y, translate: '0 -50%' }}>{x.name}</span>)}
          {l.bays.map((b) => <div key={b.node.id} className={`bay ${toneOf(b.node)}`} style={{ left: b.x, top: b.y, width: b.w, height: b.h, opacity: lit && !lit.has(b.node.id) && !(held.get(b.node.id) ?? []).some((x) => lit.has(x)) ? 0.4 : 1 }}><button type="button" className="head" {...events(b.node)}><span className="truncate">{b.node.name}</span>{toneOf(b.node) && <Glyph tone={toneOf(b.node) === 's-crit' ? 'crit' : 'warn'} label="Needs attention" />}</button>{b.empty && <p>No agent work here</p>}{b.more > 0 && <p style={{ inset: 'auto 12px 48px 22px' }}>{plural(b.more, 'more pod')}</p>}</div>)}
          <svg className="wires" width={l.W} height={l.height} aria-hidden>{[...l.wires].sort((a, b) => Number(hot.has(a.id)) - Number(hot.has(b.id))).map((w) => { const on = lit ? lit.has(w.from) && lit.has(w.to) : false; const h = hot.get(w.id); return <path key={w.id} d={w.d} className={`wire ${w.method} ${lit ? (on ? (h ? (h === 's-crit' ? 'hot-crit' : 'hot-warn') : 'lit') : 'dim') : h ? (h === 's-crit' ? 'hot-crit' : 'hot-warn') : ''}`} />; })}</svg>
          {l.cells.map(({ node: n, x, y, w, h }) => {
            const style = { left: x, top: y, width: w, height: h };
            if (n.kind === 'gpu_device') { const u = util?.get(n.id) ?? null; return <button type="button" key={n.id} className={`cell gpu-cell ${cls(n)}`} style={style} {...events(n)}>{u !== null && <span className="fill" style={{ width: `${u}%` }} />}<span className="t truncate">{w > 84 ? 'GPU ' : ''}{String(n.labels.index ?? n.name.split(' ').at(-1))}</span><span className="d num">{u === null ? '' : `${Math.round(u)}%`}</span></button>; }
            if (n.kind === 'agent') return <button type="button" key={n.id} className={`cell agent ${cls(n)}`} style={style} {...events(n)}><span className="t truncate">{n.name}</span><span className="d truncate">{plural(n.runs, 'run')}{n.failed > 0 && <>, <span className="fail">{n.failed} failed</span></>}</span></button>;
            return <button type="button" key={n.id} className={`cell ${cls(n)}`} style={style} {...events(n)}><span className="grow truncate t">{n.kind === 'pod' ? (n.group ?? n.name) : shortName(n.kind, n.name)}</span>{n.kind === 'pod' && l.twice.has(n.group ?? n.name) && <span className="d truncate">{String(n.labels.namespace ?? '')}</span>}{n.kind !== 'pod' && w > 150 && <span className="d hide-sm">{n.kind === 'model_endpoint' ? 'Model' : n.kind === 'mcp_server' ? 'MCP server' : KIND[n.kind]}</span>}</button>;
          })}
        </div></div>
      </div>
      <div className="legend" style={{ marginTop: 16 }}>
        <CertaintyLegend />
        {(l.hiddenAgents > 0 || l.hiddenMachines > 0) && <span>Not shown: {[l.hiddenAgents && plural(l.hiddenAgents, 'agent'), l.hiddenMachines && plural(l.hiddenMachines, 'machine')].filter(Boolean).join(', ')}. Use the list to see all.</span>}
        {zoomable && <span style={{ marginLeft: 'auto' }}><button type="button" className="btn" aria-label="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom((z) => Math.max(0.5, z - 0.2))}>−</button><button type="button" className="btn" aria-label="Zoom in" disabled={zoom >= 2} onClick={() => setZoom((z) => Math.min(2, z + 0.2))}>+</button></span>}
      </div>
    </div>
  );
}
