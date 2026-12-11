-- 登入工作階段（瀏覽器 cookie -> puuid）
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  puuid TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_puuid ON sessions(puuid);

-- Riot 帳號與 token（access token 約 1 小時過期）
CREATE TABLE IF NOT EXISTS accounts (
  puuid TEXT PRIMARY KEY,
  game_name TEXT,
  tag_line TEXT,
  region TEXT,
  shard TEXT,
  access_token TEXT,
  entitlements_token TEXT,
  token_expires_at INTEGER,
  vp_balance INTEGER,
  updated_at INTEGER
);

-- 造型目錄（來自 valorant-api.com），level_uuid = 商店 ItemID
CREATE TABLE IF NOT EXISTS skins (
  level_uuid TEXT PRIMARY KEY,
  skin_uuid TEXT,
  name_zh TEXT,
  name_en TEXT,
  weapon_zh TEXT,
  weapon_en TEXT,
  tier_uuid TEXT,
  icon TEXT
);

CREATE TABLE IF NOT EXISTS tiers (
  uuid TEXT PRIMARY KEY,
  name_zh TEXT,
  name_en TEXT,
  color TEXT,
  rank INTEGER,
  icon TEXT
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- 每日商店歷史（date 為 UTC 日期，商店於 00:00 UTC 換新）
CREATE TABLE IF NOT EXISTS stores (
  puuid TEXT NOT NULL,
  date TEXT NOT NULL,
  daily_json TEXT NOT NULL,
  daily_ends_at INTEGER,
  night_json TEXT,
  night_ends_at INTEGER,
  synced_at INTEGER NOT NULL,
  PRIMARY KEY (puuid, date)
);

CREATE TABLE IF NOT EXISTS wishlist (
  puuid TEXT NOT NULL,
  level_uuid TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (puuid, level_uuid)
);
