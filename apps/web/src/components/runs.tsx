import { AlertOctagon, Bot, Box, BrainCircuit, CornerDownRight, GitBranch, Hammer, type LucideIcon, Plug, RotateCw, Search, ShieldCheck, Workflow } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { clockSec, compact, dateTime, duration, KIND, NA, REL, when } from '../lib/format.ts';
import { useKeep } from '../lib/scope.tsx';
import type { GraphNode, Relationship, RunItem, SpanCategory, TimelineItem } from '../lib/types.ts';
import { Certainty, EntityChip, Modal, RunState, Time } from './ui.tsx';

export function RunTable({ items: all, impact, compact: small, first }: { items: RunItem[]; impact?: boolean; compact?: boolean; first?: number }) {
  const [open, setOpen] = useState(false);
  const items = first && !open ? all.slice(0, first) : all;
  const keep = useKeep();
  const go = useNavigate();
  return (
    <><div className="table-wrap"><table>
      <thead><tr><th>Status</th><th>Agent</th><th>Run</th><th>Started</th><th className="num">Duration</th>{!small && <><th>Model</th><th className="num">Tokens in / out</th><th className="num">Tools</th></>}<th>Ran on</th>{impact && <th>Link</th>}</tr></thead>
      <tbody>{items.map((r) => { const to = keep(`/runs/${encodeURIComponent(r.run.id)}`); return (
        <tr key={r.run.id} className="link" onClick={(e) => { if (!(e.target as HTMLElement).closest('a')) void go(to); }}>
          <td><RunState status={r.run.status} /></td>
          <td><span style={{ fontWeight: 550 }}>{r.agent_name}</span>{r.run.agent_version && !small && <div className="sub">{r.run.agent_version}</div>}</td>
          <td><Link className="mono" to={to}>{r.run.id}</Link>{r.run.parent_run_id && <div className="sub">Delegated</div>}</td>
          <td className="num" style={{ textAlign: 'left' }}><span className="nowrap" title={dateTime(r.run.started_at)}>{when(r.run.started_at)}</span></td>
          <td className="num nowrap">{r.duration_ms === null ? <span className="faint">No end reported</span> : duration(r.duration_ms)}</td>
          {!small && <><td className="nowrap">{r.run.model_name ?? <span className="faint">{NA}</span>}</td>
            <td className="num nowrap">{r.run.input_tokens === null && r.run.output_tokens === null ? <span className="faint">{NA}</span> : `${compact(r.run.input_tokens)} / ${compact(r.run.output_tokens)}`}</td><td className="num">{r.tool_calls}</td></>}
          <td><PlacementCell r={r} /></td>
          {impact && r.impact && <td className="nowrap small muted">{r.impact.candidate ? 'Candidate' : `${Math.round(r.impact.confidence * 100)}%`}</td>}
        </tr>); })}</tbody>
    </table></div>{first && all.length > first && !open && <div style={{ padding: '10px 18px 8px' }}><button type="button" className="btn" onClick={() => setOpen(true)}>Show all {all.length} runs</button></div>}</>
  );
}
function PlacementCell({ r }: { r: RunItem }) {
  const [p] = r.placement;
  if (!p) return <span className="faint">Location not reported</span>;
  if (p.candidate) return <span className="muted">{r.placement.length} candidates</span>;
  return <><div className="nowrap">{p.node ?? p.pod}</div>{p.node && <div className="sub truncate" style={{ maxWidth: 190 }}>{p.pod}</div>}</>;
}

