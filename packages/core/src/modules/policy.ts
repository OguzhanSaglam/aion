import { ACTION_CATALOG, type ActionDefinition, type EntityKind, findAction, type PolicyDecision, type RiskLevel } from '@toagis/contracts';
import { inputErrors } from '@toagis/contracts/validate';
import type { Row, TenantTx } from '../db.ts';
import { AppError, badRequest, iso, isoOrNull, newId, notFound } from '../util.ts';
import { addIncidentEvent, getIncident } from './alerting.ts';
import { audit } from './audit.ts';
import type { Access } from './identity.ts';
import { getEntity } from './inventory.ts';

export interface PolicyMatch { risk?: RiskLevel[]; action_ids?: string[]; target_kinds?: EntityKind[] }
interface PolicyRow extends Row { id: string; name: string; enabled: boolean; effect: 'deny' | 'require_approval'; match: PolicyMatch }

export const DEFAULT_POLICIES = [
  { id: 'approve-medium-high', name: 'Approval for medium and high risk', description: 'Every medium or high risk action needs a decision from an approver who did not request it.', effect: 'require_approval', match: { risk: ['medium', 'high'] } },
  { id: 'deny-node-actions', name: 'No node-level actions', description: 'Blocks actions that target a node. Turn it off to allow such requests to go to approval.', effect: 'deny', match: { target_kinds: ['node'] } },
] as const;

export async function seedPolicies(tx: TenantTx): Promise<void> {
  for (const p of DEFAULT_POLICIES) {
    await tx.query(`INSERT INTO policies (id, tenant_id, name, description, effect, match, updated_by) VALUES ($1,$2,$3,$4,$5,$6,'system') ON CONFLICT DO NOTHING`, [p.id, tx.tenantId, p.name, p.description, p.effect, JSON.stringify(p.match)]);
  }
}

const matches = (m: PolicyMatch, a: ActionDefinition, kind: EntityKind) =>
  (!m.risk || m.risk.includes(a.risk)) && (!m.action_ids || m.action_ids.includes(a.id)) && (!m.target_kinds || m.target_kinds.includes(kind));

/** Pure decision. Deny wins, and medium or high risk needs approval even if every policy is off. */
export function decide(action: ActionDefinition, kind: EntityKind, policies: PolicyRow[]): PolicyDecision {
  if (!action.allowed_target_kinds.includes(kind)) return { outcome: 'deny', reasons: [`${action.title} cannot target a ${kind.replace(/_/g, ' ')}`], required_role: null, matched_policy_ids: [] };
  const hit = policies.filter((p) => p.enabled && matches(p.match, action, kind));
  const denied = hit.filter((p) => p.effect === 'deny');
  if (denied.length) return { outcome: 'deny', reasons: denied.map((p) => `Blocked by policy "${p.name}"`), required_role: null, matched_policy_ids: denied.map((p) => p.id) };
  const approve = hit.filter((p) => p.effect === 'require_approval');
  if (approve.length || action.risk !== 'low') {
    return { outcome: 'require_approval', required_role: action.required_role, matched_policy_ids: approve.map((p) => p.id), reasons: approve.length ? approve.map((p) => `Policy "${p.name}"`) : [`${action.risk} risk always needs approval`] };
  }
  return { outcome: 'allow', reasons: ['Low risk and no policy applies'], required_role: null, matched_policy_ids: [] };
}

export const listPolicies = async (tx: TenantTx) => (await tx.query<PolicyRow>('SELECT id, name, description, enabled, effect, match, updated_at, updated_by FROM policies WHERE tenant_id = $1 ORDER BY name', [tx.tenantId])).map((p) => ({ ...p, updated_at: iso(p.updated_at) }));

export async function setPolicyEnabled(tx: TenantTx, access: Access, id: string, enabled: boolean): Promise<void> {
  const rows = await tx.query('UPDATE policies SET enabled = $3, updated_at = now(), updated_by = $4 WHERE tenant_id = $1 AND id = $2 RETURNING id', [tx.tenantId, id, enabled, access.principal.name]);
  if (!rows.length) throw notFound('Policy');
  await audit(tx, { actor: access.principal.subject, action: enabled ? 'policy.enable' : 'policy.disable', target: id, outcome: 'success' });
}

export async function setReadOnly(tx: TenantTx, access: Access, on: boolean): Promise<void> {
  await tx.query('UPDATE tenants SET read_only_mode = $2 WHERE id = $1', [tx.tenantId, on]);
  await audit(tx, { actor: access.principal.subject, action: on ? 'read_only.enable' : 'read_only.disable', target: tx.tenantId, outcome: 'success' });
}

const toRequest = (r: Row, now: Date) => ({
  id: r.id as string, action_id: r.action_id as string, action_version: r.action_version as string, action_title: findAction(r.action_id)?.title ?? r.action_id, risk: r.risk as RiskLevel,
  target: { id: r.target_entity_id as string, name: r.target_name as string, kind: r.target_kind as EntityKind }, incident_id: r.incident_id as string | null, params: r.params as Record<string, unknown>,
  state: (r.state === 'pending' && r.expires_at < now ? 'expired' : r.state) as string, policy: r.policy as PolicyDecision, required_role: r.required_role as string | null,
  requested_by: r.requested_by as string, requested_at: iso(r.requested_at), expires_at: iso(r.expires_at), decided_by: r.decided_by as string | null, decided_at: isoOrNull(r.decided_at), decision_note: r.decision_note as string | null,
  // There is no executor in this release. The field is explicit so no client infers otherwise from "approved".
  execution: 'not_available' as const,
});
const REQUEST_SELECT = `SELECT a.*, e.name AS target_name, e.kind AS target_kind, e.project_id AS target_project FROM action_requests a JOIN entities e ON e.id = a.target_entity_id WHERE a.tenant_id = $1 AND ($2::text[] IS NULL OR e.project_id IS NULL OR e.project_id = ANY($2))`;

