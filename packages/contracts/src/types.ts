/** Types mirror /schemas. The JSON Schemas are the contract; tests check API output against them. */
export const ENTITY_KINDS = [
  'agent', 'agent_run', 'model_endpoint', 'inference_server', 'tool', 'mcp_server', 'host', 'vm',
  'cluster', 'kubernetes_cluster', 'namespace', 'node', 'workload', 'pod', 'container', 'process',
  'gpu_device', 'network_interface', 'volume', 'database', 'cache', 'message_broker', 'queue', 'incident',
] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

export type EntityStatus = 'healthy' | 'degraded' | 'critical' | 'unknown' | 'stale' | 'unreachable' | 'terminated';

export interface SourceRef {
  source: string;
  external_id: string;
  observed_at?: string;
}

export interface Entity {
  id: string;
  tenant_id: string;
  kind: EntityKind;
  name: string;
  external_ids: Record<string, string>;
  labels: Record<string, string | number | boolean>;
  status: EntityStatus;
  first_seen_at: string;
  last_seen_at: string;
  source_refs: SourceRef[];
  attributes: Record<string, unknown>;
}

export const RELATIONSHIP_TYPES = [
  'RUNS_AS', 'SCHEDULED_ON', 'CONTAINS', 'CALLS', 'SERVED_BY', 'USES_DEVICE', 'CONNECTS_TO',
  'DEPENDS_ON', 'DELEGATES_TO', 'OBSERVED_BY', 'AFFECTED_BY', 'DEPLOYED_AS', 'MOUNTS',
] as const;
export type RelationshipType = (typeof RELATIONSHIP_TYPES)[number];
export type ResolutionMethod = 'direct' | 'deterministic' | 'heuristic' | 'manual';

export interface Relationship {
  id: string;
  tenant_id: string;
  from_entity_id: string;
  to_entity_id: string;
  relationship_type: RelationshipType;
  valid_from: string;
  valid_to: string | null;
  observed_at: string;
  source: string;
  confidence: number;
  resolution_method: ResolutionMethod;
  evidence_refs: string[];
  attributes: Record<string, unknown>;
}

export type RunStatus =
  | 'queued' | 'running' | 'waiting_model' | 'waiting_tool' | 'retrying'
  | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
export const ACTIVE_RUN_STATUSES: RunStatus[] = ['queued', 'running', 'waiting_model', 'waiting_tool', 'retrying'];

export interface AgentRun {
  id: string;
  tenant_id: string;
  project_id: string;
  environment_id: string;
  agent_id: string;
  agent_version?: string;
  parent_run_id: string | null;
  trace_id: string | null;
  status: RunStatus;
  started_at: string;
  ended_at: string | null;
  model_provider: string | null;
  model_name: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  /** Always an estimate. Null when tokens or pricing are not available. */
  estimated_cost: number | null;
  cost_currency: string | null;
  error_type: string | null;
  resource_context: Record<string, unknown>;
  source_refs: string[];
}

export type SpanCategory =
  | 'run' | 'task' | 'step' | 'model' | 'tool' | 'mcp' | 'handoff' | 'retry'
  | 'memory' | 'guardrail' | 'lifecycle' | 'other';

export interface TimelineItem {
  span_id: string;
  parent_span_id: string | null;
  trace_id: string;
  run_id: string;
  name: string;
  category: SpanCategory;
  started_at: string;
  ended_at: string;
  duration_ms: number;
  status: 'ok' | 'error' | 'unset';
  error_type: string | null;
  error_message: string | null;
  target: string | null;
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  queue_wait_ms: number | null;
  ttft_ms: number | null;
  attributes: Record<string, unknown>;
}

/** How a number was obtained. Every value shown in the UI carries one of these. */
export type Measurement = 'measured' | 'derived' | 'estimated' | 'unavailable';

export type BreakdownPhase = 'queue_wait' | 'model' | 'tool' | 'retry' | 'delegated' | 'orchestration' | 'unknown';
export interface LatencyBreakdown {
  total_ms: number | null;
  phases: { phase: BreakdownPhase; ms: number }[];
  measurement: Measurement;
  notes: string[];
}

export interface MetricPoint {
  t: number;
  /** null means the backend returned no sample. It never means zero. */
  v: number | null;
}
export interface MetricSeries {
  key: string;
  title: string;
  unit: string;
  entity_id: string;
  labels: Record<string, string>;
  points: MetricPoint[];
  source: string;
  query: string;
  step_seconds: number;
  last_sample_at: string | null;
  measurement: Measurement;
  simulated: boolean;
  /** Set when the query failed; points are then empty and the state is unavailable. */
  error?: string;
}

export type Severity = 'critical' | 'warning' | 'info';
export type IncidentState = 'open' | 'acknowledged' | 'mitigated' | 'resolved';

export interface EvidenceItem {
  id: string;
  type: 'metric' | 'span' | 'log' | 'edge' | 'alert' | 'change' | 'run' | 'entity';
  statement: string;
  timestamp: string;
  source: string;
  measurement: Measurement;
  /** Console path that opens the underlying record. */
  link: string;
  query?: string;
  simulated?: boolean;
}

export interface InvestigationResult {
  summary: string;
  observed_facts: { statement: string; evidence_refs: string[]; timestamp?: string }[];
  hypotheses: {
    rank: number;
    statement: string;
    confidence: 'low' | 'medium' | 'high';
    supporting_evidence: string[];
    counter_evidence: string[];
    unknowns: string[];
  }[];
  affected_entities: { entity_id: string; relationship: string }[];
  recommended_checks: { check: string; reason: string; risk: 'low' | 'medium' | 'high' }[];
  proposed_actions: ProposedAction[];
  limitations: string[];
}

export interface ProposedAction {
  action_id: string;
  action_version: string;
  target_entity_id: string;
  risk: RiskLevel;
  rationale: string;
  policy: PolicyDecision;
  executable: false;
}

export type RiskLevel = 'low' | 'medium' | 'high';
export interface PolicyDecision {
  outcome: 'deny' | 'require_approval' | 'allow';
  reasons: string[];
  required_role: Role | null;
  matched_policy_ids: string[];
}

export const ROLES = ['viewer', 'developer', 'operator', 'approver', 'admin', 'auditor'] as const;
export type Role = (typeof ROLES)[number];

export type Permission =
  | 'telemetry:read' | 'incidents:read' | 'incidents:write' | 'investigations:run' | 'instrumentation:write'
  | 'policies:read' | 'policies:write' | 'actions:request' | 'actions:decide' | 'integrations:manage'
  | 'settings:write' | 'audit:read' | 'export:read';

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  viewer: ['telemetry:read', 'incidents:read', 'policies:read'],
  developer: ['telemetry:read', 'incidents:read', 'policies:read', 'instrumentation:write', 'investigations:run'],
  operator: ['telemetry:read', 'incidents:read', 'policies:read', 'instrumentation:write', 'investigations:run',
    'incidents:write', 'actions:request', 'export:read'],
  approver: ['telemetry:read', 'incidents:read', 'policies:read', 'actions:decide'],
  admin: ['telemetry:read', 'incidents:read', 'policies:read', 'policies:write', 'instrumentation:write',
    'investigations:run', 'incidents:write', 'actions:request', 'integrations:manage', 'settings:write', 'export:read'],
  auditor: ['audit:read', 'export:read', 'policies:read'],
};
