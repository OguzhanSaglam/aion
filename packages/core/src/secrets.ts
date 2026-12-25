import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { AppError } from './util.ts';

/** Encrypts connection credentials at rest. The context ties a value to its row, so it cannot be moved to another. */
export class SecretBox {
  readonly #key: Buffer;
  readonly #master: string;
  constructor(master: string) {
    if (master.length < 32) throw new Error('TOAGIS_SECRET_KEY must be at least 32 characters');
    this.#master = master;
    this.#key = this.derive('toagis/secrets/v1');
  }
  derive(purpose: string): Buffer { return Buffer.from(hkdfSync('sha256', this.#master, 'toagis', purpose, 32)); }
  seal(plain: string, context: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.#key, iv);
    c.setAAD(Buffer.from(context));
    const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return `v1.${Buffer.concat([iv, c.getAuthTag(), data]).toString('base64url')}`;
  }
  open(sealed: string, context: string): string {
    const raw = Buffer.from(sealed.replace(/^v1\./, ''), 'base64url');
    const d = createDecipheriv('aes-256-gcm', this.#key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(context));
    d.setAuthTag(raw.subarray(12, 28));
    try { return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'); }
    catch { throw new Error('A stored credential could not be decrypted. Was TOAGIS_SECRET_KEY changed?'); }
  }
}

// scrypt with 64 MiB per hash, an OWASP-recommended setting. Two at a time keeps memory bounded.
const COST = { N: 2 ** 16, r: 8, p: 2, maxmem: 160 * 1024 * 1024 };
let active = 0;
const waiting: (() => void)[] = [];
async function derive(password: string, salt: Buffer): Promise<Buffer> {
  if (active >= 2) { if (waiting.length > 50) throw new AppError(503, 'busy', 'Too many sign-in attempts at once. Try again.'); await new Promise<void>((r) => waiting.push(r)); }
  active++;
  try { return await new Promise((ok, no) => scrypt(password.normalize('NFKC'), salt, 32, COST, (e, k) => (e ? no(e) : ok(k)))); }
  finally { active--; waiting.shift()?.(); }
}
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${COST.N}$${COST.r}$${COST.p}$${salt.toString('base64url')}$${(await derive(password, salt)).toString('base64url')}`;
}
const DUMMY = `scrypt$${COST.N}$${COST.r}$${COST.p}$${Buffer.alloc(16).toString('base64url')}$${Buffer.alloc(32).toString('base64url')}`;
/** Does the same work when there is no such account, so response time does not reveal which emails exist. */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const [, , , , salt, hash] = (stored ?? DUMMY).split('$') as string[];
  const ok = timingSafeEqual(await derive(password, Buffer.from(salt!, 'base64url')), Buffer.from(hash!, 'base64url'));
  return ok && stored !== null;
}
