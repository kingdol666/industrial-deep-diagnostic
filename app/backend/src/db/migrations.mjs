// Schema migration framework (P0-6).
//
// Before this file the schema evolution lived as an ad-hoc block of
// `PRAGMA table_info` guards inside initDB() — correct but unversioned: there
// was no way to tell which shape a given DB file had, and every new column
// re-ran the whole guard chain. Now:
//
//   - `schema_version` records (version, name, applied_at) per applied step.
//   - MIGRATIONS is the ordered, append-only list. Never edit a shipped
//     migration; add a new one.
//   - Every migration runs inside its own BEGIN IMMEDIATE transaction: SQLite
//     DDL is transactional, so a throwing step leaves neither its tables nor
//     its stamp behind.
//   - A legacy DB (no `schema_version` table, i.e. created before this
//     framework) is detected by inspecting which marker objects/columns exist,
//     stamped at the highest CONTIGUOUS matching version, and the remaining
//     migrations are applied normally. Guarded steps make a conservative stamp
//     safe: re-running a migration whose effects already exist is a no-op.
//
// Ownership: this module never imports the live `db` handle — the caller
// passes it in, so unit tests can drive throwaway DB files.

import { config, PROJECT_ROOT } from '../../../../config/loader.mjs';
import logger from '../utils/logger.mjs';
import { migrateKnowledgePublication } from './knowledge-publication.schema.mjs';
import { migrateKnowledgeRetrieval } from './knowledge-retrieval.schema.mjs';

