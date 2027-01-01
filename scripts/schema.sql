CREATE TABLE IF NOT EXISTS workspace (
  id text PRIMARY KEY,
  title text NOT NULL,
  budget integer NOT NULL CHECK(budget>0),
  clerk_org text UNIQUE
);
CREATE TABLE IF NOT EXISTS membership (
  subject text NOT NULL,
  tenant text NOT NULL REFERENCES workspace(id),
  PRIMARY KEY(subject,tenant)
);
CREATE TABLE IF NOT EXISTS usage_event (
  tenant text NOT NULL REFERENCES workspace(id),
  request_id text NOT NULL,
  day date NOT NULL,
  model text NOT NULL,
  key_label text NOT NULL,
  input integer NOT NULL CHECK(input>=0),
  output integer NOT NULL CHECK(output>=0),
  PRIMARY KEY(tenant,request_id)
);
CREATE INDEX IF NOT EXISTS usage_by_day ON usage_event(tenant,day DESC);

-- Only needed by Clerk-backed embeds. A membership can have several active logins.
CREATE TABLE IF NOT EXISTS clerk_viewer (
  access_key text PRIMARY KEY,
  membership_id text NOT NULL,
  valid_until timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS clerk_viewer_member ON clerk_viewer(membership_id);
CREATE INDEX IF NOT EXISTS clerk_viewer_expiry ON clerk_viewer(valid_until);

-- Existing installations can keep their current grants until refresh or expiry.
ALTER TABLE clerk_viewer ADD COLUMN IF NOT EXISTS grant_id uuid;

-- One reservation per workspace and inference ID. No prompts or responses.
CREATE TABLE IF NOT EXISTS inference_request (
  tenant text NOT NULL REFERENCES workspace(id),
  request_id uuid NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant,request_id)
);

-- Existing rows have no proof of dispatch. Leave their attempt IDs null forever.
ALTER TABLE inference_request
  ADD COLUMN IF NOT EXISTS attempt_id uuid,
  ADD COLUMN IF NOT EXISTS provider text,
  ADD COLUMN IF NOT EXISTS model text,
  ADD COLUMN IF NOT EXISTS key_label text,
  ADD COLUMN IF NOT EXISTS output_cap integer CHECK (output_cap > 0),
  ADD COLUMN IF NOT EXISTS dispatched_at timestamptz;