/** The chain from a run to the hardware beneath it. The line between two hops shows how that link is known. */
export function PathRibbon({ label, hops, edges, tail }: { tail?: string; label: string; hops: { id: string; kind: GraphNode['kind']; name: string; status?: GraphNode['status'] }[]; edges: Relationship[] }) {
  const [open, setOpen] = useState<Relationship | null>(null);
  const between = (a: string, b: string) => edges.find((e) => (e.from_entity_id === a && e.to_entity_id === b) || (e.from_entity_id === b && e.to_entity_id === a));
  return (
    <div className="path-row"><span className="label">{label}</span>
      <div className="path">{hops.map((h, i) => { const e = i > 0 ? between(hops[i - 1]!.id, h.id) : undefined; return (
        <span className="hop" key={h.id}>{i > 0 && (e ? <button type="button" className="link" aria-label={`How this link is known: ${REL[e.relationship_type]}, ${Math.round(e.confidence * 100)}%`} onClick={() => setOpen(e)}><svg width="34" height="10" aria-hidden><path className={`link-line ${e.resolution_method}`} d="M2 5h30" /></svg></button> : <span style={{ padding: '6px 3px' }}><svg width="34" height="10" aria-hidden><path className="link-line deterministic" d="M2 5h30" /></svg></span>)}<EntityChip e={h} /></span>); })}{tail && <span className="small muted" style={{ marginLeft: 8 }}>{tail}</span>}</div>
      <EdgeModal edge={open} onClose={() => setOpen(null)} />
    </div>
  );
}
export function EdgeModal({ edge, onClose }: { edge: Relationship | null; onClose: () => void }) {
  return <Modal open={edge !== null} onClose={onClose} title={edge ? `Link: ${REL[edge.relationship_type]}` : ''}>{edge && <dl className="kv"><dt>Certainty</dt><dd><Certainty method={edge.resolution_method} confidence={edge.confidence} /></dd><dt>Valid from</dt><dd><Time at={edge.valid_from} relative={false} /></dd><dt>Valid to</dt><dd>{edge.valid_to ? <Time at={edge.valid_to} relative={false} /> : 'Still active'}</dd><dt>Last observed</dt><dd><Time at={edge.observed_at} /></dd><dt>Source</dt><dd>{edge.source}</dd><dt>Evidence</dt><dd>{edge.evidence_refs.length ? edge.evidence_refs.map((x) => <div key={x} className="mono small">{x}</div>) : 'None recorded'}</dd></dl>}</Modal>;
}

const CAT: Record<SpanCategory, [LucideIcon, string]> = { run: [Bot, 'Run'], task: [Workflow, 'Task'], step: [Workflow, 'Step'], model: [BrainCircuit, 'Model call'], tool: [Hammer, 'Tool call'], mcp: [Plug, 'MCP call'], handoff: [GitBranch, 'Handoff'], retry: [RotateCw, 'Retry back-off'], memory: [Search, 'Memory lookup'], guardrail: [ShieldCheck, 'Guardrail'], lifecycle: [Workflow, 'Lifecycle'], other: [Box, 'Other'] };
const COLOR: Partial<Record<SpanCategory, string>> = { model: 'var(--phase-model)', tool: 'var(--phase-tool)', mcp: 'var(--phase-tool)', handoff: 'var(--phase-delegated)', retry: 'var(--phase-retry)' };