function sqlQuote(str) {
  return String(str).replace(/'/g, "''");
}

// ─── Introspection helpers (exported for tests and later waves) ──────────────

export function tableExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

export function columnExists(db, table, column) {
  if (!tableExists(db, table)) return false;
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

export function indexExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(name);
}

function foreignKeyHasCascade(db, table) {
  if (!tableExists(db, table)) return false;
  const fks = db.prepare(`PRAGMA foreign_key_list(${table})`).all();
  return fks.length > 0 && fks.some((fk) => fk.on_delete === 'CASCADE');
}

// ─── v3 contract: ownership columns (consumed by the tenancy wave) ───────────

/** Tables that gain `owner_user_id` (NULL = legacy/unowned, admin-visible). */
export const OWNER_TABLES = Object.freeze([
  'diagnostic_runs',
  'chat_sessions',
  'data_folders',
  'diagnosis_logs',
]);

/** Index names created for the two hot ownership lookups. */
export const OWNER_INDEXES = Object.freeze({
  diagnostic_runs: 'idx_runs_owner_user_id',
  chat_sessions: 'idx_chat_sessions_owner_user_id',
});

// ─── Migration definitions ──────────────────────────────────────────────────

const DIAGNOSTIC_RUN_COLUMNS_V2 = [
  'report_language', 'harness', 'ontology_hit', 'enhancement_policy',
  'enhancement_triggered', 'analysis_intent', 'timeout_minutes',
];
const CHAT_SESSION_COLUMNS_V2 = ['origin_session_id', 'permission_mode', 'cwd', 'harness'];

const BASELINE_TABLES = [
  'diagnostic_runs', 'diagnosis_logs', 'diagnosis_event_stream',
  'data_folders', 'chat_sessions', 'chat_messages',
];

/**
 * Ordered migration list. `up(db)` must be idempotent under its own guards;
 * `detect(db)` reports whether the migration's effects are already present on
 * a pre-framework DB (legacy stamping only — it is never consulted for DBs
 * that already carry a schema_version row).
 */
export const MIGRATIONS = [
  {
    version: 1,
    name: 'baseline',
    detect: (db) => BASELINE_TABLES.every((t) => tableExists(db, t)),
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS diagnostic_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          scene_name TEXT NOT NULL,
          data_path TEXT NOT NULL,
          data_folder TEXT,
          user_question TEXT,
          status TEXT DEFAULT 'pending',
          session_id TEXT,
          workspace_path TEXT,
          report_path TEXT,
          score INTEGER,
          judge_verdict TEXT,
          error_message TEXT,
          model TEXT DEFAULT '${sqlQuote(config.claude.model)}',
          max_turns INTEGER DEFAULT ${Number(config.claude.max_turns)},
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now')),
          completed_at TEXT
        );

        CREATE TABLE IF NOT EXISTS diagnosis_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL,
          role TEXT NOT NULL,
          content TEXT,
          message_type TEXT DEFAULT 'text',
          tool_name TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          FOREIGN KEY (run_id) REFERENCES diagnostic_runs(run_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS diagnosis_event_stream (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          event_subtype TEXT,
          payload_json TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          FOREIGN KEY (run_id) REFERENCES diagnostic_runs(run_id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_runs_status ON diagnostic_runs(status);
        CREATE INDEX IF NOT EXISTS idx_runs_created ON diagnostic_runs(created_at);
        CREATE INDEX IF NOT EXISTS idx_logs_run_id ON diagnosis_logs(run_id);
        CREATE INDEX IF NOT EXISTS idx_event_stream_run_seq ON diagnosis_event_stream(run_id, seq);

        CREATE TABLE IF NOT EXISTS data_folders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE,
          path TEXT NOT NULL,
          description TEXT,
          file_count INTEGER DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS chat_sessions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          chat_id TEXT NOT NULL UNIQUE,
          title TEXT,
          session_id TEXT,
          origin_session_id TEXT,
          status TEXT DEFAULT 'active',
          model TEXT DEFAULT '${sqlQuote(config.claude.model)}',
          permission_mode TEXT DEFAULT 'bypassPermissions',
          cwd TEXT DEFAULT '${sqlQuote(PROJECT_ROOT)}',
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now')),
          completed_at TEXT
        );

        CREATE TABLE IF NOT EXISTS chat_messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          chat_id TEXT NOT NULL,
          role TEXT NOT NULL,
          content TEXT,
          event_type TEXT DEFAULT 'message',
          event_subtype TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          FOREIGN KEY (chat_id) REFERENCES chat_sessions(chat_id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_chat_sessions_created ON chat_sessions(created_at);
        CREATE INDEX IF NOT EXISTS idx_chat_messages_chat_id ON chat_messages(chat_id);
      `);
    },
  },
  {
    version: 2,
    name: 'run-and-chat-columns-plus-auth',
    // A DB is v2-shaped only when EVERY guarded addition is present — a partial
    // shape must fall back to v1 so the guarded ALTERs fill the gaps.
    detect: (db) => (
      DIAGNOSTIC_RUN_COLUMNS_V2.every((c) => columnExists(db, 'diagnostic_runs', c))
      && CHAT_SESSION_COLUMNS_V2.every((c) => columnExists(db, 'chat_sessions', c))
      && foreignKeyHasCascade(db, 'diagnosis_logs')
      && tableExists(db, 'users')
      && tableExists(db, 'api_tokens')
    ),
    up: (db) => {
      // ── diagnostic_runs additions (ported from the ad-hoc ensure block) ──
      // report_language: report output language per run.
      if (!columnExists(db, 'diagnostic_runs', 'report_language')) {
        db.exec(`ALTER TABLE diagnostic_runs ADD COLUMN report_language TEXT DEFAULT '${sqlQuote(config.diagnosis.default_language)}'`);
      }
      // harness: which engine executed the run ('claude' | 'omp' | …).
      if (!columnExists(db, 'diagnostic_runs', 'harness')) {
        db.exec(`ALTER TABLE diagnostic_runs ADD COLUMN harness TEXT DEFAULT 'claude'`);
        db.exec(`UPDATE diagnostic_runs SET harness = 'claude' WHERE harness IS NULL`);
      }
      // ontology_hit: ontology asset reuse tracking ('reused' | 'extended' | 'built' | null).
      if (!columnExists(db, 'diagnostic_runs', 'ontology_hit')) {
        db.exec(`ALTER TABLE diagnostic_runs ADD COLUMN ontology_hit TEXT`);
      }
      // enhancement (E0-E8) intent policy ('auto' | 'on' | 'off') + trigger flag.
      if (!columnExists(db, 'diagnostic_runs', 'enhancement_policy')) {
        db.exec(`ALTER TABLE diagnostic_runs ADD COLUMN enhancement_policy TEXT DEFAULT 'auto'`);
        db.exec(`UPDATE diagnostic_runs SET enhancement_policy = 'auto' WHERE enhancement_policy IS NULL`);
      }
      if (!columnExists(db, 'diagnostic_runs', 'enhancement_triggered')) {
        db.exec(`ALTER TABLE diagnostic_runs ADD COLUMN enhancement_triggered INTEGER DEFAULT 0`);
      }
      // analysis_intent: which skill protocol the harness drove per run.
      if (!columnExists(db, 'diagnostic_runs', 'analysis_intent')) {
        db.exec(`ALTER TABLE diagnostic_runs ADD COLUMN analysis_intent TEXT DEFAULT 'deep-diagnosis'`);
        db.exec(`UPDATE diagnostic_runs SET analysis_intent = 'deep-diagnosis' WHERE analysis_intent IS NULL`);
      }
      // timeout_minutes: per-run engine turn timeout (the DB row is the single
      // source for start + Continue/queued drains, which re-read the row).
      if (!columnExists(db, 'diagnostic_runs', 'timeout_minutes')) {
        db.exec('ALTER TABLE diagnostic_runs ADD COLUMN timeout_minutes REAL');
      }

      // ── chat_sessions additions ──
      if (!columnExists(db, 'chat_sessions', 'origin_session_id')) {
        db.exec('ALTER TABLE chat_sessions ADD COLUMN origin_session_id TEXT');
        db.exec(`
          UPDATE chat_sessions
          SET origin_session_id = session_id
          WHERE origin_session_id IS NULL AND session_id IS NOT NULL
        `);
      }
      if (!columnExists(db, 'chat_sessions', 'permission_mode')) {
        db.exec(`ALTER TABLE chat_sessions ADD COLUMN permission_mode TEXT DEFAULT 'bypassPermissions'`);
        db.exec(`
          UPDATE chat_sessions
          SET permission_mode = 'bypassPermissions'
          WHERE permission_mode IS NULL OR permission_mode = ''
        `);
      }
      if (!columnExists(db, 'chat_sessions', 'cwd')) {
        db.exec(`ALTER TABLE chat_sessions ADD COLUMN cwd TEXT DEFAULT '${sqlQuote(PROJECT_ROOT)}'`);
        db.exec(`
          UPDATE chat_sessions
          SET cwd = '${sqlQuote(PROJECT_ROOT)}'
          WHERE cwd IS NULL OR cwd = ''
        `);
      }
      if (!columnExists(db, 'chat_sessions', 'harness')) {
        db.exec(`ALTER TABLE chat_sessions ADD COLUMN harness TEXT DEFAULT 'claude'`);
        db.exec(`UPDATE chat_sessions SET harness = 'claude' WHERE harness IS NULL`);
      }

      // ── diagnosis_logs: rebuild with ON DELETE CASCADE when missing ──
      // NOTE: never repeat a column check on a stale `cols` snapshot — re-issuing
      // ALTER TABLE ADD COLUMN crashes with "duplicate column name".
      if (!foreignKeyHasCascade(db, 'diagnosis_logs') && tableExists(db, 'diagnosis_logs')) {
        const fks = db.prepare('PRAGMA foreign_key_list(diagnosis_logs)').all();
        if (fks.length > 0) {
          db.exec(`
            ALTER TABLE diagnosis_logs RENAME TO diagnosis_logs_old;
            CREATE TABLE diagnosis_logs (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              run_id TEXT NOT NULL,
              role TEXT NOT NULL,
              content TEXT,
              message_type TEXT DEFAULT 'text',
              tool_name TEXT,
              created_at TEXT DEFAULT (datetime('now')),
              FOREIGN KEY (run_id) REFERENCES diagnostic_runs(run_id) ON DELETE CASCADE
            );
            INSERT INTO diagnosis_logs SELECT * FROM diagnosis_logs_old;
            DROP TABLE diagnosis_logs_old;
            CREATE INDEX IF NOT EXISTS idx_logs_run_id ON diagnosis_logs(run_id);
          `);
        }
      }

      // ── auth subsystem: users + api_tokens (idempotent CREATE IF NOT EXISTS) ──
      db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE,
          email TEXT UNIQUE,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'user',
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now')),
          last_login_at TEXT
        );

        CREATE TABLE IF NOT EXISTS api_tokens (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          token_prefix TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now')),
          expires_at TEXT,
          last_used_at TEXT,
          revoked_at TEXT,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_api_tokens_user_id ON api_tokens(user_id);
      `);
    },
  },
  {
    version: 3,
    name: 'tenancy-owner-columns',
    detect: (db) => OWNER_TABLES.every((t) => columnExists(db, t, 'owner_user_id')),
    up: (db) => {
      // owner_user_id NULL = legacy/unowned row, visible+administrable to
      // admins only (see src/middleware/ownership.mjs for the scope contract).
      for (const table of OWNER_TABLES) {
        if (!tableExists(db, table)) continue;
        if (!columnExists(db, table, 'owner_user_id')) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN owner_user_id INTEGER`);
        }
      }
      db.exec(`CREATE INDEX IF NOT EXISTS ${OWNER_INDEXES.diagnostic_runs} ON diagnostic_runs(owner_user_id)`);
      db.exec(`CREATE INDEX IF NOT EXISTS ${OWNER_INDEXES.chat_sessions} ON chat_sessions(owner_user_id)`);

      // One-time backfill: historical rows belong to the bootstrap (lowest-id)
      // admin when one exists; without an admin they stay NULL (admin-visible).
      if (tableExists(db, 'users')) {
        const admin = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1").get();
        if (admin) {
          for (const table of OWNER_TABLES) {
            if (!tableExists(db, table)) continue;
            db.prepare(`UPDATE ${table} SET owner_user_id = ? WHERE owner_user_id IS NULL`).run(admin.id);
          }
        }
      }
    },
  },
  {
    version: 4,
    name: 'run-management-and-results-library',
    detect: (db) => tableExists(db, 'run_categories')
      && tableExists(db, 'external_tasks')
      && tableExists(db, 'analysis_results')
      && ['user_id', 'title', 'deleted_at', 'category_id'].every((c) => columnExists(db, 'diagnostic_runs', c)),
    up: (db) => {
      // ── Run management (2026-10-22): user-created categories. Rows are
      // scoped to the owning user; a category name is unique per user only.
      // Pre-framework DBs may already carry some of these columns (the retired
      // ad-hoc ensure block added them on its own schedule) — every ALTER is
      // individually guarded so a partial legacy state upgrades cleanly.
      for (const c of ['user_id', 'title', 'deleted_at', 'category_id']) {
        if (!columnExists(db, 'diagnostic_runs', c)) {
          db.exec(`ALTER TABLE diagnostic_runs ADD COLUMN ${c} TEXT`);
        }
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS run_categories (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now')),
          UNIQUE(user_id, name)
        );

        -- External task registry (2026-10-22): the task_id -> run_id binding must
        -- survive a backend restart (it used to live only in a process Map).
        CREATE TABLE IF NOT EXISTS external_tasks (
          task_id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          intent TEXT,
          harness TEXT,
          scene TEXT,
          objective TEXT,
          status TEXT DEFAULT 'accepted',
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_external_tasks_run ON external_tasks(run_id);
        CREATE INDEX IF NOT EXISTS idx_external_tasks_created ON external_tasks(created_at);

        -- Analysis results library (2026-10-25): one row per COMPLETED analysis,
        -- result_id = run_id (single key). Derived fields (summary/summary_json/
        -- metadata/score/verdict/intent/scene/harness/user_id) are refreshed by the
        -- completion hook + startup backfill; description/tags are user-editable via
        -- PATCH. title / category / soft-delete are NOT mirrored here — reads JOIN
        -- diagnostic_runs so the run row stays the single source of truth.
        CREATE TABLE IF NOT EXISTS analysis_results (
          result_id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL UNIQUE,
          description TEXT,
          summary TEXT DEFAULT '',
          summary_json TEXT,
          tags TEXT DEFAULT '[]',
          metadata TEXT,
          intent TEXT NOT NULL,
          scene_name TEXT,
          harness TEXT,
          score REAL,
          verdict TEXT,
          user_id TEXT,
          created_at TEXT,
          updated_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_results_intent ON analysis_results(intent);
        CREATE INDEX IF NOT EXISTS idx_results_user ON analysis_results(user_id);
        CREATE INDEX IF NOT EXISTS idx_results_created ON analysis_results(created_at);
      `);
    },
  },
  {
    version: 5,
    name: 'human-diagnosis-review',
    detect: (db) => tableExists(db, 'diagnosis_review_revisions'),
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS diagnosis_review_revisions (
          run_id TEXT NOT NULL REFERENCES diagnostic_runs(run_id) ON DELETE CASCADE,
          revision INTEGER NOT NULL CHECK (revision > 0),
          status TEXT NOT NULL CHECK (status IN ('unreviewed', 'confirmed', 'ineffective')),
          comment TEXT,
          takeaway TEXT,
          manual_summary TEXT,
          original_summary TEXT NOT NULL,
          reuse_enabled INTEGER NOT NULL CHECK (reuse_enabled IN (0, 1)),
          actor_id INTEGER NOT NULL,
          actor_username TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (run_id, revision)
        );
      `);
    },
  },
  {
    version: 6,
    name: 'review-completion-lineage',
    detect: (db) => columnExists(db, 'diagnosis_review_revisions', 'source_completed_at'),
    up: (db) => {
      if (!columnExists(db, 'diagnosis_review_revisions', 'source_completed_at')) {
        db.exec('ALTER TABLE diagnosis_review_revisions ADD COLUMN source_completed_at TEXT');
      }
    },
  },
  {
    version: 7,
    name: 'production-lines-and-run-knowledge-scope',
    detect: (db) => tableExists(db, 'production_lines')
      && tableExists(db, 'production_line_members') && tableExists(db, 'production_line_run_bindings')
      && ['line_id', 'knowledge_policy_json', 'dataset_refs_json'].every((c) => columnExists(db, 'diagnostic_runs', c)),
    up: (db) => {
      // Production-line identity is deliberately separate from display names and
      // aliases. Existing rows remain unbound: v7 never guesses a line from a
      // scene/name/path and never rewrites historical evidence.
      db.exec(`
        CREATE TABLE IF NOT EXISTS production_lines (
          line_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          aliases_json TEXT NOT NULL DEFAULT '[]',
          created_by_user_id INTEGER NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE RESTRICT
        );

        CREATE TABLE IF NOT EXISTS production_line_members (
          line_id TEXT NOT NULL,
          user_id INTEGER NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('read', 'run', 'manage')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (line_id, user_id),
          FOREIGN KEY (line_id) REFERENCES production_lines(line_id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS production_line_run_bindings (
          id INTEGER PRIMARY KEY,
          run_id TEXT NOT NULL,
          prior_line_id TEXT,
          line_id TEXT NOT NULL,
          actor_user_id INTEGER NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_production_lines_created_by
          ON production_lines(created_by_user_id);
        CREATE INDEX IF NOT EXISTS idx_production_line_members_user
          ON production_line_members(user_id, line_id);
      `);

      if (!columnExists(db, 'diagnostic_runs', 'line_id')) {
        db.exec(`ALTER TABLE diagnostic_runs ADD COLUMN line_id TEXT REFERENCES production_lines(line_id) ON DELETE SET NULL`);
      }
      if (!columnExists(db, 'diagnostic_runs', 'knowledge_policy_json')) {
        db.exec('ALTER TABLE diagnostic_runs ADD COLUMN knowledge_policy_json TEXT');
      }
      if (!columnExists(db, 'diagnostic_runs', 'dataset_refs_json')) {
        db.exec('ALTER TABLE diagnostic_runs ADD COLUMN dataset_refs_json TEXT');
      }
      db.exec(`CREATE INDEX IF NOT EXISTS idx_diagnostic_runs_line_id ON diagnostic_runs(line_id)`);
    },
  },
  {
    version: 8,
    name: 'versioned-knowledge-publication',
    detect: (db) => ['knowledge_assets', 'knowledge_asset_versions', 'knowledge_asset_grants', 'knowledge_publication_audit']
      .every((t) => tableExists(db, t)),
    up: migrateKnowledgePublication,
  },
  {
    version: 9,
    name: 'scoped-knowledge-retrieval-and-completion-lineage',
    detect: (db) => tableExists(db, 'knowledge_retrieval_refs') && tableExists(db, 'knowledge_observation_fts')
      && columnExists(db, 'diagnostic_runs', 'completion_revision')
      && columnExists(db, 'diagnosis_review_revisions', 'source_completion_revision'),
    up: migrateKnowledgeRetrieval,
  },
  {
    // Agent-authored memory/experience proposals. They are deliberately NOT a
    // retrieval source: a human must approve one, which writes a normal
    // diagnosis_review_revisions row (confirmed + reuse_enabled), so
    // memory_search returns it as a human-confirmed local_review. Line-scoped
    // by line_id; every state change is audited.
    version: 10,
    name: 'agent-memory-proposals',
    detect: (db) => tableExists(db, 'memory_proposals') && tableExists(db, 'memory_proposal_audit'),
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS memory_proposals (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          proposal_id TEXT NOT NULL UNIQUE,
          line_id TEXT NOT NULL,
          run_id TEXT NOT NULL,
          owner_user_id INTEGER,
          kind TEXT NOT NULL DEFAULT 'observation',
          subject TEXT NOT NULL,
          detail TEXT NOT NULL,
          evidence_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          reviewed_by INTEGER,
          reviewed_at TEXT,
          review_comment TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_memory_proposals_line_status
          ON memory_proposals(line_id, status);
        CREATE INDEX IF NOT EXISTS idx_memory_proposals_run
          ON memory_proposals(run_id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_proposals_run_subject
          ON memory_proposals(run_id, subject);

        CREATE TABLE IF NOT EXISTS memory_proposal_audit (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          proposal_id TEXT NOT NULL,
          action TEXT NOT NULL,
          actor_id INTEGER,
          actor_username TEXT,
          detail_json TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_memory_proposal_audit_proposal
          ON memory_proposal_audit(proposal_id);
      `);
    },
  },
  {
    // Per-line online schedules. The worker claims due rows with a lease; the
    // run itself goes through the exact same createDiagnosisRun/trigger path as
    // a console/API run. Runs are owned by the schedule owner (data-folder
    // ownership checks stay intact).
    version: 11,
    name: 'line-data-schedules',
    detect: (db) => tableExists(db, 'data_schedules') && tableExists(db, 'data_schedule_runs'),
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS data_schedules (
          schedule_id TEXT PRIMARY KEY NOT NULL,
          line_id TEXT NOT NULL,
          source_id TEXT NOT NULL,
          intent TEXT NOT NULL,
          harness TEXT NOT NULL,
          cadence_seconds INTEGER NOT NULL CHECK (cadence_seconds >= 30),
          params_json TEXT NOT NULL DEFAULT '{}',
          knowledge_policy_json TEXT NOT NULL,
          question TEXT,
          report_language TEXT NOT NULL DEFAULT 'zh',
          timeout_minutes INTEGER,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
          next_run_at TEXT,
          lease_until TEXT,
          last_run_id TEXT,
          last_status TEXT,
          last_error TEXT,
          owner_user_id INTEGER NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_schedules_due
          ON data_schedules(enabled, next_run_at);
        CREATE INDEX IF NOT EXISTS idx_schedules_line
          ON data_schedules(line_id, created_at);

        CREATE TABLE IF NOT EXISTS data_schedule_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          schedule_id TEXT NOT NULL,
          run_id TEXT,
          status TEXT NOT NULL,
          started_at TEXT NOT NULL DEFAULT (datetime('now')),
          finished_at TEXT,
          error TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_schedule_runs_schedule
          ON data_schedule_runs(schedule_id, id);
      `);
    },
  },
  {
    // Line-level knowledge grants: a published version may be granted to a
    // whole production line (its members gain the right) without exposing it
    // in the public catalog. Copy provenance lives in the copied draft's
    // summary/audit; grants here are the shared-partition access surface.
    version: 12,
    name: 'knowledge-line-grants',
    detect: (db) => tableExists(db, 'knowledge_asset_line_grants'),
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS knowledge_asset_line_grants (
          asset_id TEXT NOT NULL,
          version INTEGER NOT NULL,
          line_id TEXT NOT NULL,
          right TEXT NOT NULL CHECK (right IN ('read', 'reuse', 'download', 'analyze')),
          granted_by_user_id INTEGER NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (asset_id, version, line_id, right),
          FOREIGN KEY (asset_id, version) REFERENCES knowledge_asset_versions(asset_id, version)
        );
        CREATE INDEX IF NOT EXISTS idx_knowledge_line_grants_line
          ON knowledge_asset_line_grants(line_id);
      `);
    },
  },
  {
    // Ontology scene → line ownership: the store fallback (loadOntologyForRun)
    // only resolves scenes owned by the run's line (or unowned legacy scenes).
    // v13 (not folded into v12) because v12 already shipped to live DBs.
    version: 13,
    name: 'ontology-scene-line-ownership',
    detect: (db) => tableExists(db, 'ontology_scene_lines'),
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ontology_scene_lines (
          scene_key TEXT PRIMARY KEY,
          line_id TEXT NOT NULL,
          registered_by_user_id INTEGER NOT NULL,
          source TEXT NOT NULL DEFAULT 'manual',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_ontology_scene_lines_line
          ON ontology_scene_lines(line_id);
      `);
    },
  },
  {
    // Incremental pull watermarks (watchdog plan PR1): per (source, line), the
    // max timestamp of the last SUCCESSFULLY staged window. A failed pull never
    // advances it. Numbering note: the watchdog plan draft labelled this v15,
    // but PR1 ships first, so the table claims v14 and later watchdog tables
    // shift up accordingly (append-only discipline — never renumber shipped).
    version: 14,
    name: 'source-watermarks',
    detect: (db) => tableExists(db, 'source_watermarks'),
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS source_watermarks (
          id INTEGER PRIMARY KEY,
          source_id TEXT NOT NULL,
          line_id TEXT NOT NULL,
          last_ts TEXT,
          last_sha256 TEXT,
          updated_at TEXT,
          UNIQUE(source_id, line_id)
        );
      `);
    },
  },
  {
    // Watch policies (watchdog plan PR2): one per production line — cadence,
    // user-authored task brief, overrides/quiet hours/escalation, session
    // digest budgets. `data_schedules.kind` distinguishes watchdog schedules
    // from the existing pull_analyze rows (default keeps old rows valid).
    // Numbering note: plan draft called this v14; PR1 claimed v14, so +1.
    version: 15,
    name: 'watch-policies',
    detect: (db) => tableExists(db, 'watch_policies'),
    up: (db) => {
      db.exec(`
        ALTER TABLE data_schedules ADD COLUMN kind TEXT NOT NULL DEFAULT 'pull_analyze';
        CREATE TABLE IF NOT EXISTS watch_policies (
          line_id TEXT PRIMARY KEY,
          source_id TEXT,
          harness TEXT,
          enabled INTEGER NOT NULL DEFAULT 0,
          cadence_minutes INTEGER NOT NULL DEFAULT 15,
          window_rows INTEGER NOT NULL DEFAULT 240,
          task_brief TEXT NOT NULL,
          threshold_overrides_json TEXT,
          route_overrides_json TEXT,
          quiet_hours_json TEXT,
          escalation_json TEXT,
          auto_resolve_windows INTEGER NOT NULL DEFAULT 3,
          session_digest_max_chars INTEGER NOT NULL DEFAULT 1600,
          session_tail_entries INTEGER NOT NULL DEFAULT 8,
          notify_channel_id TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_by INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_data_schedules_kind ON data_schedules(kind);
      `);
    },
  },
  {
    // Watch session (watchdog plan PR4): one append-only operations log per
    // production line. Entries are machine-written (cycle/dispatch/incident/
    // system/compaction); `content_json` carries the full structured record,
    // `content_text` its human rendering, `digest_snapshot` the compaction
    // digest that was in force when the entry was written (replay support).
    version: 16,
    name: 'watch-session-entries',
    detect: (db) => tableExists(db, 'watch_session_entries'),
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS watch_session_entries (
          id INTEGER PRIMARY KEY,
          line_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('cycle','dispatch','incident','system','compaction')),
          refs_json TEXT NOT NULL DEFAULT '{}',
          title TEXT NOT NULL,
          content_json TEXT NOT NULL,
          content_text TEXT NOT NULL,
          digest_snapshot TEXT,
          created_at TEXT NOT NULL,
          UNIQUE(line_id, seq)
        );
        CREATE INDEX IF NOT EXISTS idx_watch_session_line_seq
          ON watch_session_entries(line_id, seq DESC);
      `);
    },
  },
  {
    // Dispatch decisions + incidents (watchdog plan PR5). An incident is the
    // durable identity of one alert signature on one line; decisions are the
    // auditable routing outcomes (including every suppressed reason).
    version: 17,
    name: 'watch-incidents-decisions',
    detect: (db) => tableExists(db, 'incidents') && tableExists(db, 'dispatch_decisions'),
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS incidents (
          incident_id TEXT PRIMARY KEY,
          line_id TEXT NOT NULL,
          signature TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('open','analyzing','advised','resolved','auto_resolved','closed')),
          first_seen_at TEXT NOT NULL,
          last_seen_at TEXT NOT NULL,
          windows_detected INTEGER NOT NULL DEFAULT 1,
          windows_clear INTEGER NOT NULL DEFAULT 0,
          severity_peak TEXT NOT NULL,
          title TEXT NOT NULL,
          payload_json TEXT,
          resolved_by TEXT,
          reopen_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_incidents_line_status ON incidents(line_id, status);
        CREATE INDEX IF NOT EXISTS idx_incidents_signature ON incidents(signature);
        CREATE TABLE IF NOT EXISTS dispatch_decisions (
          decision_id TEXT PRIMARY KEY,
          incident_id TEXT NOT NULL,
          run_id TEXT NOT NULL,
          line_id TEXT NOT NULL,
          intent TEXT NOT NULL,
          harness TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('pending','dispatching','dispatched','skipped','failed','suppressed')),
          reason TEXT NOT NULL,
          match_trace_json TEXT NOT NULL,
          window_end TEXT NOT NULL,
          idempotency_key TEXT NOT NULL UNIQUE,
          dispatched_run_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_decisions_incident ON dispatch_decisions(incident_id);
        CREATE INDEX IF NOT EXISTS idx_decisions_line_status ON dispatch_decisions(line_id, status);
      `);
    },
  },
  {
    // Notification channels (watchdog plan PR9): outbound webhooks for
    // incident/dispatch/watch events. HMAC-signed; per-line or global.
    version: 18,
    name: 'notify-channels',
    detect: (db) => tableExists(db, 'notify_channels'),
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS notify_channels (
          id TEXT PRIMARY KEY,
          line_id TEXT,
          kind TEXT NOT NULL DEFAULT 'webhook',
          url TEXT NOT NULL,
          secret TEXT NOT NULL,
          events_json TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          created_by INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_notify_channels_line ON notify_channels(line_id);
      `);
    },
  },
  {
    // R34-18: line-scoped API tool registry + call audit.
    //
    // Historical-drift backfill: the live diagnostic.db already carried these
    // two tables (80 call rows / 7 tool rows) but they were never recorded in
    // the MIGRATIONS list. Columns/types/constraints below were transcribed
    // from the legacy DB via `PRAGMA table_info`; every statement is guarded
    // (`CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`) so a legacy
    // DB is a no-op and existing rows are never cleared or overwritten.
    version: 19,
    name: 'line-api-tools-and-calls',
    detect: (db) => tableExists(db, 'line_api_tools') && tableExists(db, 'line_api_calls'),
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS line_api_tools (
          tool_id TEXT PRIMARY KEY,
          line_id TEXT NOT NULL,
          name TEXT NOT NULL,
          description TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
          contract_json TEXT NOT NULL,
          contract_fp TEXT,
          created_by INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_line_api_tools_line ON line_api_tools(line_id, enabled);

        CREATE TABLE IF NOT EXISTS line_api_calls (
          call_id TEXT PRIMARY KEY,
          tool_id TEXT NOT NULL,
          line_id TEXT NOT NULL,
          purpose TEXT NOT NULL,
          run_id TEXT,
          actor_user_id INTEGER,
          params_json TEXT NOT NULL,
          ok INTEGER NOT NULL CHECK (ok IN (0,1)),
          code TEXT,
          http_status INTEGER,
          duration_ms INTEGER,
          bytes INTEGER,
          rows INTEGER,
          data_path TEXT,
          sha256 TEXT,
          error_message TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_line_api_calls_tool ON line_api_calls(tool_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_line_api_calls_line ON line_api_calls(line_id, created_at);
      `);
    },
  },
  {
    version: 20,
    name: 'version-registry',
    detect: (db) => tableExists(db, 'system_versions'),
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS system_versions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          version TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          created_by INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);
      // First recorded release of the version business itself.
      db.prepare(
        "INSERT OR IGNORE INTO system_versions(version, title, description) VALUES ('4.3.0', ?, ?)",
      ).run(
        '连接测试台与版本登记',
        '产线 API 连接测试台（自动预检、真实调用、取证信封、凭证全程脱敏）与"用于诊断/正式拉取"业务衔接；provider 配额失败保留根因；稳定性协议新增必做的历史对照步骤；本版本登记业务上线。',
      );
    },
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS.reduce((max, m) => Math.max(max, m.version), 0);

