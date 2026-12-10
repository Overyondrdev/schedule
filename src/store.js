// Reading the schedule out of D1, keeping the computed plan current, and committing changes with their history.
//
// The plan: the engine (public/js/engine.js, the same module the browser runs) is run after every change and the
// result is stored in plan_cache with the data revision it belongs to. A read whose cached plan is older than the
// data's revision (e.g. after a seed was imported with SQL) recomputes and stores it. So the plan is never stale.
//
// commit(): the change's statements, the revision bump and its history row go in ONE batch (all or nothing). The dates
// the change moved are then worked out (plan before vs after) and added to that history row.
import { calendarFor, computePlan, diffPlans } from '../public/js/engine.js';
import { modelFrom } from './importer.js';
import { nowIso, parseJson, quietly } from './util.js';

const num = (v) => (v == null ? null : Number(v));

export function taskFromRow(r, deps = []) {
  const effort = r.effort_r1 == null && r.effort_r2 == null && r.effort_final == null ? null
    : { round1: num(r.effort_r1) || 0, round2: num(r.effort_r2) || 0, final: num(r.effort_final) || 0 };
  return {
    id: r.id, name: r.name, owner: r.owner, kind: r.kind, section: r.section, note: r.note || '', effort,
    priority: num(r.priority), earliest_start: r.earliest_start || null, requested_date: r.requested_date || null,
    high_end_extra_days: num(r.high_end_extra_days), review_every_days: num(r.review_every_days),
    in_progress: r.current_phase ? { current_phase: r.current_phase, ready_from: r.ready_from } : null,
    feedback_history: parseJson(r.feedback_history, []),
    depends_on: deps.filter((d) => d.task_id === r.id).map((d) => ({ task: d.depends_on, type: d.type })),
    fixed: r.fixed_start ? { start: r.fixed_start, days: num(r.fixed_days) || 0 } : null,
    segments: parseJson(r.segments, []), feedback_days: parseJson(r.feedback_days, []), final: r.final || null, label: r.label || null,
    done_segments: parseJson(r.done_segments, []), final_link: r.final_link || null, sort: r.sort,
    created_at: r.created_at, updated_at: r.updated_at, archived_at: r.archived_at || null,
  };
}

const SETTINGS_DEFAULTS = { title: 'Brand asset delivery schedule', as_of: null, timezone: null, holidays: [], flagged: [], revision: 0 };

export async function loadSettings(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all();
  const out = { ...SETTINGS_DEFAULTS };
  for (const r of results) out[r.key] = parseJson(r.value, r.value);
  out.revision = Number(out.revision) || 0;
  return out;
}

/** Everything the app shows, in one go (the data is small: tens of rows). */
export async function loadAll(env, { archived = false } = {}) {
  const q = (sql) => env.DB.prepare(sql);
  const [people, sections, tasks, deps, actuals, files, milestones, v2, openItems] = await env.DB.batch([
    q('SELECT * FROM people ORDER BY sort, id'),
    q('SELECT * FROM sections ORDER BY sort, key'),
    q(`SELECT * FROM tasks ${archived ? '' : 'WHERE archived_at IS NULL'} ORDER BY sort, id`),
    q('SELECT task_id, depends_on, type FROM deps'),
    q("SELECT * FROM actuals WHERE status IN ('confirmed', 'proposed') ORDER BY date, at"),
    q('SELECT id, task_id, name, type, size, by_email, at FROM files ORDER BY at'),
    q('SELECT * FROM milestones WHERE archived_at IS NULL ORDER BY date, sort'),
    q('SELECT * FROM v2_phases WHERE archived_at IS NULL ORDER BY sort, start'),
    q('SELECT * FROM open_items ORDER BY sort, id'),
  ]);
  const settings = await loadSettings(env);
  return {
    settings,
    people: people.results.map((p) => ({ ...p, capacity: Number(p.capacity), start_is_estimate: !!p.start_is_estimate })),
    sections: sections.results,
    tasks: tasks.results.map((r) => taskFromRow(r, deps.results)),
    actuals: actuals.results,
    files: files.results,
    milestones: milestones.results.map((m) => ({ ...m, soft: !!m.soft })),
    v2: v2.results,
    open_items: openItems.results,
  };
}

export const planOf = (data) => computePlan(modelFrom(data));

let memo = null; // { revision, plan } for this isolate
export function resetPlanCache() { memo = null; }

async function storePlan(env, revision, plan) {
  await env.DB.prepare(`INSERT INTO plan_cache (id, revision, computed_at, plan) VALUES (1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, computed_at = excluded.computed_at, plan = excluded.plan
    WHERE plan_cache.revision <= excluded.revision`).bind(revision, nowIso(), JSON.stringify(plan)).run();
}

/** The current plan (from memory, the stored plan, or computed now when the data has moved on). */
export async function currentPlan(env, data = null) {
  const revision = data ? data.settings.revision : (await loadSettings(env)).revision;
  if (memo && memo.revision === revision) return memo;
  const row = await env.DB.prepare('SELECT revision, plan FROM plan_cache WHERE id = 1').first();
  if (row && Number(row.revision) === revision) {
    memo = { revision, plan: JSON.parse(row.plan) };
    return memo;
  }
  const d = data || (await loadAll(env));
  const plan = planOf(d);
  await quietly('store plan', () => storePlan(env, revision, plan));
  memo = { revision, plan };
  return memo;
}

