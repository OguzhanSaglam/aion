import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { MetricChart, PhaseBar, Plot } from '../components/chart.tsx';
import { Waterfall } from '../components/runs.tsx';
import { connected, layout, Strata } from '../components/strata.tsx';
import { Modal } from '../components/ui.tsx';
import { duration, metric, money, num, shortName } from '../lib/format.ts';
import type { MetricSeries, TimelineItem, Topology, TopologyEdge, TopologyNode } from '../lib/types.ts';

const T = Date.UTC(2026, 0, 1, 10);
const series = (o: Partial<MetricSeries> = {}): MetricSeries => ({ key: 'cpu', title: 'CPU', unit: 'percent', entity_id: 'e', labels: {}, points: [{ t: T, v: 10 }, { t: T + 60_000, v: 20 }, { t: T + 120_000, v: null }, { t: T + 180_000, v: null }, { t: T + 240_000, v: 30 }, { t: T + 300_000, v: 40 }], source: 'prometheus', query: 'up', step_seconds: 60, last_sample_at: new Date(T).toISOString(), measurement: 'measured', simulated: false, ...o });

describe('missing data is never shown as zero', () => {
  it('in numbers', () => { expect([num(null), duration(null), money(null, 'USD'), money(1, null), metric(null, 'percent')]).toEqual(['Not reported', 'Not reported', 'Not reported', 'Not reported', 'No data']); expect([num(0), duration(0)]).toEqual(['0', '0 ms']); });
  it('in charts: the line breaks and the gap is hatched', () => {
    const { container } = render(<Plot lines={[{ name: 'cpu', points: series().points }]} unit="percent" from={T} to={T + 300_000} label="CPU" />);
    const d = container.querySelector('path[stroke-width="2"]')!.getAttribute('d')!;
    expect(d.match(/M/g)).toHaveLength(2);
    expect(screen.getByText('No samples')).toBeTruthy();
  });
  it('when a metric is unavailable: the reason replaces the chart', () => {
    render(<MetricChart s={series({ points: [], measurement: 'unavailable', error: 'The metrics server cannot be reached: the connection was refused' })} from={T} to={T + 1} />);
    expect(screen.getByText(/connection was refused/)).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
  });
  it('in the latency bar: unexplained time is labeled, and an unfinished run has no bar', () => {
    const { rerender } = render(<PhaseBar b={{ total_ms: 100, measurement: 'derived', notes: [], phases: [{ phase: 'model', ms: 60 }, { phase: 'unknown', ms: 40 }] }} />);
    expect(screen.getByRole('img', { name: 'Model 60 ms, Unknown 40 ms' })).toBeTruthy();
    rerender(<PhaseBar b={{ total_ms: null, measurement: 'unavailable', notes: ['The run has not ended.'], phases: [] }} />);
    expect(screen.getByText('The run has not ended.')).toBeTruthy();
  });
  it('says how a value was obtained', () => { render(<MetricChart s={series({ measurement: 'derived', simulated: true })} from={T} to={T + 1} />); expect(screen.getByText(/Calculated from prometheus/)).toBeTruthy(); expect(screen.getByText('Simulated')).toBeTruthy(); });
});

const node = (id: string, kind: TopologyNode['kind'], o: Partial<TopologyNode> = {}): TopologyNode => ({ id, kind, name: id, status: 'healthy', source_status: null, last_seen_at: '', runs: 1, failed: 0, active_alerts: 0, labels: {}, group: null, ...o });
const edge = (from: string, type: TopologyEdge['type'], to: string, o: Partial<TopologyEdge> = {}): TopologyEdge => ({ id: `${from}>${to}`, from, to, type, count: 1, confidence: 1, method: 'direct', sources: [], valid_from: '', valid_to: null, candidate: false, evidence_refs: [], ...o });
const topo: Topology = { truncated: false, nodes: [node('agent-a', 'agent', { runs: 5, failed: 2 }), node('agent-b', 'agent'), node('pod-1', 'pod'), node('pod-2', 'pod'), node('server', 'inference_server', { active_alerts: 1 }), node('llm', 'model_endpoint'), node('node-1', 'node'), node('gpu-0', 'gpu_device', { labels: { index: '0' } })],
  edges: [edge('agent-a', 'RUNS_AS', 'pod-1'), edge('agent-a', 'CALLS', 'llm'), edge('agent-b', 'RUNS_AS', 'pod-1', { candidate: true, method: 'heuristic' }), edge('llm', 'SERVED_BY', 'server', { method: 'deterministic' }), edge('server', 'DEPLOYED_AS', 'pod-2', { method: 'deterministic' }), edge('pod-1', 'SCHEDULED_ON', 'node-1'), edge('pod-2', 'SCHEDULED_ON', 'node-1'), edge('pod-2', 'USES_DEVICE', 'gpu-0'), edge('node-1', 'CONTAINS', 'gpu-0')] };

