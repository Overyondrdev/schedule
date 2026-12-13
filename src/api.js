// The JSON API (/api/*). Every route needs a signed-in person with access (src/auth.js); roles are enforced here:
//   Editor (OWNER_EMAILS)  changes the schedule: tasks, priorities, actuals, people, calendar, milestones, V2, open
//                          items, members and guest links. Every change re-runs the engine (src/store.js commit()).
//   Contributor            on their own lane: proposes "delivered" (the Editor confirms with one click) and attaches a
//                          file or link to a round.
//   Viewer                 sees everything and comments.
// Moving items on the timeline (src/moves.js, owner 12 Dec 2026): everyone with access moves items that aren't in
// progress; an in-progress item is moved by the Editor (second confirmation) or by the Editor's approval of a request.
// Everyone comments (src/comments.js). History of access changes is for Editors only.
import { isIso, PHASES } from '../public/js/engine.js';
import { commentsRoute } from './comments.js';
import { bad, forbidden, HttpError, json, notFound, readJson } from './http.js';
import { seedToRecords } from './importer.js';
import { membersRoute, membersForUser } from './members.js';
import { notifyEditors, notifyPeople } from './inbox.js';
import { commit, currentPlan, importStatements, loadAll, record } from './store.js';
import { newId, nowIso, parseJson, sha256Hex, str } from './util.js';
import { today } from './clock.js';
import { uploadFile } from './files.js';
import { movesRoute, pendingMoves } from './moves.js';
import { tourGet, tourSave } from './tour.js';

const requireEditor = (user) => { if (!user.editor) throw forbidden(); };
const KINDS = new Set(['asset', 'manual', 'window', 'external', 'onboarding']);
const DEP_TYPES = new Set(['after_final', 'after_round2_started']);
const SEG_TYPES = new Set(['r1', 'r2', 'fin', 'done', 'ext', 'win', 'buf', 'onb', 'bg', 'rng']);
const EVENTS = new Set(['delivered', 'feedback_received', 'feedback_late', 'attachment']);
const ROUND_LABEL = { round1: 'Round 1', round2: 'Round 2', final: 'Final' };
const fmt = (iso) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '—');

