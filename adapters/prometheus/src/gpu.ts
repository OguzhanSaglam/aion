import type { AdapterManifest, EdgeObservation, EntityObservation, InventoryAdapter, InventorySnapshot, MetricsBackend } from '@toagis/contracts';

export const gpuManifest: AdapterManifest = {
  type: 'nvidia-dcgm',
  title: 'NVIDIA GPU (via DCGM exporter)',
  version: '0.1.0',
  mode: 'poll',
  read_only: true,
  supported: 'dcgm-exporter default counters, read through the Prometheus backend. Not yet run against physical GPUs.',
  required_permissions: ['Read access to the Prometheus query API', 'dcgm-exporter running with --kubernetes for pod mapping'],
  data_collected: ['GPU device inventory', 'Device utilization, VRAM, temperature and power', 'Pod to device mapping when the exporter reports it'],
  default_interval_seconds: 30,
  retry: 'Skips the cycle and reports the error; the next cycle retries.',
  limitations: [
    'Utilization and VRAM are device-level. Toagis XV never divides them between agent runs.',
    'With time-slicing, MPS or MIG several pods can share a device; each is listed as a user of the device without a share.',
    'dcgm-exporter reports unsupported fields as a sentinel value, which is shown as unavailable.',
  ],
};

export interface GpuAdapterConfig { cluster: string; intervalSeconds?: number }

export class DcgmGpuAdapter implements InventoryAdapter {
  readonly manifest = gpuManifest;
  readonly intervalSeconds: number;
  readonly #metrics: MetricsBackend;
  readonly #cluster: string;
  constructor(metrics: MetricsBackend, config: GpuAdapterConfig) {
    this.#metrics = metrics;
    this.#cluster = config.cluster;
    this.intervalSeconds = config.intervalSeconds ?? 30;
  }

  async collect(now: Date): Promise<InventorySnapshot> {
    const series = await this.#metrics.queryInstant('DCGM_FI_DEV_FB_USED', now);
    const entities = new Map<string, EntityObservation>();
    const edges: EdgeObservation[] = [];
    for (const { labels } of series) {
      const uuid = labels.UUID;
      if (!uuid) continue;
      const host = labels.Hostname;
      const evidence = `metric:DCGM_FI_DEV_FB_USED{UUID="${uuid}"}`;
      if (!entities.has(uuid)) {
        entities.set(uuid, {
          kind: 'gpu_device', natural_key: uuid, name: `${host ?? 'unknown-host'} / GPU ${labels.gpu ?? '?'}`, status: 'healthy', source_status: 'reporting',
          external_ids: { gpu_uuid: uuid },
          labels: { ...(labels.modelName ? { model: labels.modelName } : {}), ...(labels.gpu ? { index: labels.gpu } : {}) },
          attributes: { ...(labels.DCGM_FI_DRIVER_VERSION ? { driver_version: labels.DCGM_FI_DRIVER_VERSION } : {}), simulated: this.#metrics.simulated },
        });
        if (host) {
          edges.push({
            from: { kind: 'node', natural_key: `${this.#cluster}/${host}` }, to: { kind: 'gpu_device', natural_key: uuid }, type: 'CONTAINS',
            valid_from: now, confidence: 0.98, resolution_method: 'deterministic', evidence_refs: [evidence],
          });
        }
      }
      // When Prometheus relabels the scrape target's own pod, the GPU user's labels arrive as exported_*.
      const namespace = labels.exported_namespace ?? labels.namespace;
      const pod = labels.exported_pod ?? labels.pod;
      if (namespace && pod) {
        edges.push({
          from: { kind: 'pod', match: { namespace, pod_name: pod } }, to: { kind: 'gpu_device', natural_key: uuid }, type: 'USES_DEVICE',
          valid_from: now, confidence: 0.95, resolution_method: 'deterministic', evidence_refs: [evidence], attributes: { attribution: 'device assignment, not measured share' },
        });
      }
    }
    return { observed_at: now, entities: [...entities.values()], edges, changes: [], complete_kinds: ['gpu_device'], scope: 'dcgm' };
  }
}