export function Waterfall({ items, from, to, focus }: { items: TimelineItem[]; from: number; to: number; focus?: string | null }) {
  const [open, setOpen] = useState<string | null>(focus ?? null);
  const span = Math.max(1, to - from);
  const kids = Map.groupBy(items, (i) => i.parent_span_id ?? '');
  const ids = new Set(items.map((i) => i.span_id));
  const rows: { i: TimelineItem; depth: number }[] = [];
  const walk = (list: TimelineItem[], depth: number) => { for (const i of list) { if (i.category === 'lifecycle') continue; rows.push({ i, depth }); if (depth < 12) walk(kids.get(i.span_id) ?? [], depth + 1); } };
  walk(items.filter((i) => !i.parent_span_id || !ids.has(i.parent_span_id)), 0);
  if (!rows.length) return <p className="muted" style={{ padding: '6px 18px 14px' }}>The run has started, but no finished step has arrived yet.</p>;
  return (
    <div className="wf">{rows.map(({ i, depth }) => {
      const [I, label] = CAT[i.category];
      const start = Date.parse(i.started_at);
      const left = ((start - from) / span) * 100;
      const width = (i.duration_ms / span) * 100;
      const wait = i.queue_wait_ms ? Math.min(100, (i.queue_wait_ms / Math.max(1, i.duration_ms)) * 100) : 0;
      const isOpen = open === i.span_id;
      const outside = left + width > 78;
      const name = i.target && i.category !== 'model' ? i.target.split('.')[0] : i.model ?? (i.attributes['aion.step.name'] as string | undefined) ?? (i.category === 'other' ? i.name : label);
      return <div key={i.span_id}>
        <button type="button" className="wf-row" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : i.span_id)}>
          <span className="wf-name" style={{ paddingLeft: Math.min(depth, 6) * 13 }}>{i.status === 'error' ? <AlertOctagon aria-label="Failed" style={{ color: 'var(--critical)' }} /> : <I aria-hidden />}<span className="truncate">{name}</span><span className="faint tiny hide-sm nowrap">{name === label ? '' : i.category === 'other' ? i.name : label}</span></span>
          <span className="wf-lane">
            <span className="wf-bar" style={{ left: `${left}%`, width: `${Math.max(width, 0.25)}%`, background: COLOR[i.category] ?? 'var(--phase-orchestration)', ...(i.status === 'error' ? { boxShadow: '0 0 0 1.5px var(--critical)' } : {}), ...(i.category === 'run' ? { opacity: 0.55 } : {}) }}>{wait > 0 && <span style={{ width: `${wait}%`, background: 'var(--phase-queue_wait)', borderRight: wait < 100 ? '2px solid var(--surface-1)' : 0 }} />}</span>
            <span className="wf-dur" style={outside ? (left > 20 ? { right: `${100 - left}%` } : { right: 0, color: 'var(--text)' }) : { left: `${left + width}%` }}>{duration(i.duration_ms)}</span>
          </span>
        </button>
        {isOpen && <SpanDetail i={i} label={label} />}
      </div>;
    })}</div>
  );
}
function SpanDetail({ i, label }: { i: TimelineItem; label: string }) {
  const rows: [string, ReactNode][] = [['Type', label], ['Started', clockSec(i.started_at)], ['Duration', duration(i.duration_ms)]];
  if (i.target) rows.push(['Target', <span className="mono" key="t">{i.target}</span>]);
  if (i.category === 'model') rows.push(['Model', i.model ?? NA], ['Queue wait', duration(i.queue_wait_ms)], ['Time to first token', duration(i.ttft_ms)], ['Tokens', i.input_tokens === null && i.output_tokens === null ? NA : `${compact(i.input_tokens)} in, ${compact(i.output_tokens)} out`]);
  if (i.status === 'error') rows.push(['Error', <span key="e" style={{ color: 'var(--critical)' }}>{[i.error_type, i.error_message].filter(Boolean).join(': ') || 'Failed without a reason'}</span>]);
  const extra = Object.entries(i.attributes).filter(([k]) => !['server.address', 'server.port', 'error.type', 'gen_ai.tool.name', 'mcp.method.name'].includes(k));
  return <div className="wf-detail"><dl className="kv">{rows.map(([k, v]) => <Pair key={k} k={k} v={v} />)}{extra.map(([k, v]) => <Pair key={k} k={k} v={<span className="mono">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</span>} />)}<Pair k="Source span" v={<span className="mono">{i.trace_id} / {i.span_id}</span>} /></dl></div>;
}
const Pair = ({ k, v }: { k: string; v: ReactNode }) => <><dt>{k}</dt><dd>{v}</dd></>;

export function GraphList({ nodes }: { nodes: GraphNode[] }) {
  return <ul className="stack tight">{nodes.map((n) => <li key={n.id} className="row wrap" style={{ paddingLeft: Math.min(n.depth - 1, 5) * 18 }}><CornerDownRight size={13} aria-hidden style={{ color: 'var(--faint)' }} /><EntityChip e={n} /><span className="small muted">{KIND[n.kind]}{n.candidate ? ', candidate' : `, ${Math.round(n.confidence * 100)}%`}</span></li>)}</ul>;
}
