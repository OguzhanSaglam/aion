import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import {
  type AdapterManifest, type ChangeObservation, type EdgeObservation, type EntityKey, type EntityObservation, type EntityStatus, type InventoryAdapter, type InventorySnapshot, networkReason, type ServiceTarget,
} from '@aion/contracts';

export const manifest: AdapterManifest = {
  type: 'kubernetes',
  title: 'Kubernetes',
  version: '0.1.0',
  mode: 'poll',
  read_only: true,
  supported: 'Clusters that serve core/v1 and apps/v1. Tested against recorded API shapes, not yet against a live cluster.',
  required_permissions: ['list on nodes, namespaces, pods and services', 'list on apps/replicasets'],
  data_collected: ['Node, namespace, workload and pod inventory', 'Pod to node placement', 'Rollouts, container restarts and node readiness changes'],
  default_interval_seconds: 30,
  retry: 'Skips the cycle and reports the error; the next cycle retries.',
  limitations: [
    'Polling can miss a pod that starts and stops between two cycles.',
    'Secrets, ConfigMaps, environment variables and pod logs are never requested.',
    'Service names are resolved for the cluster.local domain unless clusterDomain is set.',
  ],
};

export interface KubernetesConfig {
  cluster: string;
  apiServer: string;
  /** Called on every request, because projected service account tokens rotate. */
  token?: () => Promise<string>;
  clusterDomain?: string;
  /** PEM certificate of the cluster's own authority. Nearly every API server is signed by one. */
  ca?: string;
  intervalSeconds?: number;
  timeoutMs?: number;
}

export class KubernetesError extends Error {}

interface Meta { name: string; namespace?: string; uid: string; creationTimestamp: string; labels?: Record<string, string>; annotations?: Record<string, string>; ownerReferences?: { kind: string; name: string; uid: string; controller?: boolean }[] }
interface Condition { type: string; status: string; reason?: string; lastTransitionTime?: string }
interface K8sNode { metadata: Meta; spec?: { unschedulable?: boolean }; status?: { conditions?: Condition[]; nodeInfo?: { kubeletVersion?: string; osImage?: string; architecture?: string }; capacity?: Record<string, string> } }
interface ContainerStatus { name: string; restartCount?: number; ready?: boolean; state?: { waiting?: { reason?: string } }; lastState?: { terminated?: { reason?: string; exitCode?: number; finishedAt?: string } } }
interface K8sPod { metadata: Meta & { deletionTimestamp?: string }; spec?: { nodeName?: string; containers?: { name: string; image?: string }[] }; status?: { phase?: string; reason?: string; startTime?: string; conditions?: Condition[]; containerStatuses?: ContainerStatus[] } }
interface K8sReplicaSet { metadata: Meta; spec?: { template?: { spec?: { containers?: { image?: string }[] } } } }
interface K8sService { metadata: Meta; spec?: { selector?: Record<string, string>; ports?: { port: number }[]; type?: string } }

/** Plain GET without redirects. Uses node:https because fetch cannot take a private certificate authority. */
function get(url: string, headers: Record<string, string>, timeoutMs: number, ca?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = (url.startsWith('https:') ? httpsRequest : httpRequest)(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs), ...(ca ? { ca } : {}) }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', (e) => reject((e as { cause?: Error }).cause?.name === 'TimeoutError' ? (e as { cause?: Error }).cause : e));
    req.end();
  });
}

const evidence = (kind: string, m: Meta) => `k8s:${kind}/${m.namespace ? `${m.namespace}/` : ''}${m.name}@${m.uid}`;

function nodeStatus(n: K8sNode): { status: EntityStatus; source: string } {
  const conditions = n.status?.conditions ?? [];
  const ready = conditions.find((c) => c.type === 'Ready');
  // Unknown means the control plane lost contact, which is not the same as a confirmed failure.
  if (!ready) return { status: 'unknown', source: 'Ready condition not reported' };
  if (ready.status === 'Unknown') return { status: 'unreachable', source: `Ready=Unknown (${ready.reason ?? 'no reason'})` };
  if (ready.status !== 'True') return { status: 'critical', source: `Ready=False (${ready.reason ?? 'no reason'})` };
  const pressure = conditions.filter((c) => c.type !== 'Ready' && c.status === 'True').map((c) => c.type);
  if (pressure.length) return { status: 'degraded', source: pressure.join(', ') };
  return { status: 'healthy', source: n.spec?.unschedulable ? 'Ready, cordoned' : 'Ready' };
}

