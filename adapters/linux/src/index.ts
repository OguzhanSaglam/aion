import type { AdapterManifest, EdgeObservation, EntityObservation, InventoryAdapter, InventorySnapshot, MetricsBackend } from '@toagis/contracts';

export const manifest: AdapterManifest = {
  type: 'linux',
  title: 'Linux hosts (via node_exporter)',
  version: '0.1.0',
  mode: 'poll',
  read_only: true,
  supported: 'node_exporter with the uname collector, which is on by default, read through the Prometheus backend.',
  required_permissions: ['Read access to the Prometheus query API'],
  data_collected: ['Host inventory: name, kernel, architecture', 'CPU, memory, disk and network series, queried on demand'],
  default_interval_seconds: 60,
  retry: 'Skips the cycle and reports the error; the next cycle retries.',
  limitations: [
    'A host that stops reporting becomes stale. A missing scrape alone is never reported as a failed host.',
    'Hosts are matched to Kubernetes nodes by equal host name.',
  ],
};

export interface LinuxAdapterConfig { cluster?: string; intervalSeconds?: number }

export class LinuxAdapter implements InventoryAdapter {
  readonly manifest = manifest;
  readonly intervalSeconds: number;
  readonly #metrics: MetricsBackend;
  readonly #cluster: string | undefined;
  constructor(metrics: MetricsBackend, config: LinuxAdapterConfig = {}) {
    this.#metrics = metrics;
    this.#cluster = config.cluster;
    this.intervalSeconds = config.intervalSeconds ?? 60;
  }

  async collect(now: Date): Promise<InventorySnapshot> {
    const series = await this.#metrics.queryInstant('node_uname_info', now);
    const entities: EntityObservation[] = [];
    const edges: EdgeObservation[] = [];
    for (const { labels } of series) {
      const name = labels.nodename;
      if (!name || !labels.instance) continue;
      const evidence = `metric:node_uname_info{instance="${labels.instance}"}`;
      entities.push({
        kind: 'host', natural_key: name.toLowerCase(), name, status: 'healthy', source_status: 'reporting',
        external_ids: { prometheus_instance: labels.instance, host_name: name },
        labels: { ...(labels.sysname ? { os: labels.sysname } : {}), ...(labels.release ? { kernel: labels.release } : {}), ...(labels.machine ? { arch: labels.machine } : {}) },
        attributes: { simulated: this.#metrics.simulated },
      });
      if (this.#cluster) {
        edges.push({
          from: { kind: 'node', match: { node_name: name, cluster: this.#cluster } }, to: { kind: 'host', natural_key: name.toLowerCase() }, type: 'DEPENDS_ON',
          valid_from: now, confidence: 0.95, resolution_method: 'deterministic', evidence_refs: [evidence],
        });
      }
    }
    // Hosts are not listed as complete: an exporter that is down says nothing about the host itself.
    return { observed_at: now, entities, edges, changes: [], complete_kinds: [], scope: 'linux' };
  }
}
