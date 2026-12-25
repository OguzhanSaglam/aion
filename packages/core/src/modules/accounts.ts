import { randomBytes } from 'node:crypto';
import { ROLES, type Role } from '@toagis/contracts';
import type { Db, TenantTx, Tx } from '../db.ts';
import { hashPassword, verifyPassword } from '../secrets.ts';
import { AppError, badRequest, iso, isoOrNull, newId, newSecret, notFound, sha256 } from '../util.ts';
import { setupTenant } from './admin.ts';
import { audit } from './audit.ts';
import type { Access, Principal } from './identity.ts';

const SESSION_MS = 12 * 3_600_000;
const INVITE_MS = 7 * 86_400_000;
const RESET_MS = 24 * 3_600_000;
const EMAIL = /^[^\s@|]{1,64}@[^\s@|]{1,190}$/;

const cleanEmail = (v: string) => { const e = v.trim().toLowerCase(); if (!EMAIL.test(e)) throw badRequest('Enter a valid email address'); return e; };
const cleanName = (v: string) => { const n = v.trim(); if (!n || n.length > 100) throw badRequest('Enter a name of up to 100 characters'); return n; };
export function checkPassword(password: string, email = ''): void {
  if (password.length < 12) throw badRequest('Use a password of at least 12 characters');
  if (password.length > 200) throw badRequest('Use a password of at most 200 characters');
  if (new Set(password).size < 5 || (email && password.toLowerCase().includes(email.split('@')[0]!) && email.split('@')[0]!.length >= 5)) throw badRequest('This password is too easy to guess');
}

// Sessions live in the database, so signing out or losing access takes effect at once.
export async function createSession(db: Db, userId: string): Promise<{ token: string; maxAgeSeconds: number }> {
  const token = randomBytes(32).toString('base64url');
  await db.system(async (tx) => {
    await tx.query('DELETE FROM sessions WHERE expires_at < now()');
    await tx.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)', [sha256(token), userId, iso(Date.now() + SESSION_MS)]);
    await tx.query('UPDATE users SET last_login_at = now() WHERE id = $1', [userId]);
  });
  return { token, maxAgeSeconds: SESSION_MS / 1000 };
}
export async function sessionPrincipal(db: Db, token: string): Promise<Principal | null> {
  if (!/^[\w-]{43}$/.test(token)) return null;
  const [u] = await db.system((tx) => tx.query('SELECT u.id, u.subject, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()', [sha256(token)]));
  return u ? { userId: u.id, subject: u.subject, name: u.name } : null;
}
export const endSession = (db: Db, token: string) => db.system((tx) => tx.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]));

/** Signs the account out everywhere except here. */
export async function endOtherSessions(db: Db, userId: string, keepToken: string): Promise<number> {
  return (await db.system((tx) => tx.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2 RETURNING token_hash', [userId, sha256(keepToken)]))).length;
}

export async function passwordLogin(db: Db, email: string, password: string): Promise<string> {
  const refused = new AppError(401, 'invalid_login', 'Email or password is not correct');
  const [u] = await db.system((tx) => tx.query('SELECT id, password_hash, locked_until FROM users WHERE subject = $1', [`local|${email.trim().toLowerCase()}`]));
  if (u?.locked_until && u.locked_until > new Date()) throw new AppError(429, 'locked', 'Too many failed attempts. Try again in a few minutes.');
  const ok = await verifyPassword(password.slice(0, 200), u?.password_hash ?? null);
  if (!u) throw refused;
  if (!ok) {
    await db.system((tx) => tx.query(`UPDATE users SET failed_logins = failed_logins + 1, locked_until = CASE WHEN failed_logins + 1 >= 8 THEN now() + interval '5 minutes' END WHERE id = $1`, [u.id]));
    throw refused;
  }
  await db.system((tx) => tx.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [u.id]));
  return u.id;
}

async function insertLocalUser(tx: Tx, email: string, name: string, hash: string): Promise<Principal> {
  const subject = `local|${email}`;
  const [u] = await tx.query('INSERT INTO users (subject, name, email, password_hash) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id', [subject, name, email, hash]);
  if (!u) throw new AppError(409, 'exists', 'An account with this email already exists. Sign in, then open the invitation link again.');
  return { userId: u.id, subject, name };
}

export async function changePassword(db: Db, p: Principal, current: string, next: string, keepToken: string): Promise<void> {
  const [u] = await db.system((tx) => tx.query('SELECT email, password_hash FROM users WHERE id = $1', [p.userId]));
  if (!u?.password_hash) throw badRequest('This account signs in through your identity provider');
  if (!(await verifyPassword(current.slice(0, 200), u.password_hash))) throw new AppError(403, 'invalid_password', 'The current password is not correct');
  checkPassword(next, u.email ?? '');
  await setPassword(db, p.userId, next, keepToken);
}
/** Also ends every other session of the account. */
export async function setPassword(db: Db, userId: string, password: string, keepToken = ''): Promise<void> {
  const hash = await hashPassword(password);
  await db.system(async (tx) => {
    await tx.query('UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1', [userId, hash]);
    await tx.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [userId, sha256(keepToken)]);
  });
}

