import type { AdapterManifest } from '@toagis/contracts';
import { SEMCONV_BASELINE } from './normalize.ts';

export const manifest: AdapterManifest = {
  type: 'opentelemetry',
  title: 'OpenTelemetry (OTLP/HTTP)',
  version: '0.1.0',
  mode: 'push',
  read_only: true,
  supported: `OTLP/HTTP v1 traces and logs, protobuf and JSON encodings, gzip. GenAI conventions: ${SEMCONV_BASELINE}.`,
  required_permissions: ['A Toagis XV ingest token bound to one project and environment'],
  data_collected: ['Agent run, model, tool, MCP and handoff spans (metadata only)', 'Trace-correlated log records', 'Workload identity from resource attributes'],
  default_interval_seconds: null,
  retry: 'The sender retries on 429 and 503 and honours Retry-After. Resending a batch is safe: spans are keyed by trace and span id.',
  limitations: [
    'OTLP/gRPC is not served. Put an OpenTelemetry Collector in front for gRPC senders.',
    'OTLP metrics are not accepted. Send metrics to your Prometheus-compatible backend.',
    'A span is exported when it ends, so an in-progress run is visible only if the sender emits agent.run.started (the Toagis XV SDKs do).',
    'Prompt, response and tool payload attributes are dropped at ingestion.',
  ],
};
