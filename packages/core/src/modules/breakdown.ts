import type { BreakdownPhase, LatencyBreakdown, TimelineItem } from '@toagis/contracts';

const PRIORITY: BreakdownPhase[] = ['queue_wait', 'model', 'tool', 'delegated', 'retry', 'orchestration'];
const PHASE_OF: Partial<Record<TimelineItem['category'], BreakdownPhase>> = {
  model: 'model', tool: 'tool', mcp: 'tool', handoff: 'delegated', retry: 'retry',
  step: 'orchestration', task: 'orchestration', memory: 'orchestration', guardrail: 'orchestration',
};

/**
 * Splits a run's wall-clock time into phases by sweeping over its spans. Each instant counts once, for
 * the most specific phase active then. Time no span covers is `unknown`; it is not assumed idle.
 */
export function latencyBreakdown(startMs: number, endMs: number | null, items: TimelineItem[]): LatencyBreakdown {
  if (endMs === null) return { total_ms: null, phases: [], measurement: 'unavailable', notes: ['The run has not ended, or its end was not reported.'] };
  const intervals: { from: number; to: number; phase: BreakdownPhase }[] = [];
  let modelCalls = 0;
  let withQueue = 0;
  for (const i of items) {
    const phase = PHASE_OF[i.category];
    if (!phase) continue;
    const from = Math.max(startMs, Date.parse(i.started_at));
    const to = Math.min(endMs, Date.parse(i.started_at) + i.duration_ms);
    if (to <= from) continue;
    intervals.push({ from, to, phase });
    if (i.category === 'model') {
      modelCalls++;
      if (i.queue_wait_ms !== null) {
        withQueue++;
        intervals.push({ from, to: Math.min(to, from + i.queue_wait_ms), phase: 'queue_wait' });
      }
    }
  }
  const cuts = [...new Set([startMs, endMs, ...intervals.flatMap((i) => [i.from, i.to])])].sort((a, b) => a - b);
  const total = new Map<BreakdownPhase, number>();
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a = cuts[k]!;
    const b = cuts[k + 1]!;
    const active = new Set(intervals.filter((i) => i.from <= a && i.to >= b).map((i) => i.phase));
    const phase = PRIORITY.find((p) => active.has(p)) ?? 'unknown';
    total.set(phase, (total.get(phase) ?? 0) + b - a);
  }
  const notes: string[] = [];
  if (withQueue) notes.push('Queue wait is reported per model call and drawn at the start of the call.');
  if (modelCalls > withQueue) notes.push(`${modelCalls - withQueue} of ${modelCalls} model calls did not report queue wait, so it is counted as model time for them.`);
  if (total.get('unknown')) notes.push('Unknown is run time that no span covers.');
  return {
    total_ms: endMs - startMs, measurement: 'derived', notes,
    phases: [...PRIORITY, 'unknown' as const].flatMap((phase) => { const ms = total.get(phase); return ms ? [{ phase, ms: Math.round(ms) }] : []; }),
  };
}
