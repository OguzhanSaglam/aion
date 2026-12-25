import type { Role } from '@toagis/contracts';
import type { Db } from '../db.ts';
import { audit } from './audit.ts';
import { seedRules } from './alerting.ts';
import { createIngestToken, findOrCreateUser } from './identity.ts';
import { seedPolicies } from './policy.ts';
import type { Pricing } from './runs.ts';

export interface TenantSetup { id: string; name: string; projects: { id: string; name: string; environments: { id: string; name: string }[] }[]; pricing?: Pricing }

/** Creates an organization with its projects, default rules and policies. Safe to run again. */
export async function setupTenant(db: Db, t: TenantSetup): Promise<void> {
  await db.system(async (tx) => {
    await tx.query('INSERT INTO tenants (id, name, pricing) VALUES ($1,$2,$3) ON CONFLICT (id) DO UPDATE SET name = excluded.name', [t.id, t.name, JSON.stringify(t.pricing ?? {})]);
    for (const p of t.projects) {
      await tx.query('INSERT INTO projects (id, tenant_id, name) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [p.id, t.id, p.name]);
      for (const e of p.environments) await tx.query('INSERT INTO environments (id, tenant_id, project_id, name) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [e.id, t.id, p.id, e.name]);
    }
  });
  await db.tenant(t.id, async (tx) => { await seedRules(tx); await seedPolicies(tx); });
}

export async function addMember(db: Db, tenantId: string, user: { subject: string; name: string; email?: string }, role: Role, projectId: string | null = null): Promise<string> {
  const id = await db.system(async (tx) => {
    const u = await findOrCreateUser(tx, user.subject, user.name, user.email ?? null);
    await tx.query('INSERT INTO memberships (tenant_id, user_id, role, project_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [tenantId, u.userId, role, projectId]);
    return u.userId;
  });
  await db.tenant(tenantId, (tx) => audit(tx, { actor: 'system', action: 'member.add', target: user.subject, outcome: 'success', detail: { role, project: projectId } }));
  return id;
}

export async function issueToken(db: Db, scope: { tenantId: string; projectId: string; environmentId: string }, name: string, actor = 'system'): Promise<string> {
  const { id, token } = await db.system((tx) => createIngestToken(tx, scope, name));
  await db.tenant(scope.tenantId, (tx) => audit(tx, { actor, action: 'ingest_token.create', target: id, outcome: 'success', detail: { name, project: scope.projectId } }));
  return token;
}
