import { parseArgs } from 'node:util';
import { ROLES, type Role } from '@toagis/contracts';
import { randomBytes } from 'node:crypto';
import { addMember, connect, issueToken, setPassword, setupTenant } from '@toagis/core';

const USAGE = `Usage: npm run admin -- <command>

  create-tenant --tenant ID --name NAME --project ID --environment ID
  add-member    --tenant ID --subject SUBJECT --name NAME --role ${ROLES.join('|')} [--project ID]
  reset-password --subject SUBJECT    prints a new password and signs the account out everywhere
  create-token  --tenant ID --project ID --environment ID --name NAME

SUBJECT is "local|<email>" for password accounts and "<issuer>|<sub>" for OIDC users.`;

const { positionals: [command], values: v } = parseArgs({ allowPositionals: true, options: { tenant: { type: 'string' }, name: { type: 'string' }, project: { type: 'string' }, environment: { type: 'string' }, subject: { type: 'string' }, role: { type: 'string' } } });
const need = (k: keyof typeof v) => { const x = v[k]; if (!x) { console.error(`--${k} is required\n\n${USAGE}`); process.exit(2); } return x; };
if (!command || !['create-tenant', 'add-member', 'create-token', 'reset-password'].includes(command)) { console.error(USAGE); process.exit(2); }
if (!process.env.TOAGIS_DATABASE_URL) throw new Error('TOAGIS_DATABASE_URL is required');

const db = await connect(process.env.TOAGIS_DATABASE_URL);
if (command === 'create-tenant') {
  await setupTenant(db, { id: need('tenant'), name: need('name'), projects: [{ id: need('project'), name: need('project'), environments: [{ id: need('environment'), name: need('environment') }] }] });
  console.log(`Organization ${v.tenant} is ready.`);
} else if (command === 'add-member') {
  const role = need('role');
  if (!ROLES.includes(role as Role)) { console.error(`Unknown role ${role}`); process.exit(2); }
  await addMember(db, need('tenant'), { subject: need('subject'), name: v.name ?? need('subject') }, role as Role, v.project ?? null);
  console.log('Member added.');
} else if (command === 'reset-password') {
  const [u] = await db.system((tx) => tx.query('SELECT id FROM users WHERE subject = $1 AND password_hash IS NOT NULL', [need('subject')]));
  if (!u) { console.error('No password account with this subject'); process.exit(1); }
  const password = randomBytes(15).toString('base64url');
  await setPassword(db, u.id, password);
  console.log(password);
} else {
  console.log(await issueToken(db, { tenantId: need('tenant'), projectId: need('project'), environmentId: need('environment') }, need('name')));
  console.error('Store this token now. It is not shown again.');
}
await db.close();
