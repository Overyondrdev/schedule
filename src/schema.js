// D1 schema for the Yondr Brand Schedule (its OWN database `yondr-schedule`, binding DB). Applied idempotently when the
// database is older than this code (SCHEMA_VERSION): the first request of each isolate reads one row (schema_meta)
// instead of running the whole DDL (the platform's pattern, handbook 06). Every change is ADDITIVE and IDEMPOTENT
// (`IF NOT EXISTS`; new nullable columns via ADDED_COLUMNS). Never drop, rename or rewrite. Nothing is hard-deleted:
// tasks are archived (archived_at), comments removed (removed_at), members removed (removed_at), invites and guest
// devices revoked (revoked_at). The one exception: rate-limit rows older than a day (signin_requests).
import { sleep } from './util.js';

// Bump whenever SCHEMA or ADDED_COLUMNS change (test/schema.test.js fails until you do). It only ever goes up.
import { TOUR_TABLE } from './tour.js';
export const SCHEMA_VERSION = 4; // 4: tour_progress (13 Dec 2026)

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  // Settings (JSON values): title, as_of, timezone, holidays, flagged, revision (bumped by every change to the plan).
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL)`,

  // Who may open the schedule (besides OWNER_EMAILS, who are always Editors): contributor (proposes deliveries on
  // their own lane) | viewer. Both comment. kind: staff (Yondr Google sign-in) | guest (invite link, see src/guest.js).
  `CREATE TABLE IF NOT EXISTS members (
    email TEXT PRIMARY KEY,
    name TEXT,
    role TEXT NOT NULL DEFAULT 'viewer',
    lane TEXT,
    kind TEXT NOT NULL DEFAULT 'staff',
    added_by TEXT NOT NULL,
    added_at TEXT NOT NULL,
    removed_at TEXT,
    removed_by TEXT,
    last_seen_at TEXT
  )`,

  // People with a lane on the timeline (not the same as members: the Sr. Brand Designer has a lane before they exist).
  `CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role_label TEXT NOT NULL DEFAULT '',
    start TEXT,
    start_is_estimate INTEGER NOT NULL DEFAULT 0,
    capacity REAL NOT NULL DEFAULT 1,
    plan_from TEXT,
    sort INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS sections (key TEXT PRIMARY KEY, title TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0)`,

  // Every row on the timeline. kind: asset (auto-scheduled) | manual | window | external | onboarding.
  `CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'asset',
    section TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    effort_r1 REAL,
    effort_r2 REAL,
    effort_final REAL,
    priority INTEGER,
    earliest_start TEXT,
    requested_date TEXT,
    high_end_extra_days REAL,
    review_every_days INTEGER,
    current_phase TEXT,
    ready_from TEXT,
    feedback_history TEXT NOT NULL DEFAULT '[]',
    fixed_start TEXT,
    fixed_days REAL,
    segments TEXT NOT NULL DEFAULT '[]',
    feedback_days TEXT NOT NULL DEFAULT '[]',
    final TEXT,
    label TEXT,
    done_segments TEXT NOT NULL DEFAULT '[]',
    final_link TEXT,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT
  )`,
  // after_final | after_round2_started. A link table: rows are replaced when the Editor changes a task's dependencies.
  `CREATE TABLE IF NOT EXISTS deps (task_id TEXT NOT NULL, depends_on TEXT NOT NULL, type TEXT NOT NULL, PRIMARY KEY (task_id, depends_on))`,

  // What really happened. phase: round1 | round2 | final. event: delivered | feedback_received | feedback_late.
  // status: confirmed (counts for the plan) | proposed (a designer's "delivered", waiting for the Editor) | declined.
  `CREATE TABLE IF NOT EXISTS actuals (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    phase TEXT NOT NULL,
    event TEXT NOT NULL,
    date TEXT NOT NULL,
    link TEXT,
    file_id TEXT,
    note TEXT,
    status TEXT NOT NULL DEFAULT 'confirmed',
    by_email TEXT NOT NULL,
    at TEXT NOT NULL,
    decided_by TEXT,
    decided_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS actuals_task ON actuals(task_id, status)`,

  // Files attached to a round (private R2 bucket FILES; never deleted).
  `CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, r2_key TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
    size INTEGER NOT NULL, by_email TEXT NOT NULL, at TEXT NOT NULL)`,

  `CREATE TABLE IF NOT EXISTS milestones (id TEXT PRIMARY KEY, date TEXT NOT NULL, end TEXT, name TEXT NOT NULL, soft INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0, archived_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS v2_phases (id TEXT PRIMARY KEY, phase TEXT NOT NULL, owner TEXT, start TEXT, end TEXT, high_end TEXT, date TEXT,
    reviews INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', sort INTEGER NOT NULL DEFAULT 0, archived_at TEXT)`,
  // The handoff's "open items to confirm". No longer shown (owner, 11 Dec 2026: "day 1, everything is up for debate"); kept, never dropped.
  `CREATE TABLE IF NOT EXISTS open_items (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', sort INTEGER NOT NULL DEFAULT 0,
    resolved_at TEXT, resolved_by TEXT, resolution TEXT)`,

  // The plan the engine computed for a revision (one row; recomputed on every write, and on read if it is stale).
  `CREATE TABLE IF NOT EXISTS plan_cache (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, computed_at TEXT NOT NULL, plan TEXT NOT NULL)`,

  // Every change: who, what, when, and the dates it moved. scope: plan (everyone sees it) | access (Editors only).
  `CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'plan',
    target_type TEXT,
    target_id TEXT,
    summary TEXT NOT NULL,
    changes TEXT NOT NULL DEFAULT '[]',
    moves TEXT NOT NULL DEFAULT '[]'
  )`,
  `CREATE INDEX IF NOT EXISTS history_target ON history(target_type, target_id)`,

  // Comments on a specific item: target_type task | milestone | v2 | open_item; part = round1 | feedback1 | round2 |
  // feedback2 | final (optional). One level of replies (parent_id). Resolving links to the change in history.
  `CREATE TABLE IF NOT EXISTS comments (
    id TEXT PRIMARY KEY,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    part TEXT,
    parent_id TEXT,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    mentions TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    edited_at TEXT,
    resolved_at TEXT,
    resolved_by TEXT,
    resolution_history_id INTEGER,
    removed_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS comments_target ON comments(target_type, target_id)`,
  `CREATE INDEX IF NOT EXISTS comments_parent ON comments(parent_id)`,

  // The in-app inbox (no email yet): mentions, replies, proposals, new guest devices.
  `CREATE TABLE IF NOT EXISTS inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    comment_id TEXT,
    actor TEXT,
    created_at TEXT NOT NULL,
    read_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS inbox_email ON inbox(email, read_at)`,

  // Guest sign-in (src/guest.js). Only SHA-256 hashes of links and device tokens are stored.
  // kind: personal (the Editor's link: no expiry, reusable, revocable) | email (emailed: one use, 15 minutes).
  `CREATE TABLE IF NOT EXISTS signin_links (hash TEXT PRIMARY KEY, email TEXT NOT NULL, kind TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
    expires_at TEXT, used_at TEXT, last_used_at TEXT, uses INTEGER NOT NULL DEFAULT 0, revoked_at TEXT, revoked_by TEXT)`,
  `CREATE INDEX IF NOT EXISTS signin_links_email ON signin_links(email, kind)`,
  // A device's rolling session: expires_at moves on with every visit (IDLE_DAYS); revoked by the Editor or sign-out.
  `CREATE TABLE IF NOT EXISTS guest_sessions (id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, email TEXT NOT NULL, invite_hash TEXT NOT NULL,
    device TEXT, via TEXT, created_at TEXT NOT NULL, last_seen_at TEXT, expires_at TEXT NOT NULL, revoked_at TEXT, revoked_by TEXT)`,
  `CREATE INDEX IF NOT EXISTS guest_sessions_email ON guest_sessions(email)`,
  // Rate limit of the email sign-in (hashed keys only; rows older than a day are cleared).
  `CREATE TABLE IF NOT EXISTS signin_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, key_hash TEXT NOT NULL, at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS signin_requests_key ON signin_requests(key_hash, at)`,

  // Move requests (owner, 12 Dec 2026): a move of an item that is in progress, made by someone other than the Editor,
  // waits here for the Editor. move: the move as sent ({ type, task, by | owner, order }); preview: the final dates it
  // would have moved when it was asked (the Editor sees it recalculated). status: pending | approved | declined |
  // withdrawn. Never deleted.
  `CREATE TABLE IF NOT EXISTS move_requests (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, move TEXT NOT NULL, summary TEXT NOT NULL,
    preview TEXT NOT NULL DEFAULT '[]', base_revision INTEGER NOT NULL, by_email TEXT NOT NULL, at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    decided_by TEXT, decided_at TEXT, note TEXT, history_id INTEGER)`,
  `CREATE INDEX IF NOT EXISTS move_requests_status ON move_requests(status, task_id)`,

  // Seeds already imported (sha-256 of the file), so importing twice is a no-op.
  `CREATE TABLE IF NOT EXISTS imports (hash TEXT PRIMARY KEY, by_email TEXT NOT NULL, at TEXT NOT NULL, summary TEXT NOT NULL)`,
  // The tour: which version each person has seen (src/tour.js, handbook 13 "Tours").
  TOUR_TABLE,
];

/** New nullable columns for existing tables: [table, column, type]. Added once, never removed. */
export const ADDED_COLUMNS = [
  // v2 (12 Dec 2026): a person's time off, JSON list of dates their lane plans no work (the engine's `time_off`).
  ['people', 'time_off', 'TEXT'],
  // v3 (12 Dec 2026): moving items in half-days (public/js/moves.js): an afternoon earliest start, and the "remaining
  // work starts no earlier than" half-day of an item the engine already has mid-way.
  ['tasks', 'earliest_start_half', 'INTEGER'],
  ['tasks', 'resume_from', 'TEXT'],
  ['tasks', 'resume_half', 'INTEGER'],
];

async function addMissingColumns(db) {
  if (!ADDED_COLUMNS.length) return;
  const tables = [...new Set(ADDED_COLUMNS.map(([t]) => t))];
  const infos = await db.batch(tables.map((t) => db.prepare(`PRAGMA table_info(${t})`)));
  const have = new Map(tables.map((t, i) => [t, new Set(((infos[i] && infos[i].results) || []).map((c) => c.name))]));
  for (const [table, col, type] of ADDED_COLUMNS) {
    if (have.get(table).has(col)) continue;
    try { await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`).run(); } catch (e) {
      if (!/duplicate column/i.test(String(e && e.message))) throw e;
    }
  }
}

const RECORD_VERSION = `INSERT INTO schema_meta (key, value, updated_at) VALUES ('schema_version', ?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  WHERE CAST(schema_meta.value AS INTEGER) < CAST(excluded.value AS INTEGER)`;

export async function applySchema(db, version = SCHEMA_VERSION) {
  await db.batch(SCHEMA.map((s) => db.prepare(s)));
  await addMissingColumns(db);
  await db.prepare(RECORD_VERSION).bind(String(version), new Date().toISOString()).run();
}

export async function storedVersion(db) {
  try {
    const row = await db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").first();
    const n = row ? parseInt(row.value, 10) : 0;
    return Number.isFinite(n) ? n : 0;
  } catch (e) {
    if (/no such table/i.test(String(e && e.message))) return 0;
    throw e;
  }
}

export async function upgradeIfNeeded(db, { version = SCHEMA_VERSION, tries = 3, wait = sleep } = {}) {
  let have;
  for (let i = 1; ; i++) {
    try { have = await storedVersion(db); break; } catch (e) { if (i >= tries) throw e; await wait(150 * i * i); }
  }
  if (have >= version) return { applied: false, version: have };
  for (let i = 1; ; i++) {
    try { await applySchema(db, version); break; } catch (e) { if (i >= tries) throw e; await wait(150 * i * i); }
  }
  return { applied: true, version };
}

// Remember only that the schema is done, never the promise: a promise made in one request can't be awaited by
// another once the first request ends (workerd: "This promise was created by a request that has since ended"), so
// a shared promise failed every request waiting on it whenever the first one was cancelled (17 Dec 2026).
let ready = false;
export async function ensureSchema(db) {
  if (ready) return;
  await upgradeIfNeeded(db);
  ready = true;
}
export function resetSchemaCache() { ready = false; }
