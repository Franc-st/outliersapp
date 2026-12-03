-- Outliersapp v2: esquema inicial (Cloudflare D1 / SQLite)

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  claude_key_enc TEXT,
  claude_key_last4 TEXT,
  created_at TEXT NOT NULL
);

-- Un espacio por cliente: nicho, idioma, sectores, umbrales y prompts en settings (JSON)
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  settings TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_workspaces_user ON workspaces(user_id);

CREATE TABLE yt_keys (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  key_enc TEXT NOT NULL,
  last4 TEXT NOT NULL,
  daily_quota INTEGER NOT NULL DEFAULT 10000,
  enabled INTEGER NOT NULL DEFAULT 1,
  exhausted_day TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_keys_ws ON yt_keys(workspace_id);

-- Día = fecha del Pacífico (cuando YouTube reinicia la cuota)
CREATE TABLE key_usage (
  key_id TEXT NOT NULL,
  day TEXT NOT NULL,
  units INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, day)
);

CREATE TABLE channels (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  thumb TEXT NOT NULL DEFAULT '',
  published_at TEXT,
  subs INTEGER NOT NULL DEFAULT 0,
  subs_hidden INTEGER NOT NULL DEFAULT 0,
  video_count INTEGER NOT NULL DEFAULT 0,
  view_count INTEGER NOT NULL DEFAULT 0,
  uploads TEXT,
  baseline TEXT,            -- JSON {long:[[id,views]], short:[[id,views]]}
  baseline_at TEXT,
  stats_at TEXT
);

CREATE TABLE channel_snapshots (
  channel_id TEXT NOT NULL,
  day TEXT NOT NULL,
  subs INTEGER NOT NULL,
  views INTEGER NOT NULL,
  videos INTEGER NOT NULL,
  PRIMARY KEY (channel_id, day)
);

CREATE TABLE watched_channels (
  workspace_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  category_id TEXT NOT NULL DEFAULT '',
  cls TEXT NOT NULL DEFAULT '',
  added_via TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  outliers INTEGER NOT NULL DEFAULT 0,
  last_checked TEXT,
  last_outlier_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, channel_id)
);

CREATE TABLE videos (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  thumb TEXT NOT NULL DEFAULT '',
  published_at TEXT,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  category_id TEXT NOT NULL DEFAULT '',
  views INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE outliers (
  workspace_id TEXT NOT NULL,
  video_id TEXT NOT NULL,
  cls TEXT NOT NULL,
  score REAL NOT NULL,
  z REAL,
  basis TEXT NOT NULL,       -- 'canal' (vs mediana) o 'subs' (respaldo)
  views_per_sub REAL NOT NULL,
  mega INTEGER NOT NULL DEFAULT 0,
  via TEXT NOT NULL,         -- search | radar | popular | manual | related | experiment
  query TEXT NOT NULL DEFAULT '',
  category_id TEXT NOT NULL DEFAULT '',
  day TEXT NOT NULL,         -- día local del workspace en que se detectó
  first_seen TEXT NOT NULL,
  idea_id TEXT,
  PRIMARY KEY (workspace_id, video_id)
);
CREATE INDEX idx_outliers_day ON outliers(workspace_id, day);

-- Candidatos que esperan la línea base de su canal
CREATE TABLE pending (
  workspace_id TEXT NOT NULL,
  video_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  cls TEXT NOT NULL,
  via TEXT NOT NULL,
  query TEXT NOT NULL DEFAULT '',
  category_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, video_id)
);
CREATE INDEX idx_pending_channel ON pending(channel_id);

CREATE TABLE queries (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  query TEXT NOT NULL,
  normalized TEXT NOT NULL,
  category_id TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,      -- topical_map | approved | manual | snowball
  status TEXT NOT NULL DEFAULT 'active',  -- active | paused | done
  priority INTEGER NOT NULL DEFAULT 0,
  runs INTEGER NOT NULL DEFAULT 0,
  hits INTEGER NOT NULL DEFAULT 0,
  last_run_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (workspace_id, normalized, category_id)
);

CREATE TABLE query_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  query_id TEXT NOT NULL,
  query TEXT NOT NULL,
  category_id TEXT NOT NULL DEFAULT '',
  day TEXT NOT NULL,
  units INTEGER NOT NULL DEFAULT 0,
  candidates INTEGER NOT NULL DEFAULT 0,
  outliers INTEGER NOT NULL DEFAULT 0,
  pending INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_query_runs_ws ON query_runs(workspace_id, created_at);

CREATE TABLE ideas (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  day TEXT NOT NULL,
  title TEXT NOT NULL,
  angle TEXT NOT NULL DEFAULT '',
  pattern TEXT NOT NULL DEFAULT '',
  why TEXT NOT NULL DEFAULT '',
  category_id TEXT NOT NULL DEFAULT '',
  classes TEXT NOT NULL DEFAULT '[]',
  source_videos TEXT NOT NULL DEFAULT '[]',
  adaptations TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'new',   -- new | approved | medium | never
  resurfaced INTEGER NOT NULL DEFAULT 0,
  revisit_at TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_ideas_ws ON ideas(workspace_id, status, day);

CREATE TABLE approved_titles (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  title TEXT NOT NULL,
  normalized TEXT NOT NULL,
  category_id TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'import',  -- import | idea
  created_at TEXT NOT NULL,
  UNIQUE (workspace_id, normalized)
);

CREATE TABLE blocked_topics (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  idea_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  type TEXT NOT NULL,        -- search | radar | popular | baseline | ideas | snowball
  payload TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued',  -- queued | running | done | failed
  run_after TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_jobs_queue ON jobs(status, run_after);

-- Estado de la corrida diaria por workspace y día local
CREATE TABLE daily_runs (
  workspace_id TEXT NOT NULL,
  day TEXT NOT NULL,
  budget INTEGER NOT NULL,
  planned TEXT NOT NULL DEFAULT '{}',
  started_at TEXT NOT NULL,
  ideas_at TEXT,
  PRIMARY KEY (workspace_id, day)
);

CREATE TABLE search_history (
  user_id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE categories_cache (
  region TEXT NOT NULL,
  hl TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (region, hl)
);
