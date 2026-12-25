-- Toagis XV schema. Every tenant-owned table carries tenant_id and a row-level security policy, so a
-- query that forgets its tenant filter returns nothing instead of another tenant's rows.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'toagis_app') THEN CREATE ROLE toagis_app NOLOGIN; END IF;
END $$;
DO $$ BEGIN EXECUTE format('GRANT toagis_app TO %I', current_user); END $$;

CREATE TABLE tenants (
  id text PRIMARY KEY,
  name text NOT NULL,
  read_only_mode boolean NOT NULL DEFAULT true,
  span_retention_days int NOT NULL DEFAULT 14 CHECK (span_retention_days BETWEEN 1 AND 365),
  entity_retention_days int NOT NULL DEFAULT 90 CHECK (entity_retention_days BETWEEN 1 AND 730),
  pricing jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject text NOT NULL UNIQUE,
  name text NOT NULL,
  email text
);
CREATE TABLE projects (
  id text NOT NULL, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, name text NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE environments (
  id text NOT NULL, tenant_id text NOT NULL, project_id text NOT NULL, name text NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('viewer','developer','operator','approver','admin','auditor')),
  project_id text,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX memberships_unique ON memberships (tenant_id, user_id, role, coalesce(project_id, ''));
CREATE TABLE ingest_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL, project_id text NOT NULL, environment_id text NOT NULL,
  name text NOT NULL, token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, environment_id) REFERENCES environments(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE entities (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id text, -- null: shared infrastructure, visible to every member of the tenant
  kind text NOT NULL, natural_key text NOT NULL, name text NOT NULL,
  status text NOT NULL, source_status text,
  external_ids jsonb NOT NULL DEFAULT '{}', labels jsonb NOT NULL DEFAULT '{}', attributes jsonb NOT NULL DEFAULT '{}',
  source_refs jsonb NOT NULL DEFAULT '[]',
  scope text, -- adapter scope that lists this entity, used to detect removals
  first_seen_at timestamptz NOT NULL, last_seen_at timestamptz NOT NULL,
  UNIQUE (tenant_id, kind, natural_key)
);
CREATE INDEX entities_kind ON entities (tenant_id, kind, status);
CREATE INDEX entities_external ON entities USING gin (external_ids jsonb_path_ops);

CREATE TABLE relationships (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  from_entity_id text NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  to_entity_id text NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  relationship_type text NOT NULL,
  valid_from timestamptz NOT NULL, valid_to timestamptz, observed_at timestamptz NOT NULL,
  source text NOT NULL, confidence double precision NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  resolution_method text NOT NULL CHECK (resolution_method IN ('direct','deterministic','heuristic','manual')),
  evidence_refs jsonb NOT NULL DEFAULT '[]', attributes jsonb NOT NULL DEFAULT '{}',
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX relationships_from ON relationships (tenant_id, from_entity_id, valid_from);
CREATE INDEX relationships_to ON relationships (tenant_id, to_entity_id, valid_from);

CREATE TABLE service_targets (
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  address text NOT NULL, workload_entity_id text NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  source text NOT NULL, evidence_ref text NOT NULL, first_seen_at timestamptz NOT NULL, last_seen_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, address, workload_entity_id)
);

CREATE TABLE agent_runs (
  id text NOT NULL, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id text NOT NULL, environment_id text NOT NULL,
  agent_id text NOT NULL, agent_name text NOT NULL, agent_version text,
  parent_run_id text, trace_id text, status text NOT NULL,
  started_at timestamptz NOT NULL, ended_at timestamptz, last_signal_at timestamptz NOT NULL,
  model_provider text, model_name text, input_tokens bigint, output_tokens bigint,
  estimated_cost double precision, cost_currency text,
  model_calls int NOT NULL, tool_calls int NOT NULL, error_count int NOT NULL, retry_count int NOT NULL,
  error_type text, entity_id text NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  resource_context jsonb NOT NULL DEFAULT '{}', source_refs jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX agent_runs_started ON agent_runs (tenant_id, started_at DESC, id DESC);
CREATE INDEX agent_runs_agent ON agent_runs (tenant_id, agent_id, started_at DESC);
CREATE INDEX agent_runs_parent ON agent_runs (tenant_id, parent_run_id);
CREATE INDEX agent_runs_entity ON agent_runs (entity_id);

-- Metadata of spans that belong to agent runs. Full traces stay in the trace backend (ADR-0006).
CREATE TABLE spans (
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  trace_id text NOT NULL, span_id text NOT NULL, parent_span_id text,
  project_id text NOT NULL, environment_id text NOT NULL, run_id text,
  name text NOT NULL, category text NOT NULL,
  started_at timestamptz NOT NULL, ended_at timestamptz NOT NULL,
  status text NOT NULL, status_message text,
  normalized jsonb NOT NULL, attributes jsonb NOT NULL, resource jsonb NOT NULL,
  PRIMARY KEY (tenant_id, trace_id, span_id)
);
CREATE INDEX spans_run ON spans (tenant_id, run_id, started_at);
CREATE INDEX spans_time ON spans (tenant_id, started_at);

CREATE TABLE run_logs (
  id text NOT NULL, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id text NOT NULL, trace_id text NOT NULL, span_id text,
  at timestamptz NOT NULL, severity text NOT NULL, severity_number int NOT NULL, body text NOT NULL, attributes jsonb NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX run_logs_trace ON run_logs (tenant_id, trace_id, at);

CREATE TABLE changes (
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key text NOT NULL, at timestamptz NOT NULL, type text NOT NULL,
  entity_id text NOT NULL REFERENCES entities(id) ON DELETE CASCADE, message text NOT NULL, source text NOT NULL,
  PRIMARY KEY (tenant_id, key)
);
CREATE INDEX changes_time ON changes (tenant_id, at);

CREATE TABLE alert_rules (
  id text NOT NULL, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL, description text NOT NULL, severity text NOT NULL CHECK (severity IN ('critical','warning','info')),
  condition jsonb NOT NULL, for_seconds int NOT NULL DEFAULT 0, enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE incidents (
  id text PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  number int NOT NULL, title text NOT NULL, severity text NOT NULL,
  state text NOT NULL CHECK (state IN ('open','acknowledged','mitigated','resolved')),
  primary_entity_id text NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, mitigated_at timestamptz, resolved_at timestamptz,
  UNIQUE (tenant_id, number)
);
CREATE INDEX incidents_time ON incidents (tenant_id, started_at DESC);
CREATE TABLE alerts (
  id text PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rule_id text NOT NULL, rule_name text NOT NULL, severity text NOT NULL,
  entity_id text NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  incident_id text REFERENCES incidents(id) ON DELETE SET NULL,
  state text NOT NULL CHECK (state IN ('firing','resolved')),
  started_at timestamptz NOT NULL, resolved_at timestamptz, last_evaluated_at timestamptz NOT NULL,
  no_data boolean NOT NULL DEFAULT false,
  value double precision, threshold double precision, unit text, summary text NOT NULL, evidence jsonb NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX alerts_one_firing ON alerts (tenant_id, rule_id, entity_id) WHERE state = 'firing';
CREATE INDEX alerts_incident ON alerts (tenant_id, incident_id);
CREATE TABLE incident_events (
  id bigserial PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  incident_id text NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  at timestamptz NOT NULL, type text NOT NULL, message text NOT NULL, actor text, link text
);
CREATE INDEX incident_events_incident ON incident_events (tenant_id, incident_id, at);
CREATE TABLE investigations (
  id text PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subject_type text NOT NULL CHECK (subject_type IN ('incident','run')), subject_id text NOT NULL,
  project_ids jsonb, -- the requester's project scope; null when they can see the whole tenant
  engine text NOT NULL, window_from timestamptz NOT NULL, window_to timestamptz NOT NULL,
  requested_by text NOT NULL, created_at timestamptz NOT NULL, duration_ms int NOT NULL,
  result jsonb NOT NULL, evidence jsonb NOT NULL
);
CREATE INDEX investigations_subject ON investigations (tenant_id, subject_type, subject_id, created_at DESC);

CREATE TABLE policies (
  id text NOT NULL, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL, description text NOT NULL, enabled boolean NOT NULL DEFAULT true,
  effect text NOT NULL CHECK (effect IN ('deny','require_approval')),
  match jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), updated_by text NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE action_requests (
  id text PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  action_id text NOT NULL, action_version text NOT NULL,
  target_entity_id text NOT NULL REFERENCES entities(id) ON DELETE CASCADE, incident_id text REFERENCES incidents(id) ON DELETE SET NULL,
  params jsonb NOT NULL, risk text NOT NULL, idempotency_key text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','approved','rejected','expired','denied_by_policy')),
  policy jsonb NOT NULL, required_role text,
  requested_by text NOT NULL, requested_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
  decided_by text, decided_at timestamptz, decision_note text,
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE adapter_status (
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  id text NOT NULL, type text NOT NULL, simulated boolean NOT NULL DEFAULT false, enabled boolean NOT NULL DEFAULT true,
  last_attempt_at timestamptz, last_success_at timestamptz, last_error text, last_duration_ms int,
  entities int, edges int, unresolved int,
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE worker_lease (id int PRIMARY KEY CHECK (id = 1), holder text NOT NULL, expires_at timestamptz NOT NULL);
CREATE TABLE ingest_stats (
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  minute timestamptz NOT NULL, signal text NOT NULL,
  accepted bigint NOT NULL DEFAULT 0, rejected bigint NOT NULL DEFAULT 0, attributes_dropped bigint NOT NULL DEFAULT 0,
  max_lag_ms bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, minute, signal)
);
CREATE TABLE dead_letters (
  id bigserial PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  at timestamptz NOT NULL, signal text NOT NULL, reason text NOT NULL, count int NOT NULL
);
CREATE TABLE outbox (
  id bigserial PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(), topic text NOT NULL
);
CREATE INDEX outbox_tenant ON outbox (tenant_id, id);

-- Append-only, hash-chained per tenant. The app role can only insert and read.
CREATE TABLE audit_events (
  tenant_id text NOT NULL REFERENCES tenants(id), seq bigint NOT NULL,
  at timestamptz NOT NULL, actor text NOT NULL, action text NOT NULL, target text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('success','denied','failure')), detail jsonb NOT NULL,
  prev_hash text NOT NULL, hash text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
CREATE FUNCTION audit_is_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_events is append-only'; END $$;
CREATE TRIGGER audit_no_change BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_is_append_only();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit_events FOR EACH STATEMENT EXECUTE FUNCTION audit_is_append_only();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['projects','environments','memberships','ingest_tokens','entities','relationships','service_targets',
    'agent_runs','spans','run_logs','changes','alert_rules','incidents','alerts','incident_events','investigations','policies',
    'action_requests','adapter_status','ingest_stats','dead_letters','outbox','audit_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO toagis_app USING (tenant_id = current_setting(''toagis.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''toagis.tenant_id'', true))', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO toagis_app', t);
  END LOOP;
END $$;
REVOKE UPDATE, DELETE ON audit_events FROM toagis_app;
REVOKE ALL ON ingest_tokens FROM toagis_app;
GRANT SELECT (id, tenant_id, project_id, environment_id, name, created_at, revoked_at) ON ingest_tokens TO toagis_app;
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenants TO toagis_app USING (id = current_setting('toagis.tenant_id', true));
GRANT SELECT ON tenants TO toagis_app;
GRANT UPDATE (read_only_mode, span_retention_days, entity_retention_days, pricing) ON tenants TO toagis_app;
DO $$ BEGIN
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO toagis_app', current_schema());
  EXECUTE format('GRANT USAGE ON ALL SEQUENCES IN SCHEMA %I TO toagis_app', current_schema());
END $$;
