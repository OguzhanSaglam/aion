import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Row = Record<string, any>;
export interface Tx {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}
/** A connection already bound to one tenant. Repository functions accept only this type. */
export interface TenantTx extends Tx {
  readonly tenantId: string;
}
export interface Db {
  /** Runs without tenant isolation. For login, token lookup, migrations and the worker's tenant list only. */
  system<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Runs in a transaction under the toagis_app role with row-level security bound to the tenant. */
  tenant<T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  readonly kind: 'postgres' | 'pglite';
}

const bind = async <T>(tx: Tx, tenantId: string, fn: (tx: TenantTx) => Promise<T>) => {
  if (!tenantId) throw new Error('tenantId is required');
  await tx.query("SELECT set_config('toagis.tenant_id', $1, true)", [tenantId]);
  await tx.query('SET LOCAL ROLE toagis_app');
  return fn({ tenantId, query: (sql, params) => tx.query(sql, params) });
};

export async function connect(url: string): Promise<Db> {
  if (url.startsWith('pglite:')) return connectPglite(url.slice('pglite:'.length));
  const { default: pg } = await import('pg');
  pg.types.setTypeParser(20, Number); // bigint counters here stay far below 2^53
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.TOAGIS_DB_POOL ?? 10), statement_timeout: 15_000 });
  const inTx = async <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn({ query: async (sql, params) => (await client.query(sql, params as unknown[])).rows });
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  };
  return { kind: 'postgres', system: inTx, tenant: (id, fn) => inTx((tx) => bind(tx, id, fn)), close: () => pool.end() };
}

/** In-process PostgreSQL for the demo and unit tests. Same SQL, roles and policies as the server. */
async function connectPglite(dir: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dir) mkdirSync(dir, { recursive: true });
  const db = new PGlite(dir || undefined, { parsers: { 20: Number } });
  const inTx = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    db.transaction((t) => fn({
      query: async <R extends Row>(sql: string, params?: unknown[]) => {
        if (!params?.length && /;\s*\S/.test(sql)) { await t.exec(sql); return [] as R[]; }
        return (await t.query<R>(sql, params as unknown[])).rows;
      },
    }));
  return { kind: 'pglite', system: inTx, tenant: (id, fn) => inTx((tx) => bind(tx, id, fn)), close: () => db.close() };
}

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

export async function migrate(db: Db): Promise<string[]> {
  return db.system(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(727001)');
    await tx.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await tx.query<{ name: string }>('SELECT name FROM schema_migrations')).map((r) => r.name));
    const applied: string[] = [];
    for (const name of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      await tx.query(readFileSync(join(migrationsDir, name), 'utf8'));
      await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
      applied.push(name);
    }
    return applied;
  });
}
