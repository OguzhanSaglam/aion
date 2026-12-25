import { METRICS, type MetricDefinition, type MetricSelector, metricsForKind } from '@toagis/adapter-prometheus';
import type { Entity, EntityKind, MetricSeries, MetricsBackend } from '@toagis/contracts';
import type { Db, TenantTx } from '../db.ts';
import { badRequest, clamp, iso, type Window } from '../util.ts';
import { backingPods } from './correlation.ts';

/** About 120 points per chart, never finer than the usual 15 s scrape interval. */
export const stepFor = (w: Window) => clamp(Math.ceil((+w.to - +w.from) / 1000 / 120 / 15) * 15, 15, 3600);

/** Works out how the metrics backend knows this entity. */
export async function selectorFor(tx: TenantTx, e: Pick<Entity, 'id' | 'kind' | 'external_ids'>, w: Window): Promise<MetricSelector> {
  if (e.kind === 'inference_server' || e.kind === 'model_endpoint') return { external_ids: e.external_ids, pods: await backingPods(tx, e.id, w) };
  if (e.kind === 'node') {
    const [host] = await tx.query(
      `SELECT h.external_ids->>'prometheus_instance' AS instance FROM relationships r JOIN entities h ON h.id = r.to_entity_id
       WHERE r.tenant_id = $1 AND r.from_entity_id = $2 AND h.kind = 'host' AND r.valid_from <= $4 AND (r.valid_to IS NULL OR r.valid_to >= $3) ORDER BY r.valid_from DESC LIMIT 1`,
      [tx.tenantId, e.id, iso(w.from), iso(w.to)]);
    return { external_ids: { ...e.external_ids, ...(host?.instance ? { prometheus_instance: host.instance } : {}) } };
  }
  return { external_ids: e.external_ids };
}

const unavailable = (def: MetricDefinition, id: string, source: string, step: number, error: string, query = ''): MetricSeries => ({
  key: def.key, title: def.title, unit: def.unit, entity_id: id, labels: {}, points: [], source, query, step_seconds: step, last_sample_at: null, measurement: 'unavailable', simulated: false, error,
});

export async function runMetric(backend: MetricsBackend | null, def: MetricDefinition, id: string, selector: MetricSelector, w: Window): Promise<MetricSeries> {
  const step = stepFor(w);
  if (!backend) return unavailable(def, id, 'none', step, 'No metrics backend is configured for this organization.');
  const query = def.query(selector);
  if (!query) return unavailable(def, id, backend.source, step, 'This resource has no identity in the metrics backend yet.');
  try {
    const [series] = await backend.queryRange(query, w.from, w.to, step);
    if (!series) return { ...unavailable(def, id, backend.source, step, 'The metrics backend has no samples for this window.', query), simulated: backend.simulated };
    const last = series.points.findLast((p) => p.v !== null);
    return { key: def.key, title: def.title, unit: def.unit, entity_id: id, labels: series.labels, points: series.points, source: backend.source, query, step_seconds: step,
      last_sample_at: last ? iso(last.t) : null, measurement: last ? def.measurement : 'unavailable', simulated: backend.simulated };
  } catch (e) {
    return unavailable(def, id, backend.source, step, (e as Error).message, query);
  }
}

export async function entityMetrics(db: Db, tenantId: string, backend: MetricsBackend | null, entity: Entity, keys: string[] | null, w: Window): Promise<MetricSeries[]> {
  const defs = metricsForKind(entity.kind).filter((d) => !keys || keys.includes(d.key));
  if (keys && !defs.length) throw badRequest(`No such metric for a ${entity.kind}`);
  if (!defs.length) return [];
  const selector = await db.tenant(tenantId, (tx) => selectorFor(tx, entity, w));
  return Promise.all(defs.map((d) => runMetric(backend, d, entity.id, selector, w)));
}

export const metricDefinition = (kind: EntityKind, key: string) => METRICS.find((m) => m.key === key && m.kinds.includes(kind));

/** Runs tasks with a small concurrency limit, so a sweep over many entities does not flood the backend. */
export async function pooled<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]!); } }));
  return out;
}

export const formatValue = (v: number, unit: string): string => {
  switch (unit) {
    case 'percent': return `${v.toFixed(v >= 10 ? 0 : 1)}%`;
    case 'count': return `${Math.round(v * 10) / 10}`;
    case 'seconds': return `${v.toFixed(2)} s`;
    case 'celsius': return `${Math.round(v)} °C`;
    case 'watts': return `${Math.round(v)} W`;
    case 'bytes': return v >= 2 ** 30 ? `${(v / 2 ** 30).toFixed(1)} GiB` : `${(v / 2 ** 20).toFixed(0)} MiB`;
    case 'bytes_per_second': return `${(v / 1e6).toFixed(1)} MB/s`;
    case 'per_second': return `${Math.round(v * 10) / 10} per second`;
    case 'cores': return `${v.toFixed(2)} cores`;
    default: return `${Math.round(v * 100) / 100}`;
  }
};
