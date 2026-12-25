import { randomBytes } from 'node:crypto';

export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
  publicUrl: string;
  authMode: 'dev' | 'oidc';
  oidc: { issuer: string; clientId: string; clientSecret: string | null; audience: string; scopes: string } | null;
  sessionSecret: Uint8Array;
  configFile: string | undefined;
  embeddedWorker: boolean;
  metricsPort: number | null;
  webDir: string | null;
}

/** Fails at start-up rather than running with a weaker setting than the operator meant. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const need = (k: string) => { const v = env[k]; if (!v) throw new Error(`${k} is required`); return v; };
  const authMode = env.AION_AUTH_MODE ?? 'oidc';
  if (authMode !== 'dev' && authMode !== 'oidc') throw new Error('AION_AUTH_MODE must be "oidc" or "dev"');
  if (authMode === 'dev' && env.NODE_ENV === 'production') throw new Error('AION_AUTH_MODE=dev signs anyone in without a password and is refused when NODE_ENV=production');
  const secret = env.AION_SESSION_SECRET;
  if (authMode === 'oidc' && (!secret || secret.length < 32)) throw new Error('AION_SESSION_SECRET must be at least 32 characters');
  const port = Number(env.PORT ?? 8080);
  return {
    databaseUrl: need('AION_DATABASE_URL'), host: env.HOST ?? (authMode === 'dev' ? '127.0.0.1' : '0.0.0.0'), port, publicUrl: (env.AION_PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, ''), authMode,
    oidc: authMode === 'oidc' ? { issuer: need('AION_OIDC_ISSUER').replace(/\/$/, ''), clientId: need('AION_OIDC_CLIENT_ID'), clientSecret: env.AION_OIDC_CLIENT_SECRET ?? null, audience: env.AION_OIDC_AUDIENCE ?? need('AION_OIDC_CLIENT_ID'), scopes: env.AION_OIDC_SCOPES ?? 'openid profile email' } : null,
    sessionSecret: secret ? new TextEncoder().encode(secret) : randomBytes(32), configFile: env.AION_CONFIG_FILE, embeddedWorker: env.AION_EMBEDDED_WORKER === 'true',
    metricsPort: env.AION_METRICS_PORT ? Number(env.AION_METRICS_PORT) : null, webDir: env.AION_WEB_DIR ?? null,
  };
}
