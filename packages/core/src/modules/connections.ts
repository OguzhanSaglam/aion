import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { Severity } from '@toagis/contracts';
import type { Db, TenantTx } from '../db.ts';
import type { SecretBox } from '../secrets.ts';
import { AppError, badRequest, iso, newId, newSecret, notFound, sha256 } from '../util.ts';
import { audit } from './audit.ts';
import type { Access } from './identity.ts';

/**
 * Admins may point Toagis XV at internal addresses, since that is where monitoring runs. Cloud metadata and
 * link-local addresses are refused, because reading them would hand out the server's own credentials.
 */
const FORBIDDEN = [/^169\.254\./, /^0\./, /^fe[89ab][0-9a-f]:/i, /^fd00:ec2::254$/i, /^::$/, /^100\.100\.100\.200$/, /^::ffff:(169\.254\.|0\.|100\.100\.100\.200)/i, /^::ffff:a9fe:/i];
export async function checkTarget(raw: string): Promise<string> {
  let url: URL;
  try { url = new URL(raw); } catch { throw badRequest('Enter a full URL, such as https://prometheus.example.com'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw badRequest('The URL must start with https:// or http://');
  if (url.username || url.password) throw badRequest('Put credentials in the token field, not in the URL');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => { throw badRequest(`The name ${host} could not be resolved from the Toagis XV server`); })).map((a) => a.address);
  if (addresses.some((a) => FORBIDDEN.some((re) => re.test(a)))) throw badRequest('This address is not allowed');
  return url.toString().replace(/\/$/, '');
}

export interface ConnectionConfig { url: string; cluster?: string; org_id?: string; linux?: boolean; nvidia_gpu?: boolean; cluster_domain?: string; ca?: string }
export interface StoredConnection { id: string; type: 'prometheus' | 'kubernetes'; config: ConnectionConfig; token: string | null; /** Set when the stored token cannot be used. */ problem?: string }
const context = (tenant: string, id: string) => `connection:${tenant}:${id}`;
const NAME = /^[a-z0-9][a-z0-9.-]{0,62}$/i;

export async function loadConnections(db: Db, tenantId: string, box: SecretBox): Promise<{ version: string; list: StoredConnection[] }> {
  const rows = await db.tenant(tenantId, (tx) => tx.query('SELECT id, type, config, secret, updated_at FROM connections WHERE tenant_id = $1 ORDER BY id', [tenantId]));
  return { version: sha256(rows.map((r) => `${r.id}@${+r.updated_at}`).join()), list: rows.map((r) => {
    const c = { id: r.id, type: r.type, config: r.config, token: null };
    // One unusable credential must not take the organization's other sources down with it.
    try { return { ...c, token: r.secret ? box.open(r.secret, context(tenantId, r.id)) : null }; } catch (e) { return { ...c, problem: (e as Error).message }; }
  }) };
}
export const listConnections = async (tx: TenantTx) => (await tx.query('SELECT id, type, config, secret IS NOT NULL AS has_token, created_by, updated_at FROM connections WHERE tenant_id = $1 ORDER BY type, id', [tx.tenantId])).map((r) => ({ ...r, updated_at: iso(r.updated_at) }));