function date(v, field, { required = false } = {}) {
  if (v == null || v === '') { if (required) throw bad(`${field} is required.`); return null; }
  if (!isIso(v)) throw bad(`${field} must be a date (YYYY-MM-DD).`);
  return v;
}
function halfDays(v, field, { max = 120 } = {}) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > max || Math.round(n * 2) !== n * 2) throw bad(`${field} must be 0–${max} days in half-day steps.`);
  return n;
}
function link(v) {
  const s = str(v, 1000);
  if (!s) return null;
  let u;
  try { u = new URL(s); } catch { throw bad('A link must be a full web address (https://…).'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw bad('A link must start with https://');
  return u.toString();
}
function segmentsOf(list) {
  if (!Array.isArray(list) || list.length > 60) throw bad('Segments must be a list (up to 60).');
  return list.map((s) => {
    const d = date(s.date || s.start, 'Segment start', { required: true });
    const off = Number(s.off ?? 0);
    if (off !== 0 && off !== 0.5) throw bad('A segment starts in the morning (0) or afternoon (0.5).');
    const len = halfDays(s.len ?? s.days, 'Segment length', { max: 260 });
    if (!len) throw bad('A segment needs a length.');
    if (!SEG_TYPES.has(s.type)) throw bad(`Unknown segment type ${s.type}.`);
    return { date: d, off, len, type: s.type };
  });
}
const dates = (list, field) => {
  if (!Array.isArray(list) || list.length > 40) throw bad(`${field} must be a list of dates.`);
  return [...new Set(list.map((d) => date(d, field, { required: true })))].sort();
};

/** Would these dependencies make a loop? */
function cycle(tasks, id, deps) {
  const map = new Map(tasks.map((t) => [t.id, (t.depends_on || []).map((d) => d.task)]));
  map.set(id, deps.map((d) => d.task));
  const seen = new Set();
  const visit = (n, path) => {
    if (path.has(n)) return true;
    if (seen.has(n)) return false;
    seen.add(n); path.add(n);
    for (const m of map.get(n) || []) if (visit(m, path)) return true;
    path.delete(n);
    return false;
  };
  return visit(id, new Set());
}

/** Column values from a task patch (validated). Returns { cols, deps (or undefined), changes }. */
function taskPatch(body, existing, data) {
  const cols = {};
  const changes = [];
  const set = (col, value, label, from) => {
    if (JSON.stringify(from ?? null) === JSON.stringify(value ?? null)) return;
    cols[col] = value; changes.push({ field: label, from: from ?? null, to: value ?? null });
  };
  const e = existing || {};
  if ('name' in body) { const v = str(body.name, 160); if (!v) throw bad('A name is required.'); set('name', v, 'Name', e.name); }
  if ('note' in body) set('note', str(body.note, 600), 'Note', e.note);
  if ('owner' in body) {
    const v = str(body.owner, 60);
    if (v !== 'external' && !data.people.some((p) => p.id === v)) throw bad('Unknown owner.');
    set('owner', v, 'Owner', e.owner);
  }
  if ('section' in body) {
    const v = str(body.section, 60);
    if (!data.sections.some((s) => s.key === v)) throw bad('Unknown section.');
    set('section', v, 'Section', e.section);
  }
  if ('kind' in body) {
    if (!KINDS.has(body.kind)) throw bad('Unknown kind.');
    set('kind', body.kind, 'Kind', e.kind);
  }
  if ('effort' in body) {
    const f = body.effort || {};
    const eff = e.effort || {};
    set('effort_r1', halfDays(f.round1, 'Round 1 effort'), 'Round 1 effort', eff.round1);
    set('effort_r2', halfDays(f.round2, 'Round 2 effort'), 'Round 2 effort', eff.round2);
    set('effort_final', halfDays(f.final, 'Final effort'), 'Final effort', eff.final);
  }
  if ('priority' in body) {
    const n = body.priority == null || body.priority === '' ? null : Number(body.priority);
    if (n != null && (!Number.isInteger(n) || n < 1 || n > 999)) throw bad('Priority is a whole number from 1.');
    set('priority', n, 'Priority', e.priority);
  }
  for (const [k, label] of [['earliest_start', 'Earliest start'], ['requested_date', 'Requested date'], ['final', 'Final date'], ['fixed_start', 'Start'], ['resume_from', 'Remaining work starts no earlier than']]) {
    if (k in body) set(k, date(body[k], label), label, k === 'fixed_start' ? e.fixed && e.fixed.start : e[k]);
  }
  // Half-days from moving items (public/js/moves.js): a date set in the form starts in the morning unless it says so.
  if ('earliest_start' in body) set('earliest_start_half', body.earliest_start && body.earliest_start_half ? 1 : 0, 'Earliest start in the afternoon', e.earliest_start_half ? 1 : 0);
  if ('resume_from' in body) set('resume_half', body.resume_from && body.resume_half ? 1 : 0, 'Resumes in the afternoon', e.resume_half ? 1 : 0);
  if ('fixed_days' in body) set('fixed_days', halfDays(body.fixed_days, 'Days', { max: 260 }), 'Days', e.fixed && e.fixed.days);
  if ('high_end_extra_days' in body) set('high_end_extra_days', halfDays(body.high_end_extra_days, 'High-end extra days', { max: 60 }), 'High-end extra days', e.high_end_extra_days);
  if ('review_every_days' in body) {
    const n = body.review_every_days == null || body.review_every_days === '' ? null : Number(body.review_every_days);
    if (n != null && (!Number.isInteger(n) || n < 1 || n > 30)) throw bad('Review cadence is every 1–30 working days.');
    set('review_every_days', n, 'Review cadence', e.review_every_days);
  }
  if ('label' in body) set('label', str(body.label, 120) || null, 'Label', e.label);
  if ('final_link' in body) set('final_link', link(body.final_link), 'Final link', e.final_link);
  if ('segments' in body) set('segments', JSON.stringify(segmentsOf(body.segments)), 'Bars', e.segments ? JSON.stringify(e.segments) : '[]');
  if ('feedback_days' in body) set('feedback_days', JSON.stringify(dates(body.feedback_days, 'Feedback days')), 'Feedback days', JSON.stringify(e.feedback_days || []));
  if ('in_progress' in body) {
    const ip = body.in_progress;
    if (ip && !PHASES.includes(ip.current_phase)) throw bad('Current phase must be round1, round2 or final.');
    set('current_phase', ip ? ip.current_phase : null, 'Current phase', e.in_progress && e.in_progress.current_phase);
    set('ready_from', ip ? date(ip.ready_from, 'Ready from', { required: true }) : null, 'Ready from', e.in_progress && e.in_progress.ready_from);
  }
  let deps;
  if ('depends_on' in body) {
    if (!Array.isArray(body.depends_on) || body.depends_on.length > 12) throw bad('Dependencies must be a list.');
    deps = body.depends_on.map((d) => {
      if (!DEP_TYPES.has(d.type)) throw bad('A dependency is after_final or after_round2_started.');
      if (!data.tasks.some((t) => t.id === d.task && t.kind === 'asset')) throw bad('A dependency must be an auto-scheduled asset.');
      if (existing && d.task === existing.id) throw bad('A task can’t depend on itself.');
      return { task: d.task, type: d.type };
    });
    const uniq = new Map(deps.map((d) => [d.task, d]));
    deps = [...uniq.values()];
    if (existing && cycle(data.tasks, existing.id, deps)) throw bad('Those dependencies would make a loop.');
    const before = (e.depends_on || []).map((d) => `${d.task}:${d.type}`).sort().join(',');
    if (before !== deps.map((d) => `${d.task}:${d.type}`).sort().join(',')) changes.push({ field: 'Dependencies', from: e.depends_on || [], to: deps });
    else deps = undefined;
  }
  return { cols, deps, changes };
}

function updateTaskStatements(env, id, cols, deps) {
  const out = [];
  const keys = Object.keys(cols);
  if (keys.length) {
    out.push(env.DB.prepare(`UPDATE tasks SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).bind(...keys.map((k) => cols[k]), nowIso(), id));
  }
  if (deps) {
    out.push(env.DB.prepare('DELETE FROM deps WHERE task_id = ?').bind(id));
    for (const d of deps) out.push(env.DB.prepare('INSERT INTO deps (task_id, depends_on, type) VALUES (?, ?, ?)').bind(id, d.task, d.type));
  }
  return out;
}

/** After a change made from a comment ("Adjust this item"): resolve that thread with a link to the change. */
async function resolveFrom(env, user, body, historyId) {
  const id = str(body.resolve_comment, 40);
  if (!id || historyId == null) return null;
  const r = await env.DB.prepare('UPDATE comments SET resolved_at = ?, resolved_by = ?, resolution_history_id = ? WHERE id = ? AND parent_id IS NULL AND resolved_at IS NULL')
    .bind(nowIso(), user.email, historyId, id).run();
  if (r.meta && r.meta.changes) {
    const c = await env.DB.prepare('SELECT author, target_type, target_id FROM comments WHERE id = ?').bind(id).first();
    if (c && c.author !== user.email) await notifyPeople(env, [c.author], { kind: 'resolved', text: 'Your question was answered with a change to the schedule.', target_type: c.target_type, target_id: c.target_id, comment_id: id, actor: user.email });
    return id;
  }
  return null;
}

/** Requested vs planned is hidden (owner, 11 Dec 2026): only the owner sees it, and only with the setting on. */
export const showRequested = (settings, user) => !!(user.editor && settings && settings.show_requested === true);

/**
 * What a person may see of the schedule. Without "Show Requested vs planned" (the owner's, off by default): no
 * requested dates or variances at all. Capacity (overbooked) warnings are for the Editor only.
 */
export function forViewer(d, user) {
  if (!showRequested(d.settings, user)) {
    d.tasks = d.tasks.map(({ requested_date, ...t }) => t);
    const tasks = {};
    for (const [id, { requested, variance, late, ...p }] of Object.entries(d.plan.tasks)) tasks[id] = p;
    d.plan = { ...d.plan, tasks };
  }
  if (!user.editor) d.plan = { ...d.plan, warnings: d.plan.warnings.filter((w) => w.type !== 'overbooked') };
  return d;
}

const out = (result, extra = {}) => ({ ok: true, revision: result.revision, history_id: result.history_id, moves: result.moves, ...extra });

// ---------------------------------------------------------------- routes
export async function handleApi(request, env, path, user) {
  const method = request.method;
  const m = (re) => path.match(re);
  let r;

  if (path === 'me' && method === 'GET') {
    const unread = await env.DB.prepare('SELECT COUNT(*) AS n FROM inbox WHERE email = ? AND read_at IS NULL').bind(user.email).first();
    return json({ ...user, members: await membersForUser(env), unread: unread ? unread.n : 0 });
  }

  // The tour (src/tour.js): which version this person has seen (CSRF is checked before handleApi).
  if (path === 'tour' && (method === 'GET' || method === 'POST')) {
    const t = method === 'GET' ? await tourGet(env.DB, user.email, request.url) : await tourSave(env.DB, user.email, await request.json().catch(() => null));
    return json(t.body, t.status);
  }

  if (path === 'schedule' && method === 'GET') {
    const data = await loadAll(env);
    const { plan } = await currentPlan(env, data);
    const counts = (await env.DB.prepare(`SELECT target_type, target_id, COUNT(*) AS n, SUM(CASE WHEN resolved_at IS NULL THEN 1 ELSE 0 END) AS open
      FROM comments WHERE parent_id IS NULL AND removed_at IS NULL GROUP BY target_type, target_id`).all()).results;
    return json(forViewer({ ...data, plan, comment_counts: counts, move_requests: await pendingMoves(env), today: today() }, user));
  }

  // ---- the baseline: the plan everyone agreed to. "Behind" is only ever measured against it (owner, 11 Dec 2026).
  if (path === 'baseline' && method === 'POST') {
    requireEditor(user);
    const data = await loadAll(env);
    const { plan } = await currentPlan(env, data);
    const finals = Object.fromEntries(Object.values(plan.tasks).filter((t) => t.final).map((t) => [t.id, t.final]));
    const baseline = { at: nowIso(), by: user.email, revision: data.settings.revision, finals };
    const res = await commit(env, user.email, [env.DB.prepare(`INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('baseline', ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).bind(JSON.stringify(baseline), user.email, nowIso())],
    { action: 'baseline.set', target_type: 'settings', target_id: 'baseline', summary: `Set the current plan as the baseline (${Object.keys(finals).length} final dates)` }, { plan: false });
    return json({ ok: true, baseline, history_id: res.history_id });
  }

  // ---- tasks (Editor)
  if (path === 'tasks' && method === 'POST') {
    requireEditor(user);
    const body = await readJson(request);
    const data = await loadAll(env, { archived: true });
    const kind = KINDS.has(body.kind) ? body.kind : 'asset';
    const { cols, deps } = taskPatch({ kind, owner: body.owner, section: body.section || body.owner, ...body }, null, data);
    if (!cols.name) throw bad('A name is required.');
    const id = `${kind === 'asset' ? 't' : 'm'}-${newId(8)}`;
    if (kind === 'asset') {
      if (cols.effort_r1 == null) { cols.effort_r1 = 1; cols.effort_r2 = cols.effort_r2 ?? 0.5; cols.effort_final = cols.effort_final ?? 0.5; }
      if (cols.priority == null) cols.priority = Math.max(0, ...data.tasks.filter((t) => t.owner === cols.owner && t.kind === 'asset').map((t) => t.priority || 0)) + 1;
    }
    const keys = Object.keys(cols);
    const now = nowIso();
    const stmts = [env.DB.prepare(`INSERT INTO tasks (id, ${keys.join(', ')}, sort, created_at, updated_at) VALUES (?, ${keys.map(() => '?').join(', ')}, ?, ?, ?)`)
      .bind(id, ...keys.map((k) => cols[k]), Math.max(0, ...data.tasks.map((t) => t.sort || 0)) + 1, now, now)];
    for (const d of deps || []) stmts.push(env.DB.prepare('INSERT INTO deps (task_id, depends_on, type) VALUES (?, ?, ?)').bind(id, d.task, d.type));
    const res = await commit(env, user.email, stmts, { action: 'task.create', target_type: 'task', target_id: id, summary: `Added “${cols.name}”` });
    return json(out(res, { id }), 201);
  }
  if ((r = m(/^tasks\/([\w-]{1,64})$/)) && method === 'PATCH') {
    requireEditor(user);
    const body = await readJson(request);
    const data = await loadAll(env);
    const task = data.tasks.find((t) => t.id === r[1]);
    if (!task) throw notFound('That item isn’t on the schedule.');
    const { cols, deps, changes } = taskPatch(body, task, data);
    if (cols.kind === 'asset' && task.kind !== 'asset') {
      // Converting a hand-drawn row to auto-scheduled: it needs effort and a priority in its owner's lane.
      const eff = { r1: cols.effort_r1 ?? task.effort?.round1, r2: cols.effort_r2 ?? task.effort?.round2, f: cols.effort_final ?? task.effort?.final };
      if (eff.r1 == null) {
        const sum = (t) => (task.segments || []).filter((s) => s.type === t).reduce((a, s) => a + s.len, 0);
        cols.effort_r1 = sum('r1') || 1; cols.effort_r2 = sum('r2') || 0.5; cols.effort_final = sum('fin') || 0.5;
      }
      if (cols.priority == null && task.priority == null) cols.priority = Math.max(0, ...data.tasks.filter((t) => t.owner === (cols.owner || task.owner) && t.kind === 'asset').map((t) => t.priority || 0)) + 1;
      if (!cols.earliest_start && !task.earliest_start && task.segments && task.segments.length) cols.earliest_start = task.segments.map((s) => s.date).sort()[0];
    }
    if (!changes.length && !Object.keys(cols).length) return json({ ok: true, unchanged: true, moves: [] });
    const summary = changes.length === 1 ? `Changed ${changes[0].field.toLowerCase()} of “${task.name}”` : `Changed ${changes.map((c) => c.field.toLowerCase()).join(', ')} of “${task.name}”`;
    const res = await commit(env, user.email, updateTaskStatements(env, task.id, cols, deps), { action: 'task.update', target_type: 'task', target_id: task.id, summary, changes });
    return json(out(res, { resolved: await resolveFrom(env, user, body, res.history_id) }));
  }
  if ((r = m(/^tasks\/([\w-]{1,64})\/(archive|restore)$/)) && method === 'POST') {
    requireEditor(user);
    const t = await env.DB.prepare('SELECT id, name FROM tasks WHERE id = ?').bind(r[1]).first();
    if (!t) throw notFound();
    const archive = r[2] === 'archive';
    const res = await commit(env, user.email, [env.DB.prepare('UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ?').bind(archive ? nowIso() : null, nowIso(), t.id)],
      { action: `task.${r[2]}`, target_type: 'task', target_id: t.id, summary: `${archive ? 'Archived' : 'Restored'} “${t.name}”` });
    return json(out(res));
  }

  // ---- priorities: reorder a person's queue (Editor). The browser shows the ripple before this is sent.
  if ((r = m(/^lanes\/([\w-]{1,64})\/order$/)) && method === 'PUT') {
    requireEditor(user);
    const body = await readJson(request);
    const data = await loadAll(env);
    const lane = data.tasks.filter((t) => t.owner === r[1] && t.kind === 'asset').sort((a, b) => (a.priority || 0) - (b.priority || 0));
    const order = Array.isArray(body.order) ? body.order.map(String) : [];
    if (order.length !== lane.length || new Set(order).size !== order.length || !order.every((id) => lane.some((t) => t.id === id))) {
      throw bad('Send every task in this lane exactly once.');
    }
    const person = data.people.find((p) => p.id === r[1]);
    const changes = order.map((id, i) => ({ field: lane.find((t) => t.id === id).name, from: lane.find((t) => t.id === id).priority, to: i + 1 })).filter((c) => c.from !== c.to);
    if (!changes.length) return json({ ok: true, unchanged: true, moves: [] });
    const stmts = order.map((id, i) => env.DB.prepare('UPDATE tasks SET priority = ?, updated_at = ? WHERE id = ?').bind(i + 1, nowIso(), id));
    const res = await commit(env, user.email, stmts, { action: 'lane.reorder', target_type: 'person', target_id: r[1], summary: `Reordered ${person ? person.name : r[1]}’s queue`, changes });
    return json(out(res, { resolved: await resolveFrom(env, user, body, res.history_id) }));
  }

  // ---- people (lanes)
  if ((r = m(/^people\/([\w-]{1,64})$/)) && method === 'PATCH') {
    requireEditor(user);
    const body = await readJson(request);
    const data = await loadAll(env);
    const p = data.people.find((x) => x.id === r[1]);
    if (!p) throw notFound();
    const cols = {};
    const changes = [];
    const stmts = [];
    if ('name' in body) { const v = str(body.name, 80); if (!v) throw bad('A name is required.'); if (v !== p.name) { cols.name = v; changes.push({ field: 'Name', from: p.name, to: v }); } }
    if ('role_label' in body) { const v = str(body.role_label, 120); if (v !== p.role_label) { cols.role_label = v; changes.push({ field: 'Role', from: p.role_label, to: v }); } }
    if ('capacity' in body) {
      const c = Number(body.capacity);
      if (!(c > 0 && c <= 1.5)) throw bad('Capacity is between 0.1 and 1.5 (1 = full time).');
      if (c !== p.capacity) { cols.capacity = c; changes.push({ field: 'Capacity', from: p.capacity, to: c }); }
    }
    if ('plan_from' in body) { const v = date(body.plan_from, 'Plan from'); if (v !== p.plan_from) { cols.plan_from = v; changes.push({ field: 'Plans from', from: p.plan_from, to: v }); } }
    if ('time_off' in body) {
      // Dates this person doesn't work (their lane plans nothing on them). Weekends and office holidays are dropped.
      if (!Array.isArray(body.time_off) || body.time_off.length > 260) throw bad('Time off must be a list of dates (up to 260).');
      const v = [...new Set(body.time_off.map((d) => date(d, 'Time off', { required: true })))]
        .filter((d) => { const wd = new Date(`${d}T12:00:00Z`).getUTCDay(); return wd >= 1 && wd <= 5 && !(data.settings.holidays || []).includes(d); }).sort();
      const was = p.time_off || [];
      if (JSON.stringify(v) !== JSON.stringify(was)) { cols.time_off = JSON.stringify(v); changes.push({ field: 'Time off', from: was.join(', ') || null, to: v.join(', ') || null }); }
    }
    if ('start_is_estimate' in body) { const v = body.start_is_estimate ? 1 : 0; if (!!v !== !!p.start_is_estimate) { cols.start_is_estimate = v; changes.push({ field: 'Start is an estimate', from: !!p.start_is_estimate, to: !!v }); } }
    if ('start' in body) {
      const v = date(body.start, 'Start');
      if (v !== p.start) {
        cols.start = v; changes.push({ field: 'Start', from: p.start, to: v });
        // "Changing the Sr. Brand Designer's estimated start moves their whole lane": onboarding and every earliest
        // start in the lane move by the same number of working days.
        if (p.start && v && body.move_lane !== false) {
          const { calendarFor } = await import('../public/js/engine.js');
          const cal = calendarFor({ calendar: { holidays: data.settings.holidays } });
          const shift = cal.at(v) - cal.at(p.start);
          const moveDay = (iso) => cal.days[Math.max(0, cal.at(iso) + shift)];
          for (const t of data.tasks.filter((x) => x.owner === p.id)) {
            if (t.kind === 'onboarding' && t.fixed) stmts.push(env.DB.prepare('UPDATE tasks SET fixed_start = ?, updated_at = ? WHERE id = ?').bind(moveDay(t.fixed.start), nowIso(), t.id));
            else if (t.kind === 'asset' && t.earliest_start) stmts.push(env.DB.prepare('UPDATE tasks SET earliest_start = ?, updated_at = ? WHERE id = ?').bind(moveDay(t.earliest_start), nowIso(), t.id));
          }
          changes.push({ field: 'Lane moved', from: null, to: `${shift >= 0 ? '+' : ''}${shift} working days` });
        }
      }
    }
    const keys = Object.keys(cols);
    if (!keys.length) return json({ ok: true, unchanged: true, moves: [] });
    stmts.unshift(env.DB.prepare(`UPDATE people SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => cols[k]), p.id));
    const res = await commit(env, user.email, stmts, { action: 'person.update', target_type: 'person', target_id: p.id, summary: `Changed ${changes.map((c) => c.field.toLowerCase()).join(', ')} for ${p.name}`, changes });
    return json(out(res, { resolved: await resolveFrom(env, user, body, res.history_id) }));
  }

  // ---- actuals: delivered rounds, feedback received or late, final delivered
  if ((r = m(/^tasks\/([\w-]{1,64})\/actuals$/)) && method === 'POST') {
    const body = await readJson(request);
    const task = await env.DB.prepare('SELECT id, name, owner, kind FROM tasks WHERE id = ? AND archived_at IS NULL').bind(r[1]).first();
    if (!task) throw notFound('That item isn’t on the schedule.');
    const phase = str(body.phase, 10);
    const event = str(body.event, 30);
    if (!PHASES.includes(phase)) throw bad('Phase is round1, round2 or final.');
    if (!EVENTS.has(event)) throw bad('Unknown update.');
    if (phase === 'final' && event !== 'delivered' && event !== 'attachment') throw bad('Feedback is for rounds 1 and 2.');
    const d = date(body.date, 'Date', { required: true });
    const l = link(body.link);
    const fileId = str(body.file_id, 40) || null;
    if (fileId && !(await env.DB.prepare('SELECT id FROM files WHERE id = ? AND task_id = ?').bind(fileId, task.id).first())) throw bad('Unknown file.');
    const note = str(body.note, 600) || null;
    const own = user.role === 'contributor' && user.lane && user.lane === task.owner;
    if (!user.editor && !own) throw forbidden('Only the schedule owner (or the designer on this lane) can do that.');
    if (!user.editor && event !== 'delivered' && event !== 'attachment') throw forbidden('Only the schedule owner records feedback.');
    if (task.kind !== 'asset' && event !== 'attachment' && !(event === 'delivered' && phase === 'final')) throw bad('Rounds and feedback are tracked on auto-scheduled assets; mark this row’s final delivered or attach a file instead.');
    const confirmed = (await env.DB.prepare("SELECT phase, event FROM actuals WHERE task_id = ? AND status = 'confirmed'").bind(task.id).all()).results;
    const has = (p, e) => confirmed.some((a) => a.phase === p && a.event === e);
    if (event.startsWith('feedback') && !has(phase, 'delivered')) throw bad(`Mark ${ROUND_LABEL[phase]} delivered first.`);
    if (user.editor && event === 'delivered' && phase === 'round2' && !has('round1', 'delivered')) {
      const t = await env.DB.prepare('SELECT current_phase FROM tasks WHERE id = ?').bind(task.id).first();
      if (!t || !t.current_phase || t.current_phase === 'round1') throw bad('Mark Round 1 delivered first.');
    }
    const status = user.editor || event === 'attachment' ? 'confirmed' : 'proposed';
    const id = newId();
    const stmt = env.DB.prepare('INSERT INTO actuals (id, task_id, phase, event, date, link, file_id, note, status, by_email, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, task.id, phase, event, d, l, fileId, note, status, user.email, nowIso());
    const what = event === 'delivered' ? `${ROUND_LABEL[phase]} delivered ${fmt(d)}` : event === 'feedback_received' ? `${ROUND_LABEL[phase]} feedback received ${fmt(d)}`
      : event === 'feedback_late' ? `${ROUND_LABEL[phase]} feedback late, expected ${fmt(d)}` : `File or link added to ${ROUND_LABEL[phase]}`;
    if (status === 'proposed') {
      await env.DB.batch([stmt]);
      await record(env, user.email, { action: 'actual.propose', target_type: 'task', target_id: task.id, summary: `Proposed: “${task.name}” ${what}` });
      await notifyEditors(env, { kind: 'proposal', text: `${user.name || user.email} says “${task.name}”: ${what}. Confirm it?`, target_type: 'task', target_id: task.id, actor: user.email });
      return json({ ok: true, id, status, moves: [] }, 201);
    }
    const res = await commit(env, user.email, [stmt], { action: `actual.${event}`, target_type: 'task', target_id: task.id, summary: `“${task.name}”: ${what}` }, { plan: event !== 'attachment' });
    return json(out(res, { id, status, resolved: await resolveFrom(env, user, body, res.history_id) }), 201);
  }
  if ((r = m(/^actuals\/([\w-]{1,40})\/(confirm|decline|withdraw)$/)) && method === 'POST') {
    requireEditor(user);
    const body = await readJson(request).catch(() => ({}));
    const a = await env.DB.prepare('SELECT a.*, t.name AS task_name FROM actuals a JOIN tasks t ON t.id = a.task_id WHERE a.id = ?').bind(r[1]).first();
    if (!a) throw notFound();
    const what = `${ROUND_LABEL[a.phase]} ${a.event === 'delivered' ? 'delivered' : a.event.replace('_', ' ')} ${fmt(a.date)}`;
    if (r[2] === 'withdraw') {
      if (a.status !== 'confirmed') throw bad('Only a recorded update can be withdrawn.');
      const res = await commit(env, user.email, [env.DB.prepare("UPDATE actuals SET status = 'withdrawn', decided_by = ?, decided_at = ? WHERE id = ?").bind(user.email, nowIso(), a.id)],
        { action: 'actual.withdraw', target_type: 'task', target_id: a.task_id, summary: `Withdrew “${a.task_name}”: ${what}` });
      return json(out(res));
    }
    if (a.status !== 'proposed') throw bad('This update was already decided.');
    if (r[2] === 'decline') {
      await env.DB.prepare("UPDATE actuals SET status = 'declined', decided_by = ?, decided_at = ? WHERE id = ?").bind(user.email, nowIso(), a.id).run();
      const h = await record(env, user.email, { action: 'actual.decline', target_type: 'task', target_id: a.task_id, summary: `Declined: “${a.task_name}” ${what}` });
      await notifyPeople(env, [a.by_email], { kind: 'declined', text: `Not confirmed yet: “${a.task_name}” ${what}${str(body.reason, 300) ? ` (${str(body.reason, 300)})` : ''}.`, target_type: 'task', target_id: a.task_id, actor: user.email });
      return json({ ok: true, history_id: h, moves: [] });
    }
    const date2 = body.date ? date(body.date, 'Date') : a.date;
    const res = await commit(env, user.email, [env.DB.prepare("UPDATE actuals SET status = 'confirmed', date = ?, decided_by = ?, decided_at = ? WHERE id = ?").bind(date2, user.email, nowIso(), a.id)],
      { action: 'actual.confirm', target_type: 'task', target_id: a.task_id, summary: `Confirmed: “${a.task_name}” ${ROUND_LABEL[a.phase]} delivered ${fmt(date2)}` });
    await notifyPeople(env, [a.by_email], { kind: 'confirmed', text: `Confirmed: “${a.task_name}” ${ROUND_LABEL[a.phase]} delivered ${fmt(date2)}.`, target_type: 'task', target_id: a.task_id, actor: user.email });
    return json(out(res));
  }

  // ---- files on a round (Editor, or the designer on this lane)
  if ((r = m(/^tasks\/([\w-]{1,64})\/files$/)) && method === 'POST') {
    const task = await env.DB.prepare('SELECT id, owner FROM tasks WHERE id = ? AND archived_at IS NULL').bind(r[1]).first();
    if (!task) throw notFound();
    if (!user.editor && !(user.role === 'contributor' && user.lane === task.owner)) throw forbidden('Only the schedule owner (or the designer on this lane) can attach files here.');
    return json(await uploadFile(request, env, task.id, user.email), 201);
  }

  // ---- calendar and settings
  if (path === 'settings' && method === 'PATCH') {
    requireEditor(user);
    const body = await readJson(request);
    const s = (await loadAll(env)).settings;
    const stmts = [];
    const changes = [];
    const put = (k, v, label) => {
      if (JSON.stringify(s[k] ?? null) === JSON.stringify(v)) return;
      stmts.push(env.DB.prepare('INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
        .bind(k, JSON.stringify(v), user.email, nowIso()));
      changes.push({ field: label, from: s[k] ?? null, to: v });
    };
    if ('show_requested' in body) put('show_requested', !!body.show_requested, 'Show Requested vs planned (owner only)');
    if ('guest_email_confirmation' in body) put('guest_email_confirmation', !!body.guest_email_confirmation, 'Guests confirm their email');
    if ('title' in body) put('title', str(body.title, 120) || 'Brand asset delivery schedule', 'Title');
    if ('holidays' in body) put('holidays', dates(body.holidays, 'Holidays'), 'Holidays');
    if ('flagged' in body) {
      if (!Array.isArray(body.flagged) || body.flagged.length > 40) throw bad('Flagged days must be a list.');
      put('flagged', body.flagged.map((f) => ({ date: date(f.date, 'Flagged day', { required: true }), name: str(f.name, 60) })).sort((a, b) => (a.date < b.date ? -1 : 1)), 'Flagged days');
    }
    if (!stmts.length) return json({ ok: true, unchanged: true, moves: [] });
    const res = await commit(env, user.email, stmts, { action: 'settings.update', target_type: 'settings', target_id: 'calendar', summary: `Changed ${changes.map((c) => c.field.toLowerCase()).join(', ')}`, changes });
    return json(out(res));
  }

  // ---- milestones, website V2 phases, open items (Editor)
  if ((path === 'milestones' && method === 'POST') || ((r = m(/^milestones\/([\w-]{1,64})$/)) && method === 'PATCH')) {
    requireEditor(user);
    const body = await readJson(request);
    const id = r ? r[1] : `ms-${newId(8)}`;
    const old = r ? await env.DB.prepare('SELECT * FROM milestones WHERE id = ?').bind(id).first() : null;
    if (r && !old) throw notFound();
    if (body.archived && old) {
      const res = await commit(env, user.email, [env.DB.prepare('UPDATE milestones SET archived_at = ? WHERE id = ?').bind(nowIso(), id)], { action: 'milestone.archive', target_type: 'milestone', target_id: id, summary: `Removed key date “${old.name}”` }, { plan: false });
      return json(out(res));
    }
    const v = { name: 'name' in body ? str(body.name, 120) : old && old.name, date: 'date' in body ? date(body.date, 'Date', { required: true }) : old && old.date,
      end: 'end' in body ? date(body.end, 'End') : old && old.end, soft: 'soft' in body ? (body.soft ? 1 : 0) : old ? old.soft : 0 };
    if (!v.name || !v.date) throw bad('A key date needs a name and a date.');
    const stmt = old ? env.DB.prepare('UPDATE milestones SET name = ?, date = ?, end = ?, soft = ? WHERE id = ?').bind(v.name, v.date, v.end, v.soft, id)
      : env.DB.prepare('INSERT INTO milestones (id, name, date, end, soft, sort) VALUES (?, ?, ?, ?, ?, 99)').bind(id, v.name, v.date, v.end, v.soft);
    const changes = old ? ['name', 'date', 'end'].filter((k) => (old[k] || null) !== (v[k] || null)).map((k) => ({ field: k, from: old[k], to: v[k] })) : [];
    const res = await commit(env, user.email, [stmt], { action: old ? 'milestone.update' : 'milestone.create', target_type: 'milestone', target_id: id, summary: `${old ? 'Changed' : 'Added'} key date “${v.name}”`, changes }, { plan: false });
    return json(out(res, { id, resolved: await resolveFrom(env, user, body, res.history_id) }), old ? 200 : 201);
  }
  if ((r = m(/^v2\/([\w-]{1,64})$/)) && method === 'PATCH') {
    requireEditor(user);
    const body = await readJson(request);
    const old = await env.DB.prepare('SELECT * FROM v2_phases WHERE id = ?').bind(r[1]).first();
    if (!old) throw notFound();
    const v = {
      phase: 'phase' in body ? str(body.phase, 120) || old.phase : old.phase, owner: 'owner' in body ? str(body.owner, 60) || null : old.owner,
      start: 'start' in body ? date(body.start, 'Start') : old.start, end: 'end' in body ? date(body.end, 'End') : old.end,
      high_end: 'high_end' in body ? date(body.high_end, 'High end') : old.high_end, date: 'date' in body ? date(body.date, 'Date') : old.date,
      reviews: 'reviews' in body ? Math.max(0, Math.min(4, Number(body.reviews) || 0)) : old.reviews, note: 'note' in body ? str(body.note, 300) : old.note,
    };
    if (v.start && v.end && v.end < v.start) throw bad('The end is before the start.');
    const changes = Object.keys(v).filter((k) => (old[k] ?? null) !== (v[k] ?? null)).map((k) => ({ field: k, from: old[k], to: v[k] }));
    if (!changes.length) return json({ ok: true, unchanged: true, moves: [] });
    const res = await commit(env, user.email, [env.DB.prepare('UPDATE v2_phases SET phase = ?, owner = ?, start = ?, end = ?, high_end = ?, date = ?, reviews = ?, note = ? WHERE id = ?')
      .bind(v.phase, v.owner, v.start, v.end, v.high_end, v.date, v.reviews, v.note, old.id)], { action: 'v2.update', target_type: 'v2', target_id: old.id, summary: `Changed Website V2 “${v.phase}”`, changes }, { plan: false });
    return json(out(res, { resolved: await resolveFrom(env, user, body, res.history_id) }));
  }
  // The order of the timeline's groups (owner, 11 Dec 2026: Website V1.5 before the target windows). Every key once.
  if (path === 'sections/order' && method === 'PUT') {
    requireEditor(user);
    const body = await readJson(request);
    const data = await loadAll(env);
    const order = Array.isArray(body.order) ? body.order.map(String) : [];
    const keys = data.sections.map((x) => x.key);
    if (order.length !== keys.length || new Set(order).size !== order.length || !order.every((k) => keys.includes(k))) throw bad('List every section once.');
    const title = new Map(data.sections.map((x) => [x.key, x.title]));
    const changes = order.map((k, i) => ({ field: title.get(k), from: keys.indexOf(k) + 1, to: i + 1 })).filter((c) => c.from !== c.to);
    if (!changes.length && data.sections.every((x, i) => x.sort === i)) return json({ ok: true, unchanged: true, moves: [] });
    const res = await commit(env, user.email, order.map((k, i) => env.DB.prepare('UPDATE sections SET sort = ? WHERE key = ?').bind(i, k)),
      { action: 'section.reorder', target_type: 'section', target_id: 'order', summary: `Reordered the timeline groups: ${order.map((k) => title.get(k)).join(' → ')}`, changes }, { plan: false });
    return json(out(res));
  }
  if ((r = m(/^sections\/([\w-]{1,64})$/)) && method === 'PATCH') {
    requireEditor(user);
    const body = await readJson(request);
    const s = await env.DB.prepare('SELECT * FROM sections WHERE key = ?').bind(r[1]).first();
    if (!s) throw notFound();
    const title = str(body.title, 160);
    if (!title) throw bad('A title is required.');
    const res = await commit(env, user.email, [env.DB.prepare('UPDATE sections SET title = ? WHERE key = ?').bind(title, s.key)],
      { action: 'section.update', target_type: 'section', target_id: s.key, summary: `Renamed section “${s.title}” to “${title}”` }, { plan: false });
    return json(out(res));
  }

  // ---- history
  if (path === 'history' && method === 'GET') {
    const u = new URL(request.url);
    const limit = Math.min(200, Math.max(1, Number(u.searchParams.get('limit')) || 100));
    const before = Number(u.searchParams.get('before')) || 1e12;
    const tt = u.searchParams.get('target_type');
    const ti = u.searchParams.get('target_id');
    const where = ['id < ?'];
    const args = [before];
    if (!user.editor) where.push("scope = 'plan'");
    if (tt) { where.push('target_type = ?'); args.push(tt); }
    if (ti) { where.push('target_id = ?'); args.push(ti); }
    const { results } = await env.DB.prepare(`SELECT * FROM history WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).bind(...args, limit).all();
    return json({ items: results.map((h) => ({ ...h, changes: parseJson(h.changes, []), moves: parseJson(h.moves, []) })) });
  }

  // ---- import a seed (Editor). Idempotent: the same file twice is a no-op, and nothing already there is overwritten.
  if (path === 'import' && method === 'POST') {
    requireEditor(user);
    const raw = await request.text();
    if (raw.length > 2_000_000) throw bad('That file is too large.');
    let body;
    try { body = JSON.parse(raw); } catch { throw bad('That isn’t a JSON file.'); }
    const seed = body.seed || body;
    let records;
    try { records = seedToRecords(seed, body.extras || {}); } catch (e) { throw bad(e.message); }
    const hash = await sha256Hex(JSON.stringify({ seed, extras: body.extras || {} }));
    if (await env.DB.prepare('SELECT hash FROM imports WHERE hash = ?').bind(hash).first()) return json({ ok: true, already: true, moves: [] });
    const summary = `Imported ${records.tasks.length} rows, ${records.people.length} people, ${records.milestones.length} key dates`;
    const stmts = [...importStatements(env, records, user.email), env.DB.prepare('INSERT INTO imports (hash, by_email, at, summary) VALUES (?, ?, ?, ?)').bind(hash, user.email, nowIso(), summary)];
    const res = await commit(env, user.email, stmts, { action: 'import', target_type: 'settings', target_id: 'import', summary });
    return json(out(res, { imported: records.tasks.length }), 201);
  }

  // ---- export
  if (path === 'export.csv' && method === 'GET') {
    const data = await loadAll(env);
    const { plan } = await currentPlan(env, data);
    const people = new Map(data.people.map((p) => [p.id, p.name]));
    const q = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s; };
    const withRequested = showRequested(data.settings, user);
    const rows = [['Section', 'Item', 'Owner', 'Kind', 'Priority', 'Status', 'Round 1 delivered', 'Feedback 1', 'Round 2 delivered', 'Feedback 2', 'Final', 'High end', ...(withRequested ? ['Requested', 'Variance (working days)'] : []), 'Note']];
    const sec = new Map(data.sections.map((s) => [s.key, s.title]));
    // Grouped in the timeline's order (sections by sort, then the tasks' own order).
    const rank = new Map(data.sections.map((x, i) => [x.key, i]));
    const ordered = data.tasks.map((t, i) => [t, i]).sort((a, b) => ((rank.get(a[0].section) ?? 1e6) - (rank.get(b[0].section) ?? 1e6)) || a[1] - b[1]).map(([t]) => t);
    for (const t of ordered) {
      const p = plan.tasks[t.id] || {};
      rows.push([sec.get(t.section) || t.section, t.name, people.get(t.owner) || t.owner, t.kind, t.priority, p.status, p.rounds && p.rounds.round1.delivered,
        (p.feedback || [])[0], p.rounds && p.rounds.round2.delivered, (p.feedback || [])[1], p.final, p.range_end, ...(withRequested ? [t.requested_date, p.variance] : []), t.note]);
    }
    return new Response(rows.map((row) => row.map(q).join(',')).join('\r\n') + '\r\n', {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="brand-schedule-${new Date().toISOString().slice(0, 10)}.csv"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
    });
  }

  const routed = (await movesRoute(request, env, path, user)) || (await commentsRoute(request, env, path, user)) || (await membersRoute(request, env, path, user));
  if (routed) return routed;
  return json({ error: 'Not found' }, 404);
}

export { HttpError };
