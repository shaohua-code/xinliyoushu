CREATE TABLE IF NOT EXISTS xl_users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar TEXT NOT NULL DEFAULT '',
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS xl_plans (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  plan_day DATE NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  is_private BOOLEAN NOT NULL DEFAULT FALSE,
  rev INTEGER NOT NULL CHECK (rev > 0),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS xl_plan_members (
  plan_id TEXT NOT NULL REFERENCES xl_plans(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position > 0),
  joined_at BIGINT NOT NULL,
  PRIMARY KEY (plan_id, user_id),
  UNIQUE (plan_id, position)
);

CREATE TABLE IF NOT EXISTS xl_tasks (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES xl_plans(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position > 0),
  title TEXT NOT NULL,
  task_day DATE NOT NULL,
  task_time TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  is_done BOOLEAN NOT NULL DEFAULT FALSE,
  owner_id TEXT NOT NULL,
  steps JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(steps) = 'array'),
  progress JSONB,
  transfer_request JSONB CHECK (transfer_request IS NULL OR jsonb_typeof(transfer_request) = 'object'),
  UNIQUE (plan_id, position)
);

CREATE TABLE IF NOT EXISTS xl_plan_invites (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES xl_plans(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position > 0),
  token_hash TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  applicant_id TEXT NOT NULL DEFAULT '',
  UNIQUE (plan_id, position),
  UNIQUE (token_hash)
);

CREATE INDEX IF NOT EXISTS xl_plans_owner_updated_idx ON xl_plans (owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS xl_plan_members_user_lookup_idx ON xl_plan_members (user_id, plan_id);
CREATE INDEX IF NOT EXISTS xl_tasks_plan_day_idx ON xl_tasks (plan_id, task_day, task_time, position);
CREATE INDEX IF NOT EXISTS xl_plan_invites_plan_expiry_idx ON xl_plan_invites (plan_id, expires_at);