describe('cross-section', () => {
  it('puts pods and GPUs inside their machine and gives the endpoint its server\'s alert', () => {
    const l = layout(topo, 1000);
    expect(l.cells.filter((c) => c.bay === 'node-1').map((c) => c.node.id).sort()).toEqual(['gpu-0', 'pod-1', 'pod-2']);
    expect(l.tone(topo.nodes.find((n) => n.id === 'llm')!)).toBe('s-warn');
    expect(l.wires.map((w) => `${w.from}>${w.to}`).sort()).toEqual(['agent-a>llm', 'agent-a>pod-1', 'agent-b>pod-1', 'llm>pod-2', 'pod-2>gpu-0']);
    expect(l.wires.find((w) => w.from === 'agent-b')!.method).toBe('heuristic');
  });
  it('traces dependencies and dependents without wandering sideways', () => {
    const l = layout(topo, 1000);
    expect([...connected('gpu-0', l.wires, new Map())].sort()).toEqual(['agent-a', 'gpu-0', 'llm', 'pod-2']);
    expect(connected('agent-b', l.wires, new Map()).has('agent-a')).toBe(false);
  });
  it('opens a resource by click or keyboard', () => {
    const pick = vi.fn();
    render(<Strata data={topo} onSelect={pick} />);
    fireEvent.click(screen.getByRole('button', { name: /agent-a/ }));
    expect(pick).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-a' }));
    expect(screen.getByText('Candidate, not confirmed')).toBeTruthy();
  });
  it('copes with an empty or partial picture', () => { expect(layout({ nodes: [], edges: [], truncated: false }, 500).cells).toEqual([]); expect(layout({ nodes: [node('a', 'agent')], edges: [edge('a', 'CALLS', 'missing')], truncated: false }, 500).wires).toEqual([]); });
});

it('waterfall opens a step and shows what was not reported', () => {
  const item = (o: Partial<TimelineItem>): TimelineItem => ({ span_id: 's', parent_span_id: null, trace_id: 't', run_id: 'r', name: 'agent.run', category: 'run', started_at: new Date(T).toISOString(), ended_at: '', duration_ms: 1000, status: 'ok', error_type: null, error_message: null, target: null, model: null, input_tokens: null, output_tokens: null, queue_wait_ms: null, ttft_ms: null, attributes: {}, ...o });
  render(<MemoryRouter><Waterfall from={T} to={T + 1000} items={[item({}), item({ span_id: 'm', parent_span_id: 's', category: 'model', model: 'gpt', status: 'error', error_type: 'timeout' })]} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: /gpt/ }));
  expect(screen.getByText('timeout')).toBeTruthy();
  expect(screen.getAllByText('Not reported').length).toBe(3);
});
it('shortens cluster names only', () => { expect([shortName('model_endpoint', 'qwen.serving.svc.cluster.local:8000'), shortName('model_endpoint', 'api.openai.com'), shortName('pod', 'a.svc.x')]).toEqual(['qwen', 'api.openai.com', 'a.svc.x']); });
it('dialogs put the cursor in their first field, not on the close button', () => {
  render(<Modal open onClose={() => undefined} title="Search"><input aria-label="Search" /></Modal>);
  expect(document.activeElement).toBe(screen.getByLabelText('Search', { selector: 'input' }));
});
