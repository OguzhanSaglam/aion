import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CLUSTER, GPUS, MIN, NODES, SERVICES, uid, type World } from './world.ts';

/**
 * Stand-ins for a Kubernetes API server and a Prometheus server, so the demo and tests go through the
 * real adapters over HTTP. The Prometheus side recognizes the queries in Toagis XV's metric catalog; it is
 * not a PromQL engine and cannot be used to check PromQL syntax.
 */
export interface Upstreams { url: string; close: () => Promise<void>; setClock: (f: () => number) => void; failKubernetes: (on: boolean) => void; requests: { method: string; path: string }[] }

const z = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, 'Z');

function kubernetes(w: World, path: string, t: number): unknown[] | null {
  const born = w.t0 - 30 * 24 * 60 * MIN;
  if (path === '/api/v1/nodes') {
    return NODES.map((n) => {
      const up = w.nodeUp(n.name, t);
      const changed = n.name !== 'cpu-node-01' || t < w.outage.from ? born : up ? w.outage.to : w.outage.from;
      return { metadata: { name: n.name, uid: uid(n.name), creationTimestamp: z(born), labels: { 'node.kubernetes.io/instance-type': n.name.startsWith('gpu') ? 'sim.gpu' : 'sim.standard' } }, spec: {},
        status: { capacity: { cpu: n.cpu, memory: n.memory, ...(n.name.startsWith('gpu') ? { 'nvidia.com/gpu': '2' } : {}) }, nodeInfo: { kubeletVersion: 'v0.0.0-simulated', osImage: 'Simulated Linux', architecture: 'amd64' },
          conditions: [{ type: 'MemoryPressure', status: up ? 'False' : 'Unknown' }, { type: 'Ready', status: up ? 'True' : 'Unknown', reason: up ? 'KubeletReady' : 'NodeStatusUnknown', lastTransitionTime: z(changed) }] } };
    });
  }
  if (path === '/api/v1/pods') {
    return w.alive(t).map((p) => {
      const ready = w.nodeUp(p.node, t) && t - p.from > 40_000;
      return { metadata: { name: p.name, namespace: p.namespace, uid: p.uid, creationTimestamp: z(p.from), labels: { app: p.app }, ownerReferences: [p.replicaSet ? { kind: 'ReplicaSet', name: p.replicaSet, uid: uid(p.replicaSet), controller: true } : { kind: 'StatefulSet', name: p.owner.name, uid: uid(`${p.namespace}/sts/${p.owner.name}`), controller: true }] },
        spec: { nodeName: p.node, containers: [{ name: p.app, image: p.image }] },
        status: { phase: 'Running', startTime: z(p.from), conditions: [{ type: 'Ready', status: ready ? 'True' : 'False' }], containerStatuses: [{ name: p.app, restartCount: 0, ready, state: {}, lastState: {} }] } };
    });
  }
  if (path === '/api/v1/services') return SERVICES.map((s) => ({ metadata: { name: s.name, namespace: s.namespace, uid: uid(`svc/${s.name}`), creationTimestamp: z(born) }, spec: { selector: { app: s.name }, ports: [{ port: s.port }], type: 'ClusterIP' } }));
  if (path === '/apis/apps/v1/replicasets') {
    const seen = new Map(w.pods.filter((p) => p.replicaSet && p.from <= t).map((p) => [p.replicaSet!, p]));
    return [...seen].map(([name, p]) => {
      const rev = p.app === 'qwen-prod' ? (p.from === w.rollout ? '4' : '3') : '1';
      const created = p.app === 'qwen-prod' && rev === '3' ? w.t0 - 9 * 24 * 60 * MIN : Math.min(...w.pods.filter((x) => x.replicaSet === name).map((x) => x.from));
      return { metadata: { name, namespace: p.namespace, uid: uid(name), creationTimestamp: z(created), annotations: { 'deployment.kubernetes.io/revision': rev }, ownerReferences: [{ kind: 'Deployment', name: p.app, uid: uid(`deploy/${p.app}`), controller: true }] }, spec: { template: { spec: { containers: [{ image: p.image }] } } } };
    });
  }
  return null;
}

interface Sample { metric: Record<string, string>; at: (t: number) => number | null }
const pick = (query: string, label: string) => query.match(new RegExp(`${label}=~?"((?:[^"\\\\]|\\\\.)*)"`))?.[1]?.replace(/\\(.)/g, '$1');

