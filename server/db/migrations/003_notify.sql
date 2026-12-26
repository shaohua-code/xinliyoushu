-- 订阅消息提醒：登录时保存 openid（发送订阅消息必须使用 openid，不能使用内部用户 ID）
ALTER TABLE xl_users ADD COLUMN IF NOT EXISTS openid TEXT NOT NULL DEFAULT '';

-- 订阅额度：前端每次授权成功上报一次，后端每发送一条消息消耗一次
CREATE TABLE IF NOT EXISTS xl_notify_quota (
  user_id TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  updated_at BIGINT NOT NULL
);

-- 发送日志：按（用户 + 提醒类型 + 目标 + 日期键）去重，保证同一提醒只发一次
CREATE TABLE IF NOT EXISTS xl_notify_log (
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  day_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent',
  sent_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, kind, target_id, day_key)
);

CREATE INDEX IF NOT EXISTS xl_notify_log_recent_idx ON xl_notify_log (sent_at DESC);
