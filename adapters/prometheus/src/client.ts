import { type AdapterManifest, type MetricPoint, type MetricsBackend, networkReason } from '@toagis/contracts';

export const manifest: AdapterManifest = {
  type: 'prometheus',
  title: 'Prometheus-compatible metrics',
  version: '0.1.0',
  mode: 'query',
  read_only: true,
  supported: 'Backends that serve the Prometheus HTTP API v1 (/api/v1/query and /api/v1/query_range).',
  required_permissions: ['Read access to the query API'],
  data_collected: ['Node, pod, GPU and model-server series, queried on demand and not copied into Toagis XV'],
  default_interval_seconds: null,
  retry: 'One retry on a network error or 5xx. After that the panel shows the metric as unavailable.',
  limitations: [
    'Pod and namespace labels must be named "pod" and "namespace" (the usual Kubernetes scrape relabeling).',
    'A gap in the series is shown as a gap. It is never filled with zero.',
  ],
};

export interface PrometheusConfig {
  url: string;
  source?: string;
  simulated?: boolean;
  bearerToken?: string;
  /** Sent as X-Scope-OrgID for multi-tenant backends that expect it. */
  orgId?: string;
  timeoutMs?: number;
}

export class PrometheusError extends Error {}

/** Label values come from telemetry, so they must be escaped before they go into PromQL. */
export const q = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
export const reEscape = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface ApiSeries { metric?: Record<string, string>; values?: [number, string][]; value?: [number, string] }

export class PrometheusClient implements MetricsBackend {
  readonly source: string;
  readonly simulated: boolean;
  readonly #config: PrometheusConfig;

  constructor(config: PrometheusConfig) {
    const url = new URL(config.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new PrometheusError('Prometheus URL must be http or https');
    this.#config = config;
    this.source = config.source ?? 'prometheus';
    this.simulated = config.simulated ?? false;
  }

  async #call(path: string, params: Record<string, string>): Promise<ApiSeries[]> {
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    if (this.#config.bearerToken) headers.authorization = `Bearer ${this.#config.bearerToken}`;
    if (this.#config.orgId) headers['x-scope-orgid'] = this.#config.orgId;
    const url = `${this.#config.url.replace(/\/$/, '')}${path}`;
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST', headers, body: new URLSearchParams(params), redirect: 'error',
          signal: AbortSignal.timeout(this.#config.timeoutMs ?? 10_000),
        });
        if (res.status >= 500 && attempt === 0) continue;
        const body = (await res.json().catch(() => null)) as { status?: string; error?: string; data?: { result?: ApiSeries[] } } | null;
        if (!res.ok || body?.status !== 'success') throw new PrometheusError(`The metrics server answered ${res.status}${body?.error ? `: ${body.error.slice(0, 200)}` : ''}`);
        return body.data?.result ?? [];
      } catch (e) {
        if (e instanceof PrometheusError) throw e;
        if (attempt > 0) throw new PrometheusError(`The metrics server cannot be reached: ${networkReason(e)}`);
      }
    }
  }

  async queryRange(query: string, from: Date, to: Date, stepSeconds: number) {
    const start = Math.floor(from.getTime() / 1000 / stepSeconds) * stepSeconds;
    const end = Math.floor(to.getTime() / 1000 / stepSeconds) * stepSeconds;
    const result = await this.#call('/api/v1/query_range', { query, start: String(start), end: String(end), step: String(stepSeconds) });
    return result.map((s) => {
      const byTime = new Map((s.values ?? []).map(([t, v]) => [Math.round(t), parseSample(v)]));
      const points: MetricPoint[] = [];
      for (let t = start; t <= end; t += stepSeconds) points.push({ t: t * 1000, v: byTime.get(t) ?? null });
      return { labels: s.metric ?? {}, points };
    });
  }

  async queryInstant(query: string, at: Date) {
    const result = await this.#call('/api/v1/query', { query, time: String(at.getTime() / 1000) });
    return result.flatMap((s) => {
      const v = s.value ? parseSample(s.value[1]) : null;
      return v === null || !s.value ? [] : [{ labels: s.metric ?? {}, value: v, at: s.value[0] * 1000 }];
    });
  }
}

/** DCGM reports "no value" as a sentinel near the int64 maximum (documented for unsupported fields). */
const BLANK = 9.2e18;
export function parseSample(raw: string): number | null {
  const v = Number(raw);
  return Number.isFinite(v) && Math.abs(v) < BLANK ? v : null;
}
