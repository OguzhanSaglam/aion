/** Packs both SDKs next to the console, so a server hands out the SDK version that matches it. */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const out = join(root, 'apps/web/dist/sdk');
mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'toagis-sdk-'));
const tar = (name, folder) => execFileSync('tar', ['-czf', join(out, name), '-C', tmp, '--sort=name', '--owner=0', '--group=0', '--mtime=2026-01-01', folder]);

const ts = join(root, 'packages/sdk-typescript');
execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(ts, 'tsconfig.build.json')], { stdio: 'inherit' });
cpSync(join(ts, 'dist'), join(tmp, 'package/dist'), { recursive: true });
cpSync(join(root, 'LICENSE'), join(tmp, 'package/LICENSE'));
writeFileSync(join(tmp, 'package/package.json'), JSON.stringify({ name: '@toagis/sdk', version: '0.1.0', license: 'Apache-2.0', type: 'module', exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } }, peerDependencies: { '@opentelemetry/api': '^1.9.0' } }, null, 2));
tar('toagis-sdk.tgz', 'package');

const py = 'toagis_agent_sdk-0.1.0';
for (const f of ['src', 'pyproject.toml', 'README.md']) cpSync(join(root, 'packages/sdk-python', f), join(tmp, py, f), { recursive: true, filter: (p) => !p.includes('__pycache__') });
tar(`${py}.tar.gz`, py);
rmSync(tmp, { recursive: true });
rmSync(join(ts, 'dist'), { recursive: true });
console.log('SDK packages written to apps/web/dist/sdk');