export async function saveConnection(db: Db, access: Access, box: SecretBox, i: { type: 'prometheus' | 'kubernetes'; config: ConnectionConfig; token?: string | null }): Promise<{ id: string }> {
  const url = await checkTarget(i.config.url);
  if (i.config.cluster && !NAME.test(i.config.cluster)) throw badRequest('Use letters, digits, dots and dashes for the cluster name');
  if (i.type === 'kubernetes' && !i.config.cluster) throw badRequest('Name the cluster');
  if ((i.config.nvidia_gpu || i.config.linux) && !i.config.cluster) throw badRequest('Name the cluster whose nodes these hosts and GPUs belong to');
  if (i.config.ca && !/-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----/.test(i.config.ca)) throw badRequest('Paste the certificate in PEM format, including the BEGIN and END lines');
  const id = i.type === 'prometheus' ? 'prometheus' : `kubernetes:${i.config.cluster}`;
  const config: ConnectionConfig = { url, ...(i.config.cluster ? { cluster: i.config.cluster } : {}), ...(i.type === 'prometheus' ? { linux: i.config.linux ?? false, nvidia_gpu: i.config.nvidia_gpu ?? false, ...(i.config.org_id ? { org_id: i.config.org_id } : {}) } : { ...(i.config.cluster_domain ? { cluster_domain: i.config.cluster_domain } : {}), ...(i.config.ca ? { ca: i.config.ca } : {}) }) };
  const token = i.token?.trim();
  await db.tenant(access.tenantId, async (tx) => {
    const [old] = await tx.query('SELECT config FROM connections WHERE tenant_id = $1 AND id = $2', [tx.tenantId, id]);
    // Keeping a stored token while the address changes would let an admin send it to a server of their choice.
    if (old && !token && (old.config as ConnectionConfig).url !== url) await tx.query('UPDATE connections SET secret = NULL WHERE tenant_id = $1 AND id = $2', [tx.tenantId, id]);
    await tx.query(
      `INSERT INTO connections AS c (id, tenant_id, type, config, secret, created_by) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id, id) DO UPDATE SET config = excluded.config, secret = coalesce(excluded.secret, c.secret), updated_at = now()`,
      [id, tx.tenantId, i.type, JSON.stringify(config), token ? box.seal(token, context(tx.tenantId, id)) : null, access.principal.name]);
    await audit(tx, { actor: access.principal.subject, action: 'connection.save', target: id, outcome: 'success', detail: { url, token_changed: Boolean(token) } });
  });
  return { id };
}
export async function deleteConnection(tx: TenantTx, access: Access, id: string): Promise<void> {
  const [r] = await tx.query('DELETE FROM connections WHERE tenant_id = $1 AND id = $2 RETURNING type', [tx.tenantId, id]);
  if (!r) throw notFound('Connection');
  await tx.query('DELETE FROM adapter_status WHERE tenant_id = $1 AND (id = $2 OR ($3 AND id IN (\'linux\', \'nvidia-dcgm\')))', [tx.tenantId, id, r.type === 'prometheus']);
  await audit(tx, { actor: access.principal.subject, action: 'connection.delete', target: id, outcome: 'success' });
}

// Notifications
const channelContext = (tenant: string, id: string) => `channel:${tenant}:${id}`;
export async function createChannel(db: Db, access: Access, box: SecretBox, i: { type: 'slack' | 'webhook'; name: string; url: string; min_severity: Severity }): Promise<{ id: string; signing_key: string | null }> {
  const url = await checkTarget(i.url);
  if (!url.startsWith('https:')) throw badRequest('Notification URLs must use https');
  const name = i.name.trim();
  if (!name || name.length > 80) throw badRequest('Enter a name of up to 80 characters');
  const id = newId('chn');
  const key = i.type === 'webhook' ? newSecret('toagis_whsec') : null;
  await db.tenant(access.tenantId, async (tx) => {
    await tx.query('INSERT INTO notification_channels (id, tenant_id, type, name, secret, min_severity, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, tx.tenantId, i.type, name, box.seal(JSON.stringify({ url, key }), channelContext(tx.tenantId, id)), i.min_severity, access.principal.name]);
    await audit(tx, { actor: access.principal.subject, action: 'channel.create', target: id, outcome: 'success', detail: { type: i.type, name, host: new URL(url).host } });
  });
  return { id, signing_key: key };
}
export const openChannel = (box: SecretBox, tenant: string, id: string, sealed: string) => JSON.parse(box.open(sealed, channelContext(tenant, id))) as { url: string; key: string | null };
export const listChannels = (tx: TenantTx) => tx.query(
  `SELECT c.id, c.type, c.name, c.min_severity, c.enabled, c.created_by, c.created_at, (SELECT jsonb_build_object('state', d.state, 'at', coalesce(d.sent_at, d.created_at), 'error', d.last_error) FROM notification_deliveries d WHERE d.channel_id = c.id ORDER BY d.id DESC LIMIT 1) AS last_delivery
   FROM notification_channels c WHERE c.tenant_id = $1 ORDER BY c.created_at`, [tx.tenantId]);
export async function deleteChannel(tx: TenantTx, access: Access, id: string): Promise<void> {
  if (!(await tx.query('DELETE FROM notification_channels WHERE tenant_id = $1 AND id = $2 RETURNING id', [tx.tenantId, id])).length) throw notFound('Channel');
  await audit(tx, { actor: access.principal.subject, action: 'channel.delete', target: id, outcome: 'success' });
}
export const tooMany = () => new AppError(429, 'rate_limited', 'Too many attempts. Wait a minute and try again.');
