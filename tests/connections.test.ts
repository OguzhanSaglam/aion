import { createHmac } from 'node:crypto';
import { checkTarget, createChannel, type Db, deliverNotifications, evaluateAlerts, listChannels, loadAccess, loadConnections, queueTest, Runtime, saveConnection, SecretBox, slackBody, tick, upsertEntities } from '@toagis/core';
import { startUpstreams, type Upstreams, World } from '@toagis/simulator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDb, server, twoTenants } from './helpers.ts';

const box = new SecretBox('test-secret-key-test-secret-key-00');
let db: Db;
let up: Upstreams;
const access = async () => { const [u] = await db.system((tx) => tx.query(`SELECT id, name FROM users WHERE subject = 'dev|admin'`)); return loadAccess(db, { userId: u!.id, subject: 'dev|admin', name: u!.name }, 'acme'); };
beforeAll(async () => { db = await freshDb(); await twoTenants(db); up = await startUpstreams(new World(Date.now())); });
afterAll(async () => { await up.close(); await db.close(); });

describe('credentials at rest', () => {
  it('are encrypted, bound to their row, and unreadable with another key', () => {
    const sealed = box.seal('hunter2', 'a');
    expect(sealed).not.toContain('hunter2');
    expect(box.seal('hunter2', 'a')).not.toBe(sealed);
    expect(box.open(sealed, 'a')).toBe('hunter2');
    expect(() => box.open(sealed, 'b')).toThrow('could not be decrypted');
    expect(() => new SecretBox('t'.repeat(40)).open(sealed, 'a')).toThrow('TOAGIS_SECRET_KEY');
  });
});

describe('connection targets', () => {
  it.each(['http://169.254.169.254/latest', 'http://[fe80::1]/', 'http://0.0.0.0:80', 'file:///etc/passwd', 'http://user:pw@host/', 'nonsense', 'http://[::ffff:169.254.169.254]/', 'http://2852039166/'])('refuses %s', async (url) => { await expect(checkTarget(url)).rejects.toMatchObject({ status: 400 }); });
  it('accepts internal monitoring addresses', async () => { expect(await checkTarget('http://10.1.2.3:9090/')).toBe('http://10.1.2.3:9090'); });
});

describe('connections saved in the console', () => {
  it('start collecting, and never show the token again', async () => {
    const api = await server(db);
    const admin = await api.login('admin');
    const k8s = await admin('PUT', '/api/v1/connections', { body: { type: 'kubernetes', config: { url: up.url, cluster: 'demo-cluster' }, token: 'very-secret-token' } });
    expect(k8s.json()).toEqual({ id: 'kubernetes:demo-cluster', ok: true, error: null });
    const prom = await admin('PUT', '/api/v1/connections', { body: { type: 'prometheus', config: { url: up.url, cluster: 'demo-cluster', linux: true, nvidia_gpu: true } } });
    expect(prom.json()).toMatchObject({ ok: true });
    const list = await admin('GET', '/api/v1/connections');
    expect(list.json().items.map((c: { id: string; has_token: boolean }) => [c.id, c.has_token])).toEqual([['kubernetes:demo-cluster', true], ['prometheus', false]]);
    expect(list.body).not.toContain('very-secret-token');
    expect(JSON.stringify(await db.system((tx) => tx.query('SELECT * FROM connections')))).not.toContain('very-secret-token');
    expect((await admin('GET', '/api/v1/entities?kind=node')).json().total).toBe(4);
    expect((await admin('GET', '/api/v1/gpus')).json().items).toHaveLength(4);
    expect((await (await api.login('viewer'))('GET', '/api/v1/connections')).statusCode).toBe(403);
    await api.app.close();
  });
  it('reports a wrong address right away and keeps the rest working', async () => {
    const api = await server(db);
    const admin = await api.login('admin');
    const bad = (await admin('PUT', '/api/v1/connections', { body: { type: 'kubernetes', config: { url: 'http://127.0.0.1:1', cluster: 'broken' } } })).json();
    expect(bad).toMatchObject({ ok: false, error: 'The Kubernetes API cannot be reached: the connection was refused' });
    expect((await admin('DELETE', '/api/v1/connections/kubernetes:broken')).statusCode).toBe(200);
    await api.app.close();
  });
  it('drops the stored token when the address changes', async () => {
    const a = await access();
    await saveConnection(db, a, box, { type: 'kubernetes', config: { url: 'http://10.0.0.1', cluster: 'x' }, token: 'abc' });
    expect((await loadConnections(db, 'acme', box)).list.find((c) => c.id === 'kubernetes:x')!.token).toBe('abc');
    await saveConnection(db, a, box, { type: 'kubernetes', config: { url: 'http://10.0.0.2', cluster: 'x' } });
    expect((await loadConnections(db, 'acme', box)).list.find((c) => c.id === 'kubernetes:x')!.token).toBeNull();
    await db.system((tx) => tx.query(`DELETE FROM connections WHERE id = 'kubernetes:x'`));
  });
  it('reports a credential it can no longer decrypt, and leaves the others working', async () => {
    const other = new Runtime({ box: new SecretBox('a-different-key-a-different-key-000') });
    const rt = await other.for(db, 'acme');
    await tick(db, 'acme', rt, { lastSync: new Map() });
    const s = await db.tenant('acme', (tx) => tx.query('SELECT id, last_error FROM adapter_status ORDER BY id'));
    expect(s.find((r) => r.id.startsWith('kubernetes'))!.last_error).toContain('TOAGIS_SECRET_KEY');
    expect(s.find((r) => r.id === 'linux')!.last_error).toBeNull();
  });
  it('gives each tenant only its own connections', async () => {
    const rt = new Runtime({ box: new SecretBox('test-secret-key-test-secret-key-00') });
    expect((await rt.for(db, 'umbrella')).metrics).toBeNull();
    expect((await rt.for(db, 'acme')).adapters.map((x) => x.id)).toEqual(['kubernetes:demo-cluster', 'linux', 'nvidia-dcgm']);
  });
});

