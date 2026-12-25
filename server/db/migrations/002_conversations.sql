CREATE TABLE xl_ai_conversations (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  state JSONB NOT NULL,
  running BOOLEAN NOT NULL,
  lease_id UUID,
  lease_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, id)
);
CREATE UNIQUE INDEX xl_ai_one_running ON xl_ai_conversations (user_id) WHERE running;
CREATE INDEX xl_ai_queue ON xl_ai_conversations (lease_until) WHERE running;
