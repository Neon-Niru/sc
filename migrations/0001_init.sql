-- D1 migration 0001: comfort reports and field verifications.

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  access TEXT NOT NULL DEFAULT 'unknown',
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  confirmed_date TEXT,
  field_verified_date TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reports_status ON reports (status);
CREATE INDEX IF NOT EXISTS idx_reports_created ON reports (created_at);

CREATE TABLE IF NOT EXISTS verifications (
  id TEXT PRIMARY KEY,
  report_id TEXT,
  category TEXT NOT NULL,
  access TEXT NOT NULL DEFAULT 'unknown',
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  verified_date TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_verifications_report ON verifications (report_id);