function podStatus(p: K8sPod): { status: EntityStatus; source: string } {
  const phase = p.status?.phase ?? 'Unknown';
  const waiting = p.status?.containerStatuses?.map((c) => c.state?.waiting?.reason).find((r) => r && r !== 'ContainerCreating' && r !== 'PodInitializing');
  if (phase === 'Succeeded') return { status: 'terminated', source: phase };
  if (phase === 'Failed') return { status: 'critical', source: p.status?.reason ?? phase };
  if (waiting) return { status: 'critical', source: waiting };
  if (phase === 'Pending') return { status: 'degraded', source: phase };
  if (phase !== 'Running') return { status: 'unknown', source: phase };
  const ready = p.status?.conditions?.find((c) => c.type === 'Ready');
  if (ready?.status === 'False') return { status: 'degraded', source: 'Running, not ready' };
  return { status: 'healthy', source: 'Running' };
}

export class KubernetesAdapter implements InventoryAdapter {
  readonly manifest = manifest;
  readonly intervalSeconds: number;
  readonly #c: KubernetesConfig;
  constructor(config: KubernetesConfig) {
    this.#c = config;
    this.intervalSeconds = config.intervalSeconds ?? 30;
  }

  async #list<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    let cont = '';
    do {
      const url = `${this.#c.apiServer.replace(/\/$/, '')}${path}?limit=500${cont ? `&continue=${encodeURIComponent(cont)}` : ''}`;
      const token = await this.#c.token?.();
      let res: Awaited<ReturnType<typeof get>>;
      try { res = await get(url, { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, this.#c.timeoutMs ?? 15_000, this.#c.ca); }
      catch (e) { throw new KubernetesError(`The Kubernetes API cannot be reached: ${networkReason(e)}`); }
      if (res.status === 401) throw new KubernetesError('The Kubernetes API refused the token (401)');
      if (res.status === 403) throw new KubernetesError(`The token may not list ${path.split('/').at(-1)} (403)`);
      if (res.status !== 200) throw new KubernetesError(`The Kubernetes API answered ${res.status} for ${path}`);
      let body: { items?: T[]; metadata?: { continue?: string } };
      try { body = JSON.parse(res.body) as typeof body; } catch { throw new KubernetesError('This address does not answer like a Kubernetes API'); }
      items.push(...(body.items ?? []));
      cont = body.metadata?.continue ?? '';
    } while (cont);
    return items;
  }

  async collect(now: Date): Promise<InventorySnapshot> {
    const [nodes, pods, services, replicaSets] = await Promise.all([
      this.#list<K8sNode>('/api/v1/nodes'), this.#list<K8sPod>('/api/v1/pods'),
      this.#list<K8sService>('/api/v1/services'), this.#list<K8sReplicaSet>('/apis/apps/v1/replicasets'),
    ]);
    return this.normalize(now, nodes, pods, services, replicaSets);
  }

  normalize(now: Date, nodes: K8sNode[], pods: K8sPod[], services: K8sService[], replicaSets: K8sReplicaSet[]): InventorySnapshot {
    const cluster = this.#c.cluster;
    const domain = this.#c.clusterDomain ?? 'cluster.local';
    const entities: EntityObservation[] = [];
    const edges: EdgeObservation[] = [];
    const changes: ChangeObservation[] = [];
    const direct = { confidence: 1, resolution_method: 'direct' as const };
    const clusterKey: EntityKey = { kind: 'kubernetes_cluster', natural_key: cluster };
    entities.push({ kind: 'kubernetes_cluster', natural_key: cluster, name: cluster, status: 'healthy', source_status: 'API reachable', external_ids: { cluster } });

    for (const n of nodes) {
      const st = nodeStatus(n);
      const key: EntityKey = { kind: 'node', natural_key: `${cluster}/${n.metadata.name}` };
      const created = new Date(n.metadata.creationTimestamp);
      entities.push({
        ...key, natural_key: `${cluster}/${n.metadata.name}`, name: n.metadata.name, status: st.status, source_status: st.source, first_seen_at: created,
        external_ids: { node_uid: n.metadata.uid, node_name: n.metadata.name, cluster },
        labels: { ...(n.status?.nodeInfo?.architecture ? { arch: n.status.nodeInfo.architecture } : {}), ...(n.metadata.labels?.['node.kubernetes.io/instance-type'] ? { instance_type: n.metadata.labels['node.kubernetes.io/instance-type'] } : {}) },
        attributes: { kubelet_version: n.status?.nodeInfo?.kubeletVersion ?? null, os_image: n.status?.nodeInfo?.osImage ?? null, capacity: n.status?.capacity ?? {} },
      });
      edges.push({ from: clusterKey, to: key, type: 'CONTAINS', valid_from: created, ...direct, evidence_refs: [evidence('Node', n.metadata)] });
      const ready = n.status?.conditions?.find((c) => c.type === 'Ready');
      const at = ready?.lastTransitionTime ? new Date(ready.lastTransitionTime) : null;
      // A node's first transition to Ready is start-up, not a change worth showing.
      if (ready && at && at.getTime() - created.getTime() > 10 * 60_000) {
        changes.push({ key: `node-ready:${n.metadata.uid}:${ready.lastTransitionTime}`, at, type: 'node_condition', entity: key,
          message: ready.status === 'True' ? `Node ${n.metadata.name} became Ready` : `Node ${n.metadata.name} is not Ready: ${ready.reason ?? 'no reason given'}` });
      }
    }

    const rsByUid = new Map(replicaSets.map((r) => [r.metadata.uid, r]));
    const workloads = new Map<string, EntityObservation>();
    const podWorkload = new Map<string, EntityKey>();
    const namespaces = new Set<string>();

    for (const p of pods) {
      const ns = p.metadata.namespace ?? 'default';
      if (!namespaces.has(ns)) {
        namespaces.add(ns);
        const nsKey: EntityKey = { kind: 'namespace', natural_key: `${cluster}/${ns}` };
        entities.push({ kind: 'namespace', natural_key: `${cluster}/${ns}`, name: ns, status: 'healthy', external_ids: { namespace: ns, cluster } });
        edges.push({ from: clusterKey, to: nsKey, type: 'CONTAINS', valid_from: now, ...direct, evidence_refs: [`k8s:Namespace/${ns}`] });
      }
      const st = podStatus(p);
      const key: EntityKey = { kind: 'pod', natural_key: p.metadata.uid };
      const started = new Date(p.status?.startTime ?? p.metadata.creationTimestamp);
      const statuses = p.status?.containerStatuses ?? [];
      const restarts = statuses.reduce((sum, c) => sum + (c.restartCount ?? 0), 0);
      entities.push({
        kind: 'pod', natural_key: p.metadata.uid, name: p.metadata.name, status: st.status, source_status: st.source, first_seen_at: started,
        external_ids: { pod_uid: p.metadata.uid, pod_name: p.metadata.name, namespace: ns, cluster },
        attributes: { restarts, containers: (p.spec?.containers ?? []).map((c) => ({ name: c.name, image: c.image ?? null })) },
      });
      const ev = [evidence('Pod', p.metadata)];
      edges.push({ from: { kind: 'namespace', natural_key: `${cluster}/${ns}` }, to: key, type: 'CONTAINS', valid_from: started, ...direct, evidence_refs: ev });
      if (p.spec?.nodeName) {
        edges.push({ from: key, to: { kind: 'node', natural_key: `${cluster}/${p.spec.nodeName}` }, type: 'SCHEDULED_ON', valid_from: started, ...direct, evidence_refs: ev });
      }
      for (const c of statuses) {
        const t = c.lastState?.terminated;
        if (c.restartCount && t?.finishedAt) {
          changes.push({ key: `restart:${p.metadata.uid}:${c.name}:${c.restartCount}`, at: new Date(t.finishedAt), type: 'restart', entity: key,
            message: `Container ${c.name} in ${p.metadata.name} restarted: ${t.reason ?? 'unknown reason'}${t.exitCode === undefined ? '' : ` (exit ${t.exitCode})`}` });
        }
      }
      const owner = p.metadata.ownerReferences?.find((o) => o.controller) ?? p.metadata.ownerReferences?.[0];
      if (owner) {
        const rs = owner.kind === 'ReplicaSet' ? rsByUid.get(owner.uid) : undefined;
        const top = rs?.metadata.ownerReferences?.find((o) => o.controller) ?? owner;
        const natural = `${cluster}/${ns}/${top.kind}/${top.name}`;
        const wKey: EntityKey = { kind: 'workload', natural_key: natural };
        podWorkload.set(p.metadata.uid, wKey);
        const w = workloads.get(natural);
        const healthy = st.status === 'healthy';
        if (!w) {
          workloads.set(natural, { kind: 'workload', natural_key: natural, name: top.name, status: healthy ? 'healthy' : 'degraded', source_status: top.kind,
            external_ids: { workload_uid: top.uid, workload_name: top.name, workload_kind: top.kind, namespace: ns, cluster }, attributes: { pods: 1, ready: healthy ? 1 : 0 } });
        } else {
          const a = w.attributes as { pods: number; ready: number };
          a.pods++;
          if (healthy) a.ready++; else w.status = 'degraded';
        }
        edges.push({ from: wKey, to: key, type: 'DEPLOYED_AS', valid_from: started, ...direct, evidence_refs: ev });
      }
    }
    for (const w of workloads.values()) if ((w.attributes as { ready: number }).ready === 0) w.status = 'critical';
    entities.push(...workloads.values());

    for (const rs of replicaSets) {
      const revision = Number(rs.metadata.annotations?.['deployment.kubernetes.io/revision'] ?? 0);
      const owner = rs.metadata.ownerReferences?.find((o) => o.controller);
      if (revision > 1 && owner) {
        const ns = rs.metadata.namespace ?? 'default';
        const image = rs.spec?.template?.spec?.containers?.[0]?.image;
        changes.push({ key: `rollout:${rs.metadata.uid}`, at: new Date(rs.metadata.creationTimestamp), type: 'deployment',
          entity: { kind: 'workload', natural_key: `${cluster}/${ns}/${owner.kind}/${owner.name}` },
          message: `${owner.name} rolled out revision ${revision}${image ? ` (${image})` : ''}` });
      }
    }

    const targets: ServiceTarget[] = [];
    for (const s of services) {
      const selector = Object.entries(s.spec?.selector ?? {});
      const ns = s.metadata.namespace ?? 'default';
      if (!selector.length) continue;
      const matched = pods.filter((p) => (p.metadata.namespace ?? 'default') === ns && selector.every(([k, v]) => p.metadata.labels?.[k] === v));
      const owners = new Map<string, EntityKey>();
      for (const p of matched) { const w = podWorkload.get(p.metadata.uid); if (w && 'natural_key' in w) owners.set(w.natural_key, w); }
      const names = [`${s.metadata.name}.${ns}`, `${s.metadata.name}.${ns}.svc`, `${s.metadata.name}.${ns}.svc.${domain}`];
      const addresses = names.flatMap((n) => [n, ...(s.spec?.ports ?? []).map((p) => `${n}:${p.port}`)]);
      for (const workload of owners.values()) targets.push({ addresses, workload, since: new Date(s.metadata.creationTimestamp), evidence_ref: evidence('Service', s.metadata) });
    }

    return { observed_at: now, entities, edges, changes, services: targets, complete_kinds: ['node', 'pod', 'workload'], scope: `kubernetes:${cluster}` };
  }
}
