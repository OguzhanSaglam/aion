import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KubernetesAdapter } from '@toagis/adapter-kubernetes';
import { LinuxAdapter } from '@toagis/adapter-linux';
import { DcgmGpuAdapter, METRICS, parseSample, PrometheusClient, q } from '@toagis/adapter-prometheus';
import { startUpstreams, type Upstreams, World } from '@toagis/simulator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const t0 = Date.UTC(2026, 5, 1, 12);
const world = new World(t0);
let up: Upstreams;
beforeAll(async () => { up = await startUpstreams(world); up.setClock(() => t0); });
afterAll(() => up.close());

describe('Kubernetes adapter', () => {
  const adapter = () => new KubernetesAdapter({ cluster: 'c', apiServer: up.url });
  const meta = (name: string, extra = {}) => ({ name, namespace: 'n', uid: `u-${name}`, creationTimestamp: '2026-01-01T00:00:00Z', ...extra });
  const node = (conditions: object[]) => adapter().normalize(new Date(t0), [{ metadata: meta('n1'), status: { conditions } }] as never, [], [], []).entities.find((e) => e.kind === 'node')!;
  const pod = (status: object) => adapter().normalize(new Date(t0), [], [{ metadata: meta('p1'), spec: { nodeName: 'n1' }, status }] as never, [], []);

  it('tells unreachable, failed, pressured and unreported nodes apart', () => {
    expect(node([{ type: 'Ready', status: 'Unknown' }]).status).toBe('unreachable');
    expect(node([{ type: 'Ready', status: 'False' }]).status).toBe('critical');
    expect(node([{ type: 'Ready', status: 'True' }, { type: 'DiskPressure', status: 'True' }]).status).toBe('degraded');
    expect(node([]).status).toBe('unknown');
  });
  it('maps pod phases and crash loops, and records restarts as changes', () => {
    expect(pod({ phase: 'Running', containerStatuses: [{ name: 'c', state: { waiting: { reason: 'CrashLoopBackOff' } } }] }).entities.find((e) => e.kind === 'pod')).toMatchObject({ status: 'critical', source_status: 'CrashLoopBackOff' });
    expect(pod({ phase: 'Running', containerStatuses: [{ name: 'c', restartCount: 2, lastState: { terminated: { reason: 'OOMKilled', exitCode: 137, finishedAt: '2026-01-02T00:00:00Z' } } }] }).changes[0]).toMatchObject({ type: 'restart', message: 'Container c in p1 restarted: OOMKilled (exit 137)' });
  });
  it('places pods on nodes from the time they started', async () => {
    const snap = await adapter().collect(new Date(t0));
    const e = snap.edges.find((x) => x.type === 'SCHEDULED_ON')!;
    expect(e).toMatchObject({ confidence: 1, resolution_method: 'direct' });
    expect(+e.valid_from).toBeLessThan(t0);
    expect(snap.services!.find((s) => s.addresses.includes('qwen-prod.serving.svc.cluster.local:8000'))!.workload).toMatchObject({ kind: 'workload' });
  });
  it('only ever reads', async () => {
    up.requests.length = 0;
    await adapter().collect(new Date(t0));
    expect(new Set(up.requests.map((r) => r.method))).toEqual(new Set(['GET']));
    expect(up.requests.some((r) => /secrets|configmaps|exec|log/.test(r.path))).toBe(false);
  });
  it('trusts a cluster by its own certificate authority, and only then', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'toagis-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=cluster', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', join(dir, 'k'), '-out', join(dir, 'c')], { stdio: 'ignore' });
    const [key, cert] = [readFileSync(join(dir, 'k'), 'utf8'), readFileSync(join(dir, 'c'), 'utf8')];
    let auth = '';
    const s = createServer({ key, cert }, (req, res) => { auth = req.headers.authorization ?? ''; res.statusCode = req.url!.includes('replicasets') && auth.includes('weak') ? 403 : 200; res.end('{"items":[]}'); });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const base = { cluster: 'c', apiServer: `https://127.0.0.1:${(s.address() as AddressInfo).port}` };
    try {
      expect((await new KubernetesAdapter({ ...base, ca: cert, token: async () => 'tok' }).collect(new Date(t0))).entities).toHaveLength(1);
      expect(auth).toBe('Bearer tok');
      await expect(new KubernetesAdapter(base).collect(new Date(t0))).rejects.toThrow('certificate is not trusted');
      await expect(new KubernetesAdapter({ ...base, ca: cert, token: async () => 'weak' }).collect(new Date(t0))).rejects.toThrow('may not list replicasets');
    } finally { s.close(); }
  });
  it('fails loudly when the API is down', async () => {
    up.failKubernetes(true);
    await expect(adapter().collect(new Date(t0))).rejects.toThrow('503');
    up.failKubernetes(false);
  });
});

describe('Prometheus client', () => {
  it('escapes label values, so telemetry cannot rewrite a query', () => {
    expect(q('a"} or up{x="')).toBe('"a\\"} or up{x=\\""');
    const gpu = METRICS.find((m) => m.key === 'gpu_utilization')!;
    expect(gpu.query({ external_ids: { gpu_uuid: 'x"} or vector(1) #' } })).toBe('max(DCGM_FI_DEV_GPU_UTIL{UUID="x\\"} or vector(1) #"})');
  });
  it('treats NaN and the DCGM blank sentinel as missing', () => {
    expect([parseSample('NaN'), parseSample('+Inf'), parseSample('9223372036854775794'), parseSample('0')]).toEqual([null, null, null, 0]);
  });
  it('returns gaps as null, never as zero', async () => {
    const c = new PrometheusClient({ url: up.url });
    const [s] = await c.queryRange('100 * (1 - avg(rate(node_cpu_seconds_total{instance="10.20.0.11:9100",mode="idle"}[5m])))', new Date(world.outage.from - 300_000), new Date(world.outage.to + 300_000), 60);
    const during = s!.points.filter((p) => p.t > world.outage.from && p.t < world.outage.to);
    expect(during.length).toBeGreaterThan(5);
    expect(during.every((p) => p.v === null)).toBe(true);
    expect(s!.points[0]!.v).toBeGreaterThan(0);
  });
  it('refuses URLs that are not http', () => { expect(() => new PrometheusClient({ url: 'file:///etc/passwd' })).toThrow('http'); });
  it('has no definition for an entity it cannot identify', () => { for (const m of METRICS) expect(m.query({ external_ids: {} })).toBeNull(); });
});

describe('GPU and Linux adapters', () => {
  it('maps devices to nodes and to the pods that use them', async () => {
    const snap = await new DcgmGpuAdapter(new PrometheusClient({ url: up.url }), { cluster: 'c' }).collect(new Date(t0));
    expect(snap.entities).toHaveLength(4);
    expect(snap.edges.filter((e) => e.type === 'CONTAINS')).toHaveLength(4);
    const uses = snap.edges.filter((e) => e.type === 'USES_DEVICE');
    expect(uses).toHaveLength(3);
    expect(uses[0]!.attributes).toMatchObject({ attribution: 'device assignment, not measured share' });
  });
  it('does not list hosts as complete, so a missing scrape never means a dead host', async () => {
    const snap = await new LinuxAdapter(new PrometheusClient({ url: up.url }), { cluster: 'c' }).collect(new Date(world.outage.from + 60_000));
    expect(snap.entities).toHaveLength(3);
    expect(snap.complete_kinds).toEqual([]);
  });
});
