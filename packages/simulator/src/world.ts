/**
 * A fictional environment, defined as functions of time so that any moment can be asked about again.
 * Every name and number in this package is invented.
 */
import { createHash } from 'node:crypto';

export const MIN = 60_000;
export const CLUSTER = 'demo-cluster';

export const uid = (s: string) => { const h = createHash('sha256').update(s).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
/** Repeatable noise in [0, 1). */
export const noise = (key: string) => Number.parseInt(createHash('sha256').update(key).digest('hex').slice(0, 8), 16) / 2 ** 32;
const wobble = (key: string, t: number, period: number) => { const k = Math.floor(t / period); const f = (t % period) / period; return noise(`${key}:${k}`) * (1 - f) + noise(`${key}:${k + 1}`) * f; };

export interface SimPod { name: string; uid: string; namespace: string; node: string; app: string; owner: { kind: 'Deployment' | 'StatefulSet'; name: string }; replicaSet: string | null; image: string; from: number; to: number; gpus: string[] }
export interface SimGpu { uuid: string; index: string; node: string }

export const NODES = [
  { name: 'cpu-node-01', cpu: '32', memory: '128Gi', ip: '10.20.0.11' }, { name: 'cpu-node-02', cpu: '32', memory: '128Gi', ip: '10.20.0.12' },
  { name: 'gpu-node-01', cpu: '64', memory: '512Gi', ip: '10.20.0.21' }, { name: 'gpu-node-02', cpu: '64', memory: '512Gi', ip: '10.20.0.22' },
] as const;
export const GPUS: SimGpu[] = ['gpu-node-01', 'gpu-node-02'].flatMap((node) => ['0', '1'].map((index) => ({ uuid: `GPU-${uid(`${node}/${index}`)}`, index, node })));
export const SERVICES = [
  { name: 'qwen-prod', namespace: 'serving', port: 8000 }, { name: 'embed-prod', namespace: 'serving', port: 8000 }, { name: 'mcp-search', namespace: 'agents', port: 8080 },
  { name: 'postgres', namespace: 'data', port: 5432 }, { name: 'redis', namespace: 'data', port: 6379 },
] as const;
const VRAM_MIB = 81_920;

export class World {
  /** The story is told relative to this moment, which is "now" when the demo starts. */
  readonly t0: number;
  readonly start: number;
  readonly pods: SimPod[];
  readonly outage: { from: number; to: number };
  readonly rollout: number;

  constructor(t0: number) {
    this.t0 = t0;
    this.start = t0 - 180 * MIN;
    this.outage = { from: t0 - 128 * MIN, to: t0 - 117 * MIN };
    this.rollout = t0 - 41 * MIN;
    const born = t0 - 9 * 24 * 60 * MIN;
    const evicted = this.outage.from + 5 * MIN;
    const pod = (namespace: string, app: string, node: string, o: Partial<SimPod> & { rev?: string; set?: number } = {}): SimPod => {
      const rs = o.set === undefined ? `${app}-${uid(app + (o.rev ?? '1')).slice(0, 9).replace('-', '')}` : null;
      const name = rs ? `${rs}-${uid(app + node + (o.from ?? born)).slice(0, 5)}` : `${app}-${o.set}`;
      return { name, uid: uid(`${namespace}/${name}/${o.from ?? born}`), namespace, node, app, owner: { kind: rs ? 'Deployment' : 'StatefulSet', name: app }, replicaSet: rs, image: o.image ?? `registry.example/${app}:1.${o.rev ?? '1'}`, from: o.from ?? born, to: o.to ?? Number.POSITIVE_INFINITY, gpus: o.gpus ?? [] };
    };
    const g = (node: string) => GPUS.filter((x) => x.node === node).map((x) => x.uuid);
    this.pods = [
      pod('agents', 'researcher', 'cpu-node-01', { to: evicted }), pod('agents', 'researcher', 'cpu-node-02'), pod('agents', 'researcher', 'gpu-node-01', { from: evicted }),
      pod('agents', 'support-triage', 'cpu-node-02'), pod('agents', 'code-reviewer', 'cpu-node-02'),
      pod('agents', 'mcp-search', 'cpu-node-01', { to: evicted }), pod('agents', 'mcp-search', 'cpu-node-02', { from: evicted }),
      pod('agents', 'batch-worker', 'cpu-node-02', { set: 0 }), pod('staging', 'batch-worker', 'cpu-node-02', { set: 0, image: 'registry.example/batch-worker:2.0-rc' }),
      pod('serving', 'qwen-prod', 'gpu-node-02', { rev: '3', gpus: g('gpu-node-02'), to: this.rollout }), pod('serving', 'qwen-prod', 'gpu-node-02', { rev: '4', gpus: g('gpu-node-02'), from: this.rollout }),
      pod('serving', 'embed-prod', 'gpu-node-01', { gpus: g('gpu-node-01').slice(0, 1) }), pod('data', 'postgres', 'cpu-node-02', { set: 0 }), pod('data', 'redis', 'cpu-node-02', { set: 0 }),
    ];
  }

  alive(t: number): SimPod[] { return this.pods.filter((p) => p.from <= t && t < p.to); }
  podsOf(app: string, t: number, namespace?: string): SimPod[] { return this.alive(t).filter((p) => p.app === app && (!namespace || p.namespace === namespace)); }
  nodeUp(node: string, t: number): boolean { return node !== 'cpu-node-01' || t < this.outage.from || t >= this.outage.to; }

  /** 0: normal, 1: the model server is saturated. After the demo starts it recovers, then recurs every 3 hours. */
  saturation(t: number): number {
    const phase = (((t - this.t0 + 35 * MIN) % (180 * MIN)) + 180 * MIN) % (180 * MIN);
    if (t < this.t0 - 35 * MIN) return 0;
    if (phase < 6 * MIN) return phase / (6 * MIN);
    if (phase < 55 * MIN) return 1;
    return phase < 60 * MIN ? 1 - (phase - 55 * MIN) / (5 * MIN) : 0;
  }

  queueDepth(app: string, t: number): number { return app === 'qwen-prod' ? Math.round(wobble('q', t, 45_000) * 2 + this.saturation(t) * (17 + wobble('q2', t, 90_000) * 11)) : Math.round(wobble('eq', t, 60_000)); }
  running(app: string, t: number): number { return app === 'qwen-prod' ? Math.round(5 + wobble('r', t, 60_000) * 5 + this.saturation(t) * 7) : Math.round(1 + wobble('er', t, 60_000) * 2); }
  kvCache(app: string, t: number): number { return app === 'qwen-prod' ? Math.min(0.99, 0.42 + wobble('kv', t, 120_000) * 0.14 + this.saturation(t) * 0.46) : 0.08 + wobble('ekv', t, 120_000) * 0.05; }
  ttft(app: string, t: number): number { return app === 'qwen-prod' ? 0.28 + wobble('tt', t, 60_000) * 0.2 + this.saturation(t) * 7 : 0.05; }
  tokens(app: string, t: number): number { return app === 'qwen-prod' ? 620 + wobble('tk', t, 60_000) * 240 + this.saturation(t) * 180 : 90; }

  #gpuApp(uuid: string): string | null { return uuid === GPUS[0]!.uuid ? 'embed-prod' : uuid === GPUS[1]!.uuid ? null : 'qwen-prod'; }
  gpuUtil(uuid: string, t: number): number {
    const app = this.#gpuApp(uuid);
    if (!app) return 0;
    return Math.round(app === 'qwen-prod' ? Math.min(100, 52 + wobble(uuid, t, 50_000) * 18 + this.saturation(t) * 47) : 14 + wobble(uuid, t, 50_000) * 14);
  }
  gpuMemUsed(uuid: string, t: number): number {
    const app = this.#gpuApp(uuid);
    if (!app) return 612;
    return Math.round(VRAM_MIB * (app === 'qwen-prod' ? 0.86 + wobble(`m${uuid}`, t, 300_000) * 0.02 + this.saturation(t) * 0.09 : 0.24));
  }
  gpuMemFree(uuid: string, t: number): number { return VRAM_MIB - this.gpuMemUsed(uuid, t); }
  gpuTemp(uuid: string, t: number): number { return Math.round(36 + this.gpuUtil(uuid, t) * 0.41 + wobble(`t${uuid}`, t, 240_000) * 3); }
  gpuPower(uuid: string, t: number): number { return Math.round(72 + this.gpuUtil(uuid, t) * 5.4 + wobble(`p${uuid}`, t, 90_000) * 20); }

  nodeCpu(node: string, t: number): number { return ({ 'cpu-node-01': 31, 'cpu-node-02': 44, 'gpu-node-01': 18, 'gpu-node-02': 27 }[node] ?? 20) + wobble(`c${node}`, t, 180_000) * 12 + (node === 'cpu-node-02' && t > this.outage.from + 5 * MIN && t < this.outage.to ? 14 : 0); }
  nodeMem(node: string, t: number): number { return ({ 'cpu-node-01': 48, 'cpu-node-02': 57, 'gpu-node-01': 34, 'gpu-node-02': 61 }[node] ?? 40) + wobble(`mm${node}`, t, 600_000) * 4; }
  podCpu(name: string, t: number): number { return 0.15 + noise(name) * 0.8 + wobble(`pc${name}`, t, 120_000) * 0.4; }
  podMem(name: string, t: number): number { return (0.4 + noise(`${name}m`) * 2 + wobble(`pm${name}`, t, 600_000) * 0.2) * 2 ** 30; }
}