describe('notifications', () => {
  const T = Date.now();
  it('are queued with the incident, signed, retried with back-off, and sent once', async () => {
    const a = await access();
    const hook = await createChannel(db, a, box, { type: 'webhook', name: 'ops', url: 'https://10.9.9.9/hook', min_severity: 'warning' });
    await createChannel(db, a, box, { type: 'slack', name: 'slack', url: 'https://10.9.9.8/services/x', min_severity: 'critical' });
    await db.tenant('acme', (tx) => upsertEntities(tx, [{ kind: 'node', natural_key: 'nn', name: 'node <!channel>', status: 'critical', source_status: 'Ready=False' }], { source: 't', at: new Date(T), authoritative: true }));
    await evaluateAlerts(db, 'acme', null, new Date(T));
    await evaluateAlerts(db, 'acme', null, new Date(T + 1000));
    const calls: { url: string; body: string; headers: Record<string, string> }[] = [];
    let up = false;
    const send = (async (url: string, init: RequestInit) => { calls.push({ url, body: String(init.body), headers: init.headers as Record<string, string> }); return new Response('', { status: up ? 200 : 503 }); }) as unknown as typeof fetch;
    const at = (ms: number) => deliverNotifications(db, 'acme', { box, publicUrl: 'https://toagis.example', send, now: new Date(T + ms) });
    expect(await at(60_000)).toBe(0);
    expect(calls).toHaveLength(2);
    up = true;
    expect(await at(61_000)).toBe(0); // backing off
    expect(await at(80_000)).toBe(2);
    expect(await at(9_000_000)).toBe(0);
    const w = calls.find((c) => c.url.includes('hook'))!;
    const [, ts, sig] = w.headers['x-toagis-signature']!.match(/^t=(\d+),v1=(\w+)$/)!;
    expect(sig).toBe(createHmac('sha256', hook.signing_key!).update(`${ts}.${w.body}`).digest('hex'));
    expect(JSON.parse(w.body)).toMatchObject({ event: 'incident.opened', incident: { severity: 'critical', number: expect.any(Number) }, url: expect.stringContaining('https://toagis.example/incidents/') });
    const slack = JSON.parse(calls.find((c) => c.url.includes('services'))!.body).text as string;
    expect(slack).toContain('node &lt;!channel&gt;');
    expect(slack).not.toContain('<!channel>');
  });
  it('are tested on request and keep the URL secret', async () => {
    const [c] = await db.tenant('acme', listChannels);
    await db.tenant('acme', (tx) => queueTest(tx, c!.id));
    expect(await deliverNotifications(db, 'acme', { box, publicUrl: 'x', send: (async () => new Response('')) as unknown as typeof fetch })).toBe(1);
    expect(JSON.stringify(await db.tenant('acme', listChannels))).not.toContain('10.9.9.9');
    expect(slackBody({ event: 'test' }, 'x').text).toContain('works');
  });
});

it('keeps evaluating when a source fails', async () => {
  const rt = await new Runtime({ box: new SecretBox('test-secret-key-test-secret-key-00') }).for(db, 'acme');
  up.failKubernetes(true);
  await tick(db, 'acme', rt, { lastSync: new Map() });
  const rows = await db.tenant('acme', (tx) => tx.query('SELECT id, last_error, last_success_at IS NOT NULL AS ok FROM adapter_status ORDER BY id'));
  up.failKubernetes(false);
  expect(rows.map((r) => [r.id, Boolean(r.last_error), r.ok])).toEqual([['kubernetes:demo-cluster', true, true], ['linux', false, true], ['nvidia-dcgm', false, true]]);
});