export const listActionRequests = async (tx: TenantTx, access: Access, now = new Date()) =>
  (await tx.query(`${REQUEST_SELECT} ORDER BY (a.state = 'pending' AND a.expires_at > $3) DESC, a.requested_at DESC LIMIT 100`, [tx.tenantId, access.projects('policies:read'), iso(now)])).map((r) => toRequest(r, now));

export interface ActionInput { action_id: string; target_entity_id: string; params: Record<string, unknown>; idempotency_key: string; incident_id?: string | null }

export async function requestAction(tx: TenantTx, access: Access, input: ActionInput, now = new Date()) {
  const action = findAction(input.action_id);
  if (!action) throw badRequest(`Unknown action. Choose one of: ${ACTION_CATALOG.map((a) => a.id).join(', ')}`);
  const errors = inputErrors(action, input.params);
  if (errors.length) throw badRequest(`Invalid parameters: ${errors.join('; ')}`);
  const [same] = await tx.query(`${REQUEST_SELECT} AND a.idempotency_key = $3`, [tx.tenantId, null, input.idempotency_key]);
  if (same) {
    if (same.action_id !== action.id || same.target_entity_id !== input.target_entity_id || same.requested_by !== access.principal.subject) throw new AppError(409, 'idempotency_conflict', 'This idempotency key was already used for a different request');
    return toRequest(same, now);
  }
  const target = await getEntity(tx, input.target_entity_id, access.projects('actions:request'));
  // Shared infrastructure has no project, so acting on it needs a tenant-wide grant.
  access.require('actions:request', (target.attributes.project_id as string | undefined) ?? null);
  if (input.incident_id) await getIncident(tx, input.incident_id, access.projects('incidents:read'));
  const policy = decide(action, target.kind, (await listPolicies(tx)) as unknown as PolicyRow[]);
  const state = policy.outcome === 'deny' ? 'denied_by_policy' : policy.outcome === 'allow' ? 'approved' : 'pending';
  const id = newId('act');
  await tx.query(
    `INSERT INTO action_requests (id, tenant_id, action_id, action_version, target_entity_id, incident_id, params, risk, idempotency_key, state, policy, required_role, requested_by, requested_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [id, tx.tenantId, action.id, action.version, target.id, input.incident_id ?? null, JSON.stringify(input.params), action.risk, input.idempotency_key, state, JSON.stringify(policy), policy.required_role, access.principal.subject, iso(now), iso(+now + 3_600_000)]);
  await audit(tx, { actor: access.principal.subject, action: 'action.request', target: id, outcome: state === 'denied_by_policy' ? 'denied' : 'success', detail: { action_id: action.id, target: target.id, risk: action.risk, policy: policy.outcome, params: input.params }, at: now });
  if (input.incident_id) await addIncidentEvent(tx, input.incident_id, now, 'action', `${action.title} on ${target.name}: ${state === 'pending' ? 'waiting for approval' : state.replace(/_/g, ' ')}`, access.principal.name, '/policies');
  const [row] = await tx.query(`${REQUEST_SELECT} AND a.id = $3`, [tx.tenantId, null, id]);
  return toRequest(row!, now);
}

export async function decideAction(tx: TenantTx, access: Access, id: string, decision: 'approve' | 'reject', note: string | null, now = new Date()) {
  const [r] = await tx.query(`${REQUEST_SELECT} AND a.id = $3 FOR UPDATE OF a`, [tx.tenantId, access.projects('actions:decide'), id]);
  if (!r) throw notFound('Approval');
  access.require('actions:decide', r.target_project);
  if (r.state !== 'pending') throw new AppError(409, 'already_decided', `This request is already ${String(r.state).replace(/_/g, ' ')}`);
  if (r.expires_at < now) throw new AppError(409, 'expired', 'This request expired. Ask for a new one.');
  if (r.requested_by === access.principal.subject) throw new AppError(403, 'self_approval', 'You cannot decide on your own request');
  const state = decision === 'approve' ? 'approved' : 'rejected';
  await tx.query('UPDATE action_requests SET state = $3, decided_by = $4, decided_at = $5, decision_note = $6 WHERE tenant_id = $1 AND id = $2', [tx.tenantId, id, state, access.principal.subject, iso(now), note]);
  await audit(tx, { actor: access.principal.subject, action: `action.${decision}`, target: id, outcome: 'success', detail: { action_id: r.action_id, target: r.target_entity_id, note, executed: false }, at: now });
  if (r.incident_id) await addIncidentEvent(tx, r.incident_id, now, 'action', `${findAction(r.action_id)?.title} on ${r.target_name} was ${state}. Nothing was executed.`, access.principal.name, '/policies');
  const [row] = await tx.query(`${REQUEST_SELECT} AND a.id = $3`, [tx.tenantId, null, id]);
  return toRequest(row!, now);
}
