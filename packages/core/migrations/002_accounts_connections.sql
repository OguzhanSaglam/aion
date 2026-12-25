-- Accounts, sessions, invitations, UI-managed connections and notifications.

ALTER TABLE users ADD COLUMN password_hash text, ADD COLUMN failed_logins int NOT NULL DEFAULT 0, ADD COLUMN locked_until timestamptz, ADD COLUMN last_login_at timestamptz;

CREATE TABLE sessions (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

-- One row while the installation has no organization yet.
CREATE TABLE setup_state (id int PRIMARY KEY CHECK (id = 1), token_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE invites (
  id text PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email text NOT NULL, role text NOT NULL CHECK (role IN ('viewer','developer','operator','approver','admin','auditor')), project_id text,
  token_hash text NOT NULL UNIQUE, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, accepted_at timestamptz,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE connections (
  id text NOT NULL, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('prometheus','kubernetes')), config jsonb NOT NULL,
  secret text, -- AES-256-GCM, bound to this tenant and row
  created_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE notification_channels (
  id text PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('slack','webhook')), name text NOT NULL,
  secret text NOT NULL, -- encrypted URL and signing key
  min_severity text NOT NULL CHECK (min_severity IN ('critical','warning','info')), enabled boolean NOT NULL DEFAULT true,
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE notification_deliveries (
  id bigserial PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  channel_id text NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  incident_id text REFERENCES incidents(id) ON DELETE CASCADE, event text NOT NULL, payload jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sent','failed')), attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(), last_error text, sent_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notification_pending ON notification_deliveries (tenant_id, next_attempt_at) WHERE state = 'pending';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invites','connections','notification_channels','notification_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO toagis_app USING (tenant_id = current_setting(''toagis.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''toagis.tenant_id'', true))', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO toagis_app', t);
  END LOOP;
END $$;
GRANT USAGE ON SEQUENCE notification_deliveries_id_seq TO toagis_app;
GRANT UPDATE (name) ON tenants TO toagis_app;
