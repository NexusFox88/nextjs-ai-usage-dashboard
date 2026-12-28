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
