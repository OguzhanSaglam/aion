import { type Permission, ROLE_PERMISSIONS, type Role } from '@toagis/contracts';
import type { Db, Tx } from '../db.ts';
import { AppError, newSecret, sha256 } from '../util.ts';

export interface Principal { userId: string; subject: string; name: string }
export interface Grant { role: Role; projectId: string | null }

/** What one user may do in one tenant. Built from stored memberships, never from request input. */
export class Access {
  readonly tenantId: string;
  readonly principal: Principal;
  readonly grants: Grant[];
  constructor(tenantId: string, principal: Principal, grants: Grant[]) {
    this.tenantId = tenantId;
    this.principal = principal;
    this.grants = grants;
  }

  /** null: every project in the tenant. Otherwise the only projects the permission covers. */
  projects(permission: Permission): string[] | null {
    const matching = this.grants.filter((g) => ROLE_PERMISSIONS[g.role].includes(permission));
    if (matching.some((g) => g.projectId === null)) return null;
    return [...new Set(matching.map((g) => g.projectId!))];
  }

  can(permission: Permission, projectId?: string | null): boolean {
    const scope = this.projects(permission);
    if (scope === null) return true;
    if (projectId === undefined) return scope.length > 0;
    // Tenant-wide objects (projectId null) need a tenant-wide grant to be changed.
    return projectId !== null && scope.includes(projectId);
  }

  require(permission: Permission, projectId?: string | null): void {
    if (!this.can(permission, projectId)) throw new AppError(403, 'forbidden', `This needs the ${permission} permission`);
  }

  hasRole(role: Role): boolean {
    return this.grants.some((g) => g.role === role && g.projectId === null);
  }
  get permissions(): Permission[] {
    return [...new Set(this.grants.flatMap((g) => ROLE_PERMISSIONS[g.role]))];
  }
}

export async function findOrCreateUser(tx: Tx, subject: string, name: string, email: string | null): Promise<Principal> {
  const [u] = await tx.query(
    `INSERT INTO users (subject, name, email) VALUES ($1, $2, $3)
     ON CONFLICT (subject) DO UPDATE SET name = excluded.name, email = excluded.email RETURNING id`, [subject, name, email]);
  return { userId: u!.id, subject, name };
}

export async function loadPrincipal(db: Db, userId: string): Promise<Principal | null> {
  const [u] = await db.system((tx) => tx.query('SELECT id, subject, name FROM users WHERE id = $1', [userId]));
  return u ? { userId: u.id, subject: u.subject, name: u.name } : null;
}

export async function loadAccess(db: Db, principal: Principal, tenantId: string): Promise<Access> {
  const rows = await db.system((tx) =>
    tx.query('SELECT role, project_id FROM memberships WHERE user_id = $1 AND tenant_id = $2', [principal.userId, tenantId]));
  // Same answer for "no such tenant" and "not a member", so tenant ids cannot be probed.
  if (!rows.length) throw new AppError(403, 'forbidden', 'You are not a member of this organization');
  return new Access(tenantId, principal, rows.map((r) => ({ role: r.role, projectId: r.project_id })));
}

export const listTenants = (db: Db, principal: Principal) =>
  db.system((tx) => tx.query<{ id: string; name: string }>(
    `SELECT DISTINCT t.id, t.name FROM tenants t JOIN memberships m ON m.tenant_id = t.id WHERE m.user_id = $1 ORDER BY t.name`, [principal.userId]));

export interface IngestScope { tenantId: string; projectId: string; environmentId: string; tokenId: string }

export async function resolveIngestToken(db: Db, token: string): Promise<IngestScope | null> {
  if (!token.startsWith('toagis_ingest_') || token.length > 200) return null;
  const [t] = await db.system((tx) => tx.query(
    'SELECT id, tenant_id, project_id, environment_id FROM ingest_tokens WHERE token_hash = $1 AND revoked_at IS NULL', [sha256(token)]));
  return t ? { tenantId: t.tenant_id, projectId: t.project_id, environmentId: t.environment_id, tokenId: t.id } : null;
}

/** The token is returned once; only its hash is stored. */
export async function createIngestToken(tx: Tx, scope: Omit<IngestScope, 'tokenId'>, name: string): Promise<{ id: string; token: string }> {
  const token = newSecret('toagis_ingest');
  const [r] = await tx.query(
    'INSERT INTO ingest_tokens (tenant_id, project_id, environment_id, name, token_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [scope.tenantId, scope.projectId, scope.environmentId, name, sha256(token)]);
  return { id: r!.id, token };
}