export const bumpRevision = (env) => env.DB.prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('revision', '1', ?)
  ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT), updated_at = excluded.updated_at`).bind(nowIso());

/**
 * Apply a change and record it. `statements`: D1 statements. `entry`: { action, summary, target_type, target_id,
 * changes, scope }. `plan`: false for changes that can't move dates (access, comments are not committed here).
 * Returns { history_id, moves, revision, plan }.
 */
export async function commit(env, actor, statements, entry, { plan: affectsPlan = true } = {}) {
  const before = affectsPlan ? (await currentPlan(env)).plan : null;
  const history = env.DB.prepare(`INSERT INTO history (at, actor, action, scope, target_type, target_id, summary, changes, moves)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]') RETURNING id`).bind(nowIso(), actor, entry.action, entry.scope || 'plan', entry.target_type || null,
    entry.target_id == null ? null : String(entry.target_id), String(entry.summary).slice(0, 500), JSON.stringify(entry.changes || []));
  const results = await env.DB.batch([...statements, ...(affectsPlan ? [bumpRevision(env)] : []), history]);
  const last = results[results.length - 1];
  const history_id = last && last.results && last.results[0] ? last.results[0].id : null;
  if (!affectsPlan) return { history_id, moves: [] };
  resetPlanCache();
  const data = await loadAll(env);
  const after = planOf(data);
  await storePlan(env, data.settings.revision, after);
  memo = { revision: data.settings.revision, plan: after };
  const moves = diffPlans(before, after, calendarFor(modelFrom(data)));
  if (moves.length && history_id != null) {
    await quietly('history moves', () => env.DB.prepare('UPDATE history SET moves = ? WHERE id = ?').bind(JSON.stringify(moves), history_id).run());
  }
  return { history_id, moves, revision: data.settings.revision, plan: after };
}

/** A history entry for something that moves no dates (access changes, imports of nothing new). */
export async function record(env, actor, entry) {
  return quietly('history', async () => (await env.DB.prepare(`INSERT INTO history (at, actor, action, scope, target_type, target_id, summary, changes, moves)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]') RETURNING id`).bind(nowIso(), actor, entry.action, entry.scope || 'plan', entry.target_type || null,
    entry.target_id == null ? null : String(entry.target_id), String(entry.summary).slice(0, 500), JSON.stringify(entry.changes || [])).first()).id);
}

// ---------------------------------------------------------------- import (idempotent)
const J = (v) => JSON.stringify(v ?? []);

/** INSERT OR IGNORE statements for the records from src/importer.js: re-importing never overwrites edits. */
export function importStatements(env, records, by) {
  const now = nowIso();
  const p = (sql, ...args) => env.DB.prepare(sql).bind(...args);
  const out = [];
  const s = records.settings;
  for (const [k, v] of Object.entries({ title: s.title, as_of: s.as_of, timezone: s.timezone, holidays: s.holidays, flagged: s.flagged })) {
    out.push(p('INSERT OR IGNORE INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)', k, JSON.stringify(v), by, now));
  }
  for (const x of records.people) {
    out.push(p('INSERT OR IGNORE INTO people (id, name, role_label, start, start_is_estimate, capacity, plan_from, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      x.id, x.name, x.role_label, x.start, x.start_is_estimate ? 1 : 0, x.capacity, x.plan_from, x.sort));
  }
  for (const x of records.sections) out.push(p('INSERT OR IGNORE INTO sections (key, title, sort) VALUES (?, ?, ?)', x.key, x.title, x.sort));
  for (const t of records.tasks) {
    out.push(p(`INSERT OR IGNORE INTO tasks (id, name, owner, kind, section, note, effort_r1, effort_r2, effort_final, priority, earliest_start,
      requested_date, high_end_extra_days, review_every_days, current_phase, ready_from, feedback_history, fixed_start, fixed_days, segments,
      feedback_days, final, label, done_segments, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    t.id, t.name, t.owner, t.kind, t.section, t.note, t.effort ? t.effort.round1 : null, t.effort ? t.effort.round2 : null, t.effort ? t.effort.final : null,
    t.priority, t.earliest_start, t.requested_date, t.high_end_extra_days, t.review_every_days,
    t.in_progress ? t.in_progress.current_phase : null, t.in_progress ? t.in_progress.ready_from : null, J(t.feedback_history),
    t.fixed ? t.fixed.start : null, t.fixed ? t.fixed.days : null, J(t.segments), J(t.feedback_days), t.final || null, t.label || null,
    J(t.done_segments), t.sort, now, now));
    for (const d of t.depends_on) out.push(p('INSERT OR IGNORE INTO deps (task_id, depends_on, type) VALUES (?, ?, ?)', t.id, d.task, d.type));
  }
  for (const m of records.milestones) out.push(p('INSERT OR IGNORE INTO milestones (id, date, end, name, soft, sort) VALUES (?, ?, ?, ?, ?, ?)', m.id, m.date, m.end, m.name, m.soft, m.sort));
  for (const v of records.v2) {
    out.push(p('INSERT OR IGNORE INTO v2_phases (id, phase, owner, start, end, high_end, date, reviews, note, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      v.id, v.phase, v.owner, v.start, v.end, v.high_end, v.date, v.reviews, v.note, v.sort));
  }
  for (const o of records.open_items) out.push(p('INSERT OR IGNORE INTO open_items (id, title, body, sort) VALUES (?, ?, ?, ?)', o.id, o.title, o.body, o.sort));
  return out;
}
