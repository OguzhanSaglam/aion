import { createHmac } from 'node:crypto';
import type { Db, TenantTx } from '../db.ts';
import type { SecretBox } from '../secrets.ts';
import { iso, notFound } from '../util.ts';
import { checkTarget, openChannel } from './connections.ts';

export type IncidentEventName = 'incident.opened' | 'incident.escalated' | 'incident.reopened' | 'incident.mitigated' | 'incident.resolved' | 'test';
const RANK = { critical: 0, warning: 1, info: 2 } as Record<string, number>;

/** Queued in the same transaction as the incident change, so a crash can neither lose nor invent one. */
export async function queueNotifications(tx: TenantTx, incidentId: string, event: IncidentEventName, now = new Date()): Promise<void> {
  const [i] = await tx.query('SELECT i.id, i.number, i.title, i.severity, i.state, i.started_at, e.name AS entity, e.kind FROM incidents i JOIN entities e ON e.id = i.primary_entity_id WHERE i.tenant_id = $1 AND i.id = $2', [tx.tenantId, incidentId]);
  if (!i) return;
  const channels = await tx.query('SELECT id, min_severity FROM notification_channels WHERE tenant_id = $1 AND enabled', [tx.tenantId]);
  const payload = { event, at: iso(now), organization: tx.tenantId, incident: { id: i.id, number: i.number, title: i.title, severity: i.severity, state: i.state, started_at: iso(i.started_at), resource: { name: i.entity, kind: i.kind } } };
  for (const c of channels) {
    if (RANK[i.severity]! > RANK[c.min_severity]!) continue;
    await tx.query('INSERT INTO notification_deliveries (tenant_id, channel_id, incident_id, event, payload) VALUES ($1,$2,$3,$4,$5)', [tx.tenantId, c.id, incidentId, event, JSON.stringify(payload)]);
  }
}
export async function queueTest(tx: TenantTx, channelId: string): Promise<void> {
  if (!(await tx.query('SELECT 1 FROM notification_channels WHERE tenant_id = $1 AND id = $2', [tx.tenantId, channelId])).length) throw notFound('Channel');
  await tx.query(`INSERT INTO notification_deliveries (tenant_id, channel_id, event, payload) VALUES ($1,$2,'test',$3)`, [tx.tenantId, channelId, JSON.stringify({ event: 'test', at: iso(new Date()), organization: tx.tenantId })]);
}

type Payload = { event: IncidentEventName; incident?: { id: string; number: number; title: string; severity: string; state: string; resource: { name: string } } };
const HEAD: Record<IncidentEventName, string> = { 'incident.opened': 'New incident', 'incident.escalated': 'Severity raised', 'incident.reopened': 'Incident reopened', 'incident.mitigated': 'Alerts cleared', 'incident.resolved': 'Incident resolved', test: 'Test message' };
/** Titles contain names from telemetry, so Slack control characters are escaped: no injected links or @channel. */
const plain = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const slackBody = (p: Payload, publicUrl: string) => ({
  text: p.incident ? `*${HEAD[p.event]}* #${p.incident.number} (${p.incident.severity}): ${plain(p.incident.title)}\n<${publicUrl}/incidents/${p.incident.id}|Open in Toagis XV>` : 'Toagis XV test message. This channel works.',
});

const MAX_ATTEMPTS = 6;
export async function deliverNotifications(db: Db, tenantId: string, o: { box: SecretBox; publicUrl: string; now?: Date; send?: typeof fetch; check?: (url: string) => Promise<string> }): Promise<number> {
  const now = o.now ?? new Date();
  const due = await db.tenant(tenantId, (tx) => tx.query(
    `SELECT d.id, d.event, d.payload, d.attempts, c.id AS channel, c.type, c.secret FROM notification_deliveries d JOIN notification_channels c ON c.id = d.channel_id WHERE d.tenant_id = $1 AND d.state = 'pending' AND d.next_attempt_at <= $2 ORDER BY d.id LIMIT 50`, [tenantId, iso(now)]));
  let sent = 0;
  for (const d of due) {
    let error: string | null = null;
    try {
      const { url, key } = openChannel(o.box, tenantId, d.channel, d.secret);
      // Checked again at send time: the name may point somewhere else than when it was saved.
      await (o.check ?? checkTarget)(url);
      const payload = { ...d.payload, ...(d.payload.incident ? { url: `${o.publicUrl}/incidents/${d.payload.incident.id}` } : {}) };
      const body = JSON.stringify(d.type === 'slack' ? slackBody(d.payload, o.publicUrl) : payload);
      const ts = Math.floor(+now / 1000);
      const res = await (o.send ?? fetch)(url, { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json', ...(key ? { 'x-toagis-delivery': String(d.id), 'x-toagis-signature': `t=${ts},v1=${createHmac('sha256', key).update(`${ts}.${body}`).digest('hex')}` } : {}) } });
      if (!res.ok) error = `The receiver answered ${res.status}`;
    } catch (e) { error = `Not delivered (${(e as Error).name === 'AppError' ? 'address not allowed' : (e as Error).name})`; }
    const attempts = d.attempts + 1;
    if (!error) sent++;
    await db.tenant(tenantId, (tx) => tx.query(`UPDATE notification_deliveries SET state = $3, attempts = $4, last_error = $5, sent_at = $6, next_attempt_at = $7 WHERE tenant_id = $1 AND id = $2`,
      [tenantId, d.id, error ? (attempts >= MAX_ATTEMPTS ? 'failed' : 'pending') : 'sent', attempts, error, error ? null : iso(now), iso(+now + Math.min(3600, 15 * 4 ** (attempts - 1)) * 1000)]));
  }
  return sent;
}