// ─── schema_version table ───────────────────────────────────────────────────

const SCHEMA_VERSION_DDL = `
  CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (version)
  )
`;

export function ensureSchemaVersionTable(db) {
  db.exec(SCHEMA_VERSION_DDL);
}

/** Highest applied version, or 0 for a DB without a schema_version row. */
export function getSchemaVersion(db) {
  if (!tableExists(db, 'schema_version')) return 0;
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get();
  return Number(row?.v || 0);
}

export function listAppliedMigrations(db) {
  if (!tableExists(db, 'schema_version')) return [];
  return db.prepare('SELECT version, name, applied_at FROM schema_version ORDER BY version ASC').all();
}

/**
 * Highest CONTIGUOUS version whose effects are already present on a DB that
 * has no schema_version rows. 0 = empty/new DB (all migrations pending).
 */
export function detectLegacyVersion(db, migrations = MIGRATIONS) {
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  let detected = 0;
  for (const m of ordered) {
    let applied = false;
    try {
      applied = typeof m.detect === 'function' ? m.detect(db) === true : false;
    } catch {
      applied = false;
    }
    if (!applied) break;
    detected = m.version;
  }
  return detected;
}

// ─── Runner ─────────────────────────────────────────────────────────────────

/**
 * Apply every pending migration in order, each in its own BEGIN IMMEDIATE
 * transaction, stamping `schema_version` as it goes.
 *
 * @returns {{fromVersion:number,toVersion:number,applied:number[],legacyStamped:boolean,latestVersion:number}}
 */
