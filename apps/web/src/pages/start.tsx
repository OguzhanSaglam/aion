import { useState } from 'react';
import { Link } from 'react-router';
import { CopyButton, PageHead, Secret, Status } from '../components/ui.tsx';
import { useApi, useKeep, useScope, useSend } from '../lib/scope.tsx';
import type { Channel, Connection, IngestToken, RunPage } from '../lib/types.ts';
import { CircleCheck, LoaderCircle } from 'lucide-react';

const python = (url: string, token: string) => `# pip install ${url}/sdk/aion_agent_sdk-0.1.0.tar.gz
import aion

aion.init(endpoint="${url}", token="${token}")

with aion.run(agent="my-agent", version="1.0") as run:
    with run.model_call(provider="openai", model="gpt-4o",
                        endpoint="api.openai.com") as call:
        ...                       # your model request
        call.usage(input_tokens=812, output_tokens=120)
    with run.tool_call("search"):
        ...                       # your tool`;
const otel = (url: string, token: string) => `# Any OpenTelemetry SDK or Collector works. Set these for your agent:
OTEL_EXPORTER_OTLP_ENDPOINT=${url}
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20${token}

# AION reads the OpenTelemetry GenAI conventions:
# invoke_agent, chat and execute_tool spans become runs, model calls and tool calls.`;
const ts = (url: string, token: string) => `// npm install ${url}/sdk/aion-sdk.tgz @opentelemetry/sdk-node @opentelemetry/exporter-trace-otlp-proto
import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { run } from '@aion/sdk';

new NodeSDK({ traceExporter: new OTLPTraceExporter({
  url: '${url}/v1/traces', headers: { Authorization: 'Bearer ${token}' },
}) }).start();

await run({ agent: 'my-agent', version: '1.0' }, async (r) => {
  await r.modelCall({ provider: 'openai', model: 'gpt-4o', endpoint: 'api.openai.com' }, async (call) => {
    // your model request
    call.usage({ inputTokens: 812, outputTokens: 120 });
  });
});`;

/** What a new organization does first, in the order that shows something soonest. */
export function Start() {
  const { ctx, can } = useScope();
  const keep = useKeep();
  const admin = can('integrations:manage');
  const tokens = useApi<IngestToken[]>(admin ? '/ingest-tokens' : null);
  const runs = useApi<RunPage>(`/runs?limit=1&from=${new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 13)}:00:00Z`, { every: 4000 });
  const conns = useApi<{ items: Connection[] }>(admin ? '/connections' : null);
  const channels = useApi<Channel[]>(can('settings:write') ? '/channels' : null);
  const [secret, setSecret] = useState<string | null>(null);
  const [lang, setLang] = useState<'python' | 'typescript' | 'otel'>('python');
  const [env, setEnv] = useState(ctx.environments[0]?.id ?? '');
  const create = useSend<object, { token: string }>('POST', '/ingest-tokens', { onDone: (r) => setSecret(r.token) });
  const hasToken = secret !== null || (tokens.data ?? []).some((t) => !t.revoked_at);
  const first = runs.data?.items[0];
  const code = { python, typescript: ts, otel }[lang](location.origin, secret ?? 'YOUR_TOKEN');
  return (
    <div className="page" style={{ maxWidth: 980 }}><PageHead title={`Set up ${ctx.tenant.name}`}><p>The first two steps show you agent runs. The third adds the machines and metrics underneath them.</p></PageHead>
      <ol className="steps">
        <li className={hasToken ? 'done' : ''}><div className="stack"><h2>Create an ingest token</h2><p className="muted">Your agents use it to send telemetry. It ties what they send to one project and environment.</p>
          {secret ? <><Secret value={secret} /><p className="small muted">Store it now. It is not shown again.</p></> : hasToken ? <p>You have an active token. <Link to={keep('/settings/projects')}>Manage tokens</Link></p> : null}
          {!secret && admin && <div className="row wrap"><select className="select compact" aria-label="Project and environment" value={env} onChange={(e) => setEnv(e.target.value)}>{ctx.environments.map((e) => <option key={e.id} value={e.id}>{ctx.projects.find((p) => p.id === e.project_id)?.name}, {e.name}</option>)}</select><button type="button" className={`btn ${hasToken ? '' : 'primary'}`} disabled={create.isPending || !env} onClick={() => create.mutate({ name: 'First token', environment_id: env, project_id: ctx.environments.find((e) => e.id === env)!.project_id })}>Create token</button></div>}</div></li>
        <li className={first ? 'done' : ''}><div className="stack" style={{ minWidth: 0 }}><h2>Send a first run</h2><p className="muted">Prompts, responses and tool payloads are removed on arrival. Only timing, tokens, names and errors are kept.</p>
          <div className="row between wrap"><div className="seg">{([['python', 'Python'], ['typescript', 'TypeScript'], ['otel', 'OpenTelemetry']] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={lang === k} onClick={() => setLang(k)}>{l}</button>)}</div><CopyButton text={code} label="Copy code" /></div>
          <pre className="code">{code}</pre>
          <div aria-live="polite">{first ? <Status tone="ok" icon={CircleCheck}>Received a run of {first.agent_name}. <Link to={keep(`/runs/${encodeURIComponent(first.run.id)}`)}>Open it</Link></Status> : <Status tone="info" icon={LoaderCircle}>Waiting for the first run</Status>}</div></div></li>
        <li className={conns.data?.items.length ? 'done' : ''}><div className="stack"><h2>Connect your infrastructure</h2><p className="muted">Kubernetes shows which pod and node each run used. Prometheus adds CPU, memory, GPU and model server metrics. AION only reads.</p>{admin && <div><Link className="btn" to={keep('/settings/connections')}>Add a connection</Link></div>}</div></li>
        <li className={channels.data?.length ? 'done' : ''}><div className="stack"><h2>Choose who hears about incidents</h2><p className="muted">Send new incidents to Slack or to your on-call tool, and invite the people who will handle them.</p>{can('settings:write') && <div className="row wrap"><Link className="btn" to={keep('/settings/notifications')}>Add a channel</Link><Link className="btn" to={keep('/settings/members')}>Invite people</Link></div>}</div></li>
      </ol></div>
  );
}