// First run. Whoever reaches a fresh server first must not become its owner, so this needs a token from its log or environment.
export const needsSetup = async (db: Db) => (await db.system((tx) => tx.query('SELECT 1 FROM tenants LIMIT 1'))).length === 0;
/** Returns the token to print, or null when there is nothing to set up. */
export async function prepareSetup(db: Db, fixed: string | undefined): Promise<string | null> {
  if (!(await needsSetup(db))) return null;
  if (fixed && fixed.length < 16) throw new Error('TOAGIS_SETUP_TOKEN must be at least 16 characters');
  const token = fixed ?? newSecret('toagis_setup');
  await db.system((tx) => tx.query('INSERT INTO setup_state (id, token_hash) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET token_hash = excluded.token_hash, created_at = now()', [sha256(token)]));
  return token;
}
export interface SetupInput { setup_token: string; organization: string; project: string; environment: string; name?: string; email?: string; password?: string }
export async function completeSetup(db: Db, input: SetupInput, signedIn: Principal | null): Promise<{ userId: string; tenantId: string }> {
  const [state] = await db.system((tx) => tx.query('SELECT token_hash FROM setup_state WHERE id = 1'));
  if (!state || !(await needsSetup(db))) throw new AppError(409, 'already_set_up', 'This server is already set up');
  if (sha256(input.setup_token.trim()) !== state.token_hash) throw new AppError(403, 'invalid_setup_token', 'The setup token is not correct');
  const org = cleanName(input.organization);
  const tenantId = slug(org);
  let owner = signedIn;
  let hash = '';
  let email = '';
  if (!owner) {
    email = cleanEmail(input.email ?? '');
    checkPassword(input.password ?? '', email);
    hash = await hashPassword(input.password!);
  }
  const project = cleanName(input.project);
  const environment = cleanName(input.environment);
  // The state row is the lock: two people submitting at once cannot both win.
  await db.system(async (tx) => {
    const [won] = await tx.query('DELETE FROM setup_state WHERE id = 1 RETURNING id');
    if (!won) throw new AppError(409, 'already_set_up', 'This server is already set up');
    owner ??= await insertLocalUser(tx, email, cleanName(input.name ?? ''), hash);
    await tx.query('INSERT INTO tenants (id, name) VALUES ($1,$2)', [tenantId, org]);
    // The owner gets separate roles rather than one that can do everything; approving one's own request stays impossible.
    for (const role of ['admin', 'approver', 'auditor']) await tx.query('INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1,$2,$3)', [tenantId, owner.userId, role]);
  });
  await setupTenant(db, { id: tenantId, name: org, projects: [{ id: slug(project), name: project, environments: [{ id: `${slug(project)}-${slug(environment)}`, name: environment }] }] });
  await db.tenant(tenantId, (tx) => audit(tx, { actor: owner!.subject, action: 'organization.create', target: tenantId, outcome: 'success' }));
  return { userId: owner!.userId, tenantId };
}

export const slug = (name: string) => {
  const s = name.toLowerCase().replace(/ı/g, 'i').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return s || newId('org').slice(0, 12);
};

export async function createProject(tx: TenantTx, access: Access, name: string, environment: string) {
  const id = slug(cleanName(name));
  const [p] = await tx.query('SELECT 1 FROM projects WHERE tenant_id = $1 AND id = $2', [tx.tenantId, id]);
  if (p) throw new AppError(409, 'exists', 'A project with this name already exists');
  await tx.query('INSERT INTO projects (id, tenant_id, name) VALUES ($1,$2,$3)', [id, tx.tenantId, name.trim()]);
  await createEnvironment(tx, access, id, environment);
  await audit(tx, { actor: access.principal.subject, action: 'project.create', target: id, outcome: 'success' });
  return { id };
}
export async function createEnvironment(tx: TenantTx, access: Access, projectId: string, name: string) {
  const [p] = await tx.query('SELECT 1 FROM projects WHERE tenant_id = $1 AND id = $2', [tx.tenantId, projectId]);
  if (!p) throw notFound('Project');
  const id = `${projectId}-${slug(cleanName(name))}`;
  const [e] = await tx.query('INSERT INTO environments (id, tenant_id, project_id, name) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id', [id, tx.tenantId, projectId, name.trim()]);
  if (!e) throw new AppError(409, 'exists', 'This environment already exists');
  await audit(tx, { actor: access.principal.subject, action: 'environment.create', target: id, outcome: 'success' });
  return { id };
}