export function runMigrations(db, { migrations = MIGRATIONS, log = logger } = {}) {
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  const latestVersion = ordered.reduce((max, m) => Math.max(max, m.version), 0);

  ensureSchemaVersionTable(db);

  let current = getSchemaVersion(db);
  let legacyStamped = false;

  if (current === 0) {
    const detected = detectLegacyVersion(db, ordered);
    if (detected > 0) {
      db.prepare('INSERT OR IGNORE INTO schema_version (version, name) VALUES (?, ?)')
        .run(detected, 'legacy-stamp');
      current = detected;
      legacyStamped = true;
      log?.info?.(`Legacy database detected — stamped at schema v${detected} (pre-framework DB)`, { context: 'DB' });
    }
  }

  const fromVersion = current;
  const applied = [];
  const stamp = db.prepare('INSERT INTO schema_version (version, name) VALUES (@version, @name)');

  for (const migration of ordered) {
    if (migration.version <= current) continue;
    const run = db.transaction(() => {
      migration.up(db);
      stamp.run({ version: migration.version, name: migration.name });
    });
    run.immediate();
    applied.push(migration.version);
    log?.info?.(`Migration v${migration.version} (${migration.name}) applied`, { context: 'DB' });
  }

  return {
    fromVersion,
    toVersion: getSchemaVersion(db),
    applied,
    legacyStamped,
    latestVersion,
  };
}