function prometheus(w: World, query: string): Sample[] {
  const one = (at: Sample['at'], metric: Record<string, string> = {}): Sample[] => [{ metric, at }];
  if (query === 'node_uname_info') return NODES.map((n) => ({ metric: { __name__: 'node_uname_info', instance: `${n.ip}:9100`, nodename: n.name, sysname: 'Linux', release: '6.0.0-simulated', machine: 'x86_64' }, at: (t) => (w.nodeUp(n.name, t) ? 1 : null) }));
  const instance = pick(query, 'instance');
  if (instance) {
    const n = NODES.find((x) => `${x.ip}:9100` === instance);
    if (!n) return [];
    const up = (f: (t: number) => number) => one((t) => (w.nodeUp(n.name, t) ? f(t) : null));
    if (query.includes('node_cpu_seconds_total')) return up((t) => w.nodeCpu(n.name, t));
    if (query.includes('node_memory_')) return up((t) => w.nodeMem(n.name, t));
    if (query.includes('node_filesystem_')) return up(() => 41 + n.name.length % 7);
    if (query.includes('node_network_')) return up((t) => 4e6 + w.nodeCpu(n.name, t) * 2e5);
    return [];
  }
  if (query === 'DCGM_FI_DEV_FB_USED') {
    return GPUS.flatMap((g): Sample[] => {
      const users = w.pods.filter((p) => p.gpus.includes(g.uuid));
      const base: Record<string, string> = { __name__: 'DCGM_FI_DEV_FB_USED', UUID: g.uuid, gpu: g.index, Hostname: g.node, modelName: 'Simulated GPU 80GB', device: `nvidia${g.index}` };
      return users.length ? users.map((p) => ({ metric: { ...base, exported_namespace: p.namespace, exported_pod: p.name }, at: (t: number) => (p.from <= t && t < p.to ? w.gpuMemUsed(g.uuid, t) : null) })) : [{ metric: base, at: (t: number) => w.gpuMemUsed(g.uuid, t) }];
    });
  }
  const gpu = pick(query, 'UUID');
  if (gpu) {
    if (!GPUS.some((g) => g.uuid === gpu)) return [];
    if (query.includes('GPU_UTIL')) return one((t) => w.gpuUtil(gpu, t));
    if (query.includes('FB_FREE')) return one((t) => (100 * w.gpuMemUsed(gpu, t)) / (w.gpuMemUsed(gpu, t) + w.gpuMemFree(gpu, t)));
    if (query.includes('FB_USED')) return one((t) => w.gpuMemUsed(gpu, t) * 1048576);
    if (query.includes('GPU_TEMP')) return one((t) => w.gpuTemp(gpu, t));
    if (query.includes('POWER_USAGE')) return one((t) => w.gpuPower(gpu, t));
    return [];
  }
  const podPattern = pick(query, 'pod');
  if (!podPattern) return [];
  const re = new RegExp(`^(?:${podPattern})$`);
  const pods = w.pods.filter((p) => re.test(p.name) && p.namespace === pick(query, 'namespace'));
  if (!pods.length) return [];
  const live = (t: number) => pods.some((p) => p.from <= t && t < p.to && w.nodeUp(p.node, t));
  const during = (f: (t: number) => number) => one((t) => (live(t) ? f(t) : null));
  const app = pods[0]!.app;
  if (query.includes('num_requests_waiting')) return during((t) => w.queueDepth(app, t));
  if (query.includes('num_requests_running')) return during((t) => w.running(app, t));
  if (query.includes('kv_cache_usage_perc')) return during((t) => 100 * w.kvCache(app, t));
  if (query.includes('time_to_first_token')) return during((t) => w.ttft(app, t));
  if (query.includes('generation_tokens')) return during((t) => w.tokens(app, t));
  if (query.includes('container_cpu')) return during((t) => w.podCpu(pods[0]!.name, t));
  if (query.includes('container_memory')) return during((t) => w.podMem(pods[0]!.name, t));
  if (query.includes('container_network')) return during((t) => 2e5 + w.podCpu(pods[0]!.name, t) * 3e5);
  return [];
}

export async function startUpstreams(w: World): Promise<Upstreams> {
  let clock = () => Date.now();
  let broken = false;
  const requests: Upstreams['requests'] = [];
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    requests.push({ method: req.method ?? '', path: url.pathname });
    if (requests.length > 5000) requests.splice(0, 4000);
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)); };
    if (req.method === 'GET') {
      if (broken) return send(503, { kind: 'Status', reason: 'ServiceUnavailable' });
      const items = kubernetes(w, url.pathname, clock());
      return items ? send(200, { kind: 'List', metadata: {}, items }) : send(404, { kind: 'Status', reason: 'NotFound' });
    }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const p = new URLSearchParams(raw);
      const samples = prometheus(w, p.get('query') ?? '');
      if (url.pathname === '/api/v1/query') {
        const t = Number(p.get('time'));
        return send(200, { status: 'success', data: { resultType: 'vector', result: samples.flatMap((s) => { const v = s.at(t * 1000); return v === null ? [] : [{ metric: s.metric, value: [t, String(v)] }]; }) } });
      }
      const [start, end, step] = ['start', 'end', 'step'].map((k) => Number(p.get(k))) as [number, number, number];
      const now = clock() / 1000;
      const result = samples.map((s) => {
        const values: [number, string][] = [];
        for (let t = start; t <= Math.min(end, now); t += step) { const v = s.at(t * 1000); if (v !== null) values.push([t, String(v)]); }
        return { metric: s.metric, values };
      }).filter((s) => s.values.length);
      return send(200, { status: 'success', data: { resultType: 'matrix', result } });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, setClock: (f) => { clock = f; }, failKubernetes: (on) => { broken = on; }, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }) };
}
export const SIM_CLUSTER = CLUSTER;