// Members and invitations
export async function listMembers(db: Db, tenantId: string) {
  // Users are shared between organizations, so this reads them outside the tenant role, filtered by membership.
  const rows = await db.system((tx) => tx.query(
    `SELECT u.id, u.name, u.email, u.last_login_at, jsonb_agg(jsonb_build_object('role', m.role, 'project_id', m.project_id) ORDER BY m.role) AS grants FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 GROUP BY u.id ORDER BY u.name`, [tenantId]));
  const invites = await db.tenant(tenantId, (tx) => tx.query('SELECT id, email, role, project_id, created_by, created_at, expires_at FROM invites WHERE tenant_id = $1 AND accepted_at IS NULL AND expires_at > now() ORDER BY created_at DESC', [tenantId]));
  return { members: rows.map((r) => ({ ...r, last_login_at: isoOrNull(r.last_login_at) })), invites };
}
const checkRole = (role: string): Role => { if (!ROLES.includes(role as Role)) throw badRequest('Unknown role'); return role as Role; };

export async function createInvite(tx: TenantTx, access: Access, i: { email: string; role: string; project_id: string | null }): Promise<{ id: string; token: string; expires_at: string }> {
  const email = cleanEmail(i.email);
  const role = checkRole(i.role);
  if (i.project_id && !(await tx.query('SELECT 1 FROM projects WHERE tenant_id = $1 AND id = $2', [tx.tenantId, i.project_id])).length) throw notFound('Project');
  const token = newSecret('toagis_invite');
  const id = newId('invt');
  const expires = iso(Date.now() + INVITE_MS);
  await tx.query('INSERT INTO invites (id, tenant_id, email, role, project_id, token_hash, created_by, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, tx.tenantId, email, role, i.project_id, sha256(token), access.principal.name, expires]);
  await audit(tx, { actor: access.principal.subject, action: 'member.invite', target: email, outcome: 'success', detail: { role, project: i.project_id } });
  return { id, token, expires_at: expires };
}
export async function revokeInvite(tx: TenantTx, access: Access, id: string): Promise<void> {
  const [r] = await tx.query('DELETE FROM invites WHERE tenant_id = $1 AND id = $2 AND accepted_at IS NULL RETURNING email', [tx.tenantId, id]);
  if (!r) throw notFound('Invitation');
  await audit(tx, { actor: access.principal.subject, action: 'member.invite_revoke', target: r.email, outcome: 'success' });
}
const findInvite = async (db: Db, token: string) => {
  const [i] = await db.system((tx) => tx.query('SELECT i.*, t.name AS tenant_name FROM invites i JOIN tenants t ON t.id = i.tenant_id WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.expires_at > now()', [sha256(token)]));
  if (!i) throw new AppError(404, 'invalid_invite', 'This invitation has expired or was already used');
  return i;
};
export const describeInvite = async (db: Db, token: string) => { const i = await findInvite(db, token); return { organization: i.tenant_name as string, email: i.email as string, role: i.role as string }; };

export async function acceptInvite(db: Db, token: string, signedIn: (Principal & { email?: string | null }) | null, account: { name: string; password: string } | null): Promise<string> {
  const invite = await findInvite(db, token);
  let user: Principal | null = signedIn;
  if (user) {
    const [u] = await db.system((tx) => tx.query('SELECT email FROM users WHERE id = $1', [user!.userId]));
    // A forwarded link must not add whoever happens to be signed in.
    if ((u?.email ?? '').toLowerCase() !== invite.email) throw new AppError(403, 'wrong_account', `This invitation is for ${invite.email}`);
  }
  let hash = '';
  if (!user) {
    if (!account) throw badRequest('Choose a name and password');
    checkPassword(account.password, invite.email);
    hash = await hashPassword(account.password);
  }
  await db.system(async (tx) => {
    const [won] = await tx.query('UPDATE invites SET accepted_at = now() WHERE id = $1 AND accepted_at IS NULL RETURNING id', [invite.id]);
    if (!won) throw new AppError(404, 'invalid_invite', 'This invitation has expired or was already used');
    user ??= await insertLocalUser(tx, invite.email, cleanName(account!.name), hash);
    await tx.query('INSERT INTO memberships (tenant_id, user_id, role, project_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [invite.tenant_id, user.userId, invite.role, invite.project_id]);
  });
  await db.tenant(invite.tenant_id, (tx) => audit(tx, { actor: user!.subject, action: 'member.join', target: invite.email, outcome: 'success', detail: { role: invite.role } }));
  return user!.userId;
}

/**
 * A one-time link with which a member chooses a new password. An account can belong to several organizations,
 * and an admin of one must not gain access to another through it, so those accounts are left to the server's operator.
 */
export async function createPasswordReset(db: Db, access: Access, userId: string): Promise<{ token: string; expires_at: string; email: string }> {
  const token = newSecret('toagis_reset');
  const expires = iso(Date.now() + RESET_MS);
  const email = await db.system(async (tx) => {
    const [u] = await tx.query('SELECT u.email, u.password_hash, (SELECT count(DISTINCT m.tenant_id) FROM memberships m WHERE m.user_id = u.id) AS orgs FROM users u WHERE u.id = $1 AND EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.tenant_id = $2)', [userId, access.tenantId]);
    if (!u) throw notFound('Member');
    if (!u.password_hash) throw badRequest('This account signs in through your identity provider');
    if (Number(u.orgs) > 1) throw new AppError(403, 'shared_account', 'This account also belongs to another organization. The person who runs this server can reset its password.');
    await tx.query('DELETE FROM password_resets WHERE user_id = $1 OR expires_at < now()', [userId]);
    await tx.query('INSERT INTO password_resets (token_hash, user_id, tenant_id, created_by, expires_at) VALUES ($1,$2,$3,$4,$5)', [sha256(token), userId, access.tenantId, access.principal.subject, expires]);
    return u.email as string;
  });
  await db.tenant(access.tenantId, (tx) => audit(tx, { actor: access.principal.subject, action: 'member.password_reset_link', target: email, outcome: 'success' }));
  return { token, expires_at: expires, email };
}
const badReset = () => new AppError(404, 'invalid_reset', 'This link has expired or was already used');
export async function describePasswordReset(db: Db, token: string): Promise<{ email: string }> {
  const [r] = await db.system((tx) => tx.query('SELECT u.email FROM password_resets p JOIN users u ON u.id = p.user_id WHERE p.token_hash = $1 AND p.expires_at > now()', [sha256(token)]));
  if (!r) throw badReset();
  return { email: r.email };
}
/** Uses the link up, sets the password and ends every session of the account. */
export async function redeemPasswordReset(db: Db, token: string, password: string): Promise<string> {
  const { email } = await describePasswordReset(db, token);
  checkPassword(password, email);
  const hash = await hashPassword(password);
  const r = await db.system(async (tx) => {
    // Joining an organization after the link was made also ends it: the check on who may reset the account no longer holds.
    const [used] = await tx.query('DELETE FROM password_resets p WHERE p.token_hash = $1 AND p.expires_at > now() AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = p.user_id AND m.tenant_id <> p.tenant_id) RETURNING p.user_id, p.tenant_id', [sha256(token)]);
    if (!used) throw badReset();
    await tx.query('UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1', [used.user_id, hash]);
    await tx.query('DELETE FROM sessions WHERE user_id = $1', [used.user_id]);
    return used;
  });
  await db.tenant(r.tenant_id, (tx) => audit(tx, { actor: `local|${email}`, action: 'member.password_reset', target: email, outcome: 'success' }));
  return r.user_id;
}

/** Replaces all of a member's grants. An empty list removes them from the organization. */
export async function setMemberGrants(db: Db, access: Access, userId: string, grants: { role: string; project_id: string | null }[]): Promise<void> {
  for (const g of grants) checkRole(g.role);
  await db.system(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`members:${access.tenantId}`]);
    const [member] = await tx.query('SELECT u.subject FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.user_id = $2 LIMIT 1', [access.tenantId, userId]);
    if (!member) throw notFound('Member');
    await tx.query('DELETE FROM memberships WHERE tenant_id = $1 AND user_id = $2', [access.tenantId, userId]);
    for (const g of grants) {
      if (g.project_id && !(await tx.query('SELECT 1 FROM projects WHERE tenant_id = $1 AND id = $2', [access.tenantId, g.project_id])).length) throw notFound('Project');
      await tx.query('INSERT INTO memberships (tenant_id, user_id, role, project_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [access.tenantId, userId, g.role, g.project_id]);
    }
    const [admins] = await tx.query(`SELECT count(*)::int AS n FROM memberships WHERE tenant_id = $1 AND role = 'admin' AND project_id IS NULL`, [access.tenantId]);
    if (!admins!.n) throw new AppError(409, 'last_admin', 'The organization needs at least one admin');
  });
  await db.tenant(access.tenantId, (tx) => audit(tx, { actor: access.principal.subject, action: grants.length ? 'member.update' : 'member.remove', target: userId, outcome: 'success', detail: { grants } }));
}
