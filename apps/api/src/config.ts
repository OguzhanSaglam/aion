import { randomBytes } from 'node:crypto';

export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
  publicUrl: string;
  /** local: accounts with passwords. oidc: your identity provider. dev: tests only, no passwords. */
  authMode: 'local' | 'oidc' | 'dev';
  oidc: { issuer: string; clientId: string; clientSecret: string | null; audience: string; scopes: string } | null;
  secretKey: string;
  setupToken: string | undefined;
  configFile: string | undefined;
  embeddedWorker: boolean;
  migrateOnStart: boolean;
  metricsPort: number | null;
  /** Addresses or CIDR ranges of reverse proxies whose X-Forwarded-For is believed. */
  trustProxy: string | undefined;
  webDir: string | null;
}

/** Fails at start-up rather than running with a weaker setting than the operator meant. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const need = (k: string) => { const v = env[k]; if (!v) throw new Error(`${k} is required`); return v; };
  const authMode = env.TOAGIS_AUTH_MODE ?? 'local';
  if (authMode !== 'dev' && authMode !== 'oidc' && authMode !== 'local') throw new Error('TOAGIS_AUTH_MODE must be "local" or "oidc"');
  if (authMode === 'dev' && env.NODE_ENV === 'production') throw new Error('TOAGIS_AUTH_MODE=dev signs anyone in without a password and is refused when NODE_ENV=production');
  const secretKey = env.TOAGIS_SECRET_KEY ?? (authMode === 'dev' ? randomBytes(32).toString('hex') : need('TOAGIS_SECRET_KEY'));
  if (secretKey.length < 32) throw new Error('TOAGIS_SECRET_KEY must be at least 32 characters. Create one with: openssl rand -hex 32');
  const port = Number(env.PORT ?? 8080);
  const publicUrl = (env.TOAGIS_PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, '');
  const url = new URL(publicUrl);
  if (env.NODE_ENV === 'production' && url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname) && env.TOAGIS_ALLOW_HTTP !== 'true') {
    throw new Error('TOAGIS_PUBLIC_URL must be https in production, or passwords and sessions would travel in clear text. Set TOAGIS_ALLOW_HTTP=true only on a trusted private network.');
  }
  return {
    databaseUrl: need('TOAGIS_DATABASE_URL'), host: env.HOST ?? (authMode === 'dev' ? '127.0.0.1' : '0.0.0.0'), port, publicUrl, authMode, secretKey, setupToken: env.TOAGIS_SETUP_TOKEN || undefined,
    oidc: authMode === 'oidc' ? { issuer: need('TOAGIS_OIDC_ISSUER').replace(/\/$/, ''), clientId: need('TOAGIS_OIDC_CLIENT_ID'), clientSecret: env.TOAGIS_OIDC_CLIENT_SECRET ?? null, audience: env.TOAGIS_OIDC_AUDIENCE ?? need('TOAGIS_OIDC_CLIENT_ID'), scopes: env.TOAGIS_OIDC_SCOPES ?? 'openid profile email' } : null,
    configFile: env.TOAGIS_CONFIG_FILE || undefined, embeddedWorker: env.TOAGIS_EMBEDDED_WORKER === 'true', migrateOnStart: env.TOAGIS_MIGRATE_ON_START === 'true',
    metricsPort: env.TOAGIS_METRICS_PORT ? Number(env.TOAGIS_METRICS_PORT) : null, trustProxy: env.TOAGIS_TRUST_PROXY || undefined, webDir: env.TOAGIS_WEB_DIR ?? null,
  };
}
