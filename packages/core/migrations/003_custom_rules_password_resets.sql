-- Alert rules written by an organization, and password reset links issued by its admins.

ALTER TABLE alert_rules ADD COLUMN custom boolean NOT NULL DEFAULT false;

-- Read and written only outside the tenant role, like sessions. With no policy, that role sees nothing.
CREATE TABLE password_resets (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL
);
CREATE INDEX password_resets_user ON password_resets (user_id);
ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;
