import type Database from 'better-sqlite3'

// Migrations are applied in order. Never edit a past migration; add a new one.
const MIGRATIONS: Array<{ version: number; up: (db: Database.Database) => void }> = [
  {
    version: 1,
    up: (db) => {
      db.exec(`
        CREATE TABLE providers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          kind TEXT NOT NULL CHECK(kind IN ('openai-compatible','deepseek')),
          base_url TEXT NOT NULL,
          model TEXT NOT NULL,
          api_key_enc BLOB,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `)
    }
  },
  {
    version: 2,
    up: (db) => {
      db.exec(`
        CREATE TABLE projects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          user_idea TEXT NOT NULL DEFAULT '',
          target_word_count INTEGER NOT NULL DEFAULT 8000,
          global_rules TEXT NOT NULL DEFAULT '',
          current_node_id TEXT,
          default_provider_id INTEGER REFERENCES providers(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE project_memories (
          project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
          content TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE node_configs (
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          provider_id INTEGER REFERENCES providers(id) ON DELETE SET NULL,
          temperature REAL,
          max_tokens INTEGER,
          top_p REAL,
          PRIMARY KEY (project_id, node_id)
        );

        CREATE TABLE prompt_versions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          template TEXT NOT NULL,
          is_current INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX idx_prompt_current ON prompt_versions(project_id, node_id, is_current);

        CREATE TABLE node_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          prompt_version_id INTEGER REFERENCES prompt_versions(id) ON DELETE SET NULL,
          provider_id INTEGER REFERENCES providers(id) ON DELETE SET NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','success','error')),
          error TEXT,
          duration_ms INTEGER,
          prompt_tokens INTEGER,
          completion_tokens INTEGER,
          started_at TEXT,
          finished_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX idx_run_node ON node_runs(project_id, node_id, created_at DESC);

        CREATE TABLE artifacts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          run_id INTEGER REFERENCES node_runs(id) ON DELETE SET NULL,
          kind TEXT NOT NULL CHECK(kind IN ('ai_output','manual_edit','ai_revision','user_input','confirmed')),
          content TEXT NOT NULL,
          notes TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX idx_artifact_node ON artifacts(project_id, node_id, created_at DESC);
      `)
    }
  },
  {
    version: 3,
    up: (db) => {
      db.exec(`
        CREATE TABLE chapter_plans (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          chapter_index INTEGER NOT NULL,
          title TEXT NOT NULL,
          word_target INTEGER NOT NULL DEFAULT 1500,
          purpose TEXT NOT NULL DEFAULT '',
          pov_character TEXT NOT NULL DEFAULT '',
          opening_hook TEXT NOT NULL DEFAULT '',
          ending_beat TEXT NOT NULL DEFAULT '',
          involved_characters TEXT NOT NULL DEFAULT '[]',
          foreshadow TEXT NOT NULL DEFAULT '[]',
          callbacks TEXT NOT NULL DEFAULT '[]',
          banned_in_chapter TEXT NOT NULL DEFAULT '[]',
          UNIQUE(project_id, chapter_index)
        );

        CREATE TABLE chapter_drafts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          chapter_index INTEGER NOT NULL,
          attempt INTEGER NOT NULL,
          kind TEXT NOT NULL CHECK(kind IN ('initial','rewrite')),
          content TEXT NOT NULL,
          revision_instruction TEXT,
          duration_ms INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX idx_chapter_draft ON chapter_drafts(project_id, chapter_index, attempt DESC);

        CREATE TABLE chapter_reviews (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          chapter_index INTEGER NOT NULL,
          attempt INTEGER NOT NULL,
          draft_id INTEGER NOT NULL REFERENCES chapter_drafts(id) ON DELETE CASCADE,
          scores_json TEXT NOT NULL DEFAULT '{}',
          severe_issues TEXT NOT NULL DEFAULT '[]',
          memory_update TEXT,
          passed INTEGER NOT NULL DEFAULT 0,
          manual_override INTEGER NOT NULL DEFAULT 0,
          raw_response TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX idx_chapter_review ON chapter_reviews(project_id, chapter_index, attempt DESC);
      `)
    }
  }
]

export function runMigrations(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_meta (version INTEGER NOT NULL);`)
  const row = db.prepare('SELECT version FROM schema_meta LIMIT 1').get() as
    | { version: number }
    | undefined
  if (!row) db.prepare('INSERT INTO schema_meta (version) VALUES (?)').run(0)
  let current = row?.version ?? 0

  const apply = db.transaction(() => {
    for (const m of MIGRATIONS) {
      if (m.version > current) {
        m.up(db)
        db.prepare('UPDATE schema_meta SET version = ?').run(m.version)
        current = m.version
      }
    }
  })
  apply()
}
