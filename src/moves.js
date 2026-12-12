// Moving items on the timeline (owner, 12 Dec 2026; the rules are in public/js/moves.js, shared with the browser):
//   POST /api/moves                       { move, revision, confirm_in_progress? }
//                                           → applied (not started; or the Editor, confirmed twice) or a move request
//                                             (someone else, in progress). 409 { stale } when the plan changed since
//                                             the preview; 409 { needs_confirm } for an in-progress item without the
//                                             second confirmation.
//   GET  /api/moves                       pending move requests (everyone: they show as ghost bars)
//   POST /api/moves/<id>/approve          { revision }  Editor: applies it, recalculated now
//   POST /api/moves/<id>/decline          { note? }     Editor
//   POST /api/moves/<id>/withdraw                       whoever asked
// Every applied move goes through commit() (stored plan, revision bump, History with the dates it moved).
import { calendarFor, computePlan, diffPlans } from '../public/js/engine.js';
import { impactOf, impactText } from '../public/js/impact.js';
import { applyPatches, MoveError, movePermission, moveStates, resolveMove } from '../public/js/moves.js';
import { today } from './clock.js';
import { bad, conflict, forbidden, HttpError, json, notFound, readJson } from './http.js';
import { modelFrom } from './importer.js';
import { editorEmails, notifyEditors, notifyPeople } from './inbox.js';
import { mailTransport, sendMail } from './mail.js';
import { commit, currentPlan, loadAll, record } from './store.js';
import { newId, nowIso, parseJson, quietly, str } from './util.js';

const COLUMNS = new Set(['earliest_start', 'earliest_start_half', 'resume_from', 'resume_half', 'segments', 'feedback_days', 'final', 'priority', 'owner', 'section']);
const JSON_COLS = new Set(['segments', 'feedback_days']);

function statements(env, patches) {
  return patches.map(({ id, patch }) => {
    const keys = Object.keys(patch).filter((k) => COLUMNS.has(k));
    return env.DB.prepare(`UPDATE tasks SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .bind(...keys.map((k) => (JSON_COLS.has(k) ? JSON.stringify(patch[k]) : patch[k])), nowIso(), id);
  });
}

/** Everything a move is checked against, as of now. */
async function context(env) {
  const data = await loadAll(env);
  const { plan } = await currentPlan(env, data);
  const cal = calendarFor(modelFrom(data));
  const day = today();
  return { data, plan, cal, day, states: moveStates(data.tasks, plan, data.actuals, day) };
}

function resolve(move, ctx) {
  try {
    return resolveMove(move, { tasks: ctx.data.tasks, plan: ctx.plan, cal: ctx.cal, actuals: ctx.data.actuals, today: ctx.day });
  } catch (e) {
    if (e instanceof MoveError) throw new HttpError(e.status, e.message);
    throw e;
  }
}

/** The move as it is kept with a request: an asset's drop keeps its exact half-day, so approving later lands the same. */
const keepable = (resolved) => {
  const m = { type: resolved.op.type, task: resolved.op.task };
  if (m.type === 'shift') { m.by = resolved.op.by; if (resolved.dropped) m.to = resolved.dropped; } else { m.owner = resolved.op.owner; m.order = resolved.op.order; }
  return m;
};

function cleanMove(raw) {
  if (!raw || typeof raw !== 'object') throw bad('Say what to move.');
  const m = { type: str(raw.type, 10), task: str(raw.task, 64) };
  if (m.type === 'shift') {
    m.by = Number(raw.by);
    if (raw.to && typeof raw.to === 'object' && /^\d{4}-\d{2}-\d{2}$/.test(String(raw.to.date))) m.to = { date: String(raw.to.date), half: raw.to.half ? 1 : 0 };
  } else if (m.type === 'order') {
    m.owner = str(raw.owner, 64);
    if (!Array.isArray(raw.order) || raw.order.length > 200) throw bad('Send the whole queue.');
    m.order = raw.order.map((x) => str(String(x), 64));
  } else throw bad('Unknown kind of move.');
  return m;
}

const finalsMoved = (moves) => (moves || []).filter((m) => m.field === 'final');
const who = (user) => user.name || user.email;

async function emailEditors(env, request, { subject, text }) {
  if (mailTransport(env) === 'off') return;
  const link = `${new URL(request.url).origin}/questions#moves`;
  for (const to of await editorEmails(env)) {
    await quietly('move request email', () => sendMail(env, { to, subject, text: `${text}\n\nApprove or decline: ${link}\n`, kind: 'move_request' }));
  }
}

/** Pending move requests, oldest first (everyone sees them: ghost bars on the timeline). */
export async function pendingMoves(env) {
  const { results } = await env.DB.prepare("SELECT id, task_id, move, summary, preview, base_revision, by_email, at FROM move_requests WHERE status = 'pending' ORDER BY at").all();
  return results.map((r) => ({ ...r, move: parseJson(r.move, {}), preview: parseJson(r.preview, []) }));
}

async function apply(env, user, resolved, entry) {
  return commit(env, user.email, statements(env, resolved.patches), {
    target_type: 'task', target_id: resolved.task.id, changes: resolved.changes, ...entry,
  });
}

export async function movesRoute(request, env, path, user) {
  const method = request.method;
  let r;
  if (path === 'moves' && method === 'GET') return json({ items: await pendingMoves(env) });

  if (path === 'moves' && method === 'POST') {
    const body = await readJson(request);
    const move = cleanMove(body.move);
    const ctx = await context(env);
    if (Number(body.revision) !== ctx.data.settings.revision) {
      throw conflict('The schedule changed since your preview. Here is the new one.', { stale: true, revision: ctx.data.settings.revision });
    }
    if (ctx.states[move.task] === 'done') throw conflict('Delivered items can’t be moved.');
    const resolved = resolve(move, ctx);
    const perm = movePermission(user, resolved, ctx.states);
    if (perm.deny) throw new HttpError(ctx.states[resolved.task.id] === 'done' ? 409 : 403, perm.deny);
    if (perm.in_progress && body.confirm_in_progress !== true) {
      throw conflict('This item is in progress. Confirm the move a second time.', { needs_confirm: true, action: perm.action });
    }
    const name = resolved.task.name;
    if (perm.action === 'propose') {
      const after = computePlan(applyPatches(modelFrom(ctx.data), resolved.patches));
      const preview = diffPlans(ctx.plan, after, ctx.cal).filter((m) => m.field === 'final' || m.field === 'range_end');
      // The same summary the mover saw (public/js/impact.js), written for the Editor (capacity included).
      const segs = ((after.tasks[resolved.task.id] || {}).segments || []).filter((x) => x.type !== 'rng').sort((a, b) => (a.date === b.date ? a.off - b.off : a.date < b.date ? -1 : 1));
      const imp = impactOf({
        task: resolved.task, before: ctx.plan, after, cal: ctx.cal, tasks: ctx.data.tasks, people: ctx.data.people, milestones: ctx.data.milestones,
        holidays: ctx.data.settings.holidays || [], states: ctx.states, dropped: resolved.dropped || null,
        landed: resolved.dropped && segs[0] ? { date: segs[0].date, half: segs[0].off ? 1 : 0 } : null, showCapacity: true,
        showRequested: ctx.data.settings.show_requested === true, label: resolved.label,
      });
      const id = newId();
      const summary = `${resolved.label}`;
      await env.DB.prepare('INSERT INTO move_requests (id, task_id, move, summary, preview, base_revision, by_email, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, resolved.task.id, JSON.stringify(keepable(resolved)), summary, JSON.stringify(preview), ctx.data.settings.revision, user.email, nowIso()).run();
      await record(env, user.email, { action: 'move.request', target_type: 'task', target_id: resolved.task.id, summary: `Asked to move “${name}” (in progress, waits for the owner): ${summary}`, changes: resolved.changes });
      const text = `${who(user)} asks to move “${name}”, which is in progress: ${summary}. ${imp.headline.text} ${imp.net} Approve or decline?`;
      await notifyEditors(env, { kind: 'move_request', text, target_type: 'task', target_id: resolved.task.id, actor: user.email });
      await emailEditors(env, request, { subject: `Move request: “${name}”`, text: `${who(user)} asks to move “${name}”, which is in progress (${summary}).\n\nWhat it would do (when asked; recalculated when you decide):\n\n${impactText(imp)}` });
      return json({ ok: true, proposed: true, id, moves: [], preview }, 201);
    }
    const res = await apply(env, user, resolved, {
      action: perm.in_progress ? 'move.in_progress' : 'move', summary: `Moved “${name}”${perm.in_progress ? ' (in progress, confirmed twice)' : ''}: ${resolved.label}`,
    });
    if (!user.editor) {
      await notifyEditors(env, { kind: 'moved', text: `${who(user)} moved “${name}”: ${resolved.label}. ${finalsMoved(res.moves).length} final ${finalsMoved(res.moves).length === 1 ? 'date' : 'dates'} moved.`, target_type: 'task', target_id: resolved.task.id, actor: user.email });
    }
    return json({ ok: true, applied: true, revision: res.revision, history_id: res.history_id, moves: res.moves });
  }

  if ((r = path.match(/^moves\/([\w-]{1,40})\/(approve|decline|withdraw)$/)) && method === 'POST') {
    const body = await readJson(request).catch(() => ({}));
    const req = await env.DB.prepare('SELECT * FROM move_requests WHERE id = ?').bind(r[1]).first();
    if (!req) throw notFound('That move request isn’t there.');
    if (req.status !== 'pending') throw conflict('This move request was already decided.');
    const task = await env.DB.prepare('SELECT name FROM tasks WHERE id = ?').bind(req.task_id).first();
    const name = task ? task.name : req.task_id;
    const decide = (status, extra = []) => env.DB.prepare(`UPDATE move_requests SET status = ?, decided_by = ?, decided_at = ?, note = ?${extra.length ? ', history_id = ?' : ''} WHERE id = ? AND status = 'pending'`)
      .bind(status, user.email, nowIso(), str(body.note, 300) || null, ...extra, req.id);

    if (r[2] === 'withdraw') {
      if (req.by_email !== user.email) throw forbidden('Only the person who asked can withdraw a move request.');
      await decide('withdrawn').run();
      await record(env, user.email, { action: 'move.withdraw', target_type: 'task', target_id: req.task_id, summary: `Withdrew the request to move “${name}”` });
      return json({ ok: true, moves: [] });
    }
    if (!user.editor) throw forbidden('Only the schedule owner approves or declines a move request.');
    if (r[2] === 'decline') {
      await decide('declined').run();
      const note = str(body.note, 300);
      const h = await record(env, user.email, { action: 'move.decline', target_type: 'task', target_id: req.task_id, summary: `Declined the request to move “${name}”${note ? `: ${note}` : ''}` });
      await notifyPeople(env, [req.by_email], { kind: 'move_declined', text: `Not moved: “${name}” (${req.summary}).${note ? ` ${note}` : ''}`, target_type: 'task', target_id: req.task_id, actor: user.email });
      return json({ ok: true, history_id: h, moves: [] });
    }
    // Approve: recalculated now, from the schedule as it is (not as it was when asked).
    const ctx = await context(env);
    if (Number(body.revision) !== ctx.data.settings.revision) {
      throw conflict('The schedule changed since your preview. Here is the new one.', { stale: true, revision: ctx.data.settings.revision });
    }
    if (ctx.states[req.task_id] === 'done') throw conflict('This item was delivered since; it can’t be moved. Decline the request instead.');
    const resolved = resolve(parseJson(req.move, {}), ctx);
    const res = await apply(env, user, resolved, { action: 'move.approve', summary: `Approved ${req.by_email === user.email ? 'a' : 'a requested'} move of “${name}”: ${resolved.label}`, changes: [{ field: 'Asked by', from: null, to: req.by_email }, ...resolved.changes] });
    await decide('approved', [res.history_id]).run();
    await notifyPeople(env, [req.by_email], { kind: 'move_approved', text: `Approved: “${name}” moved (${resolved.label}). ${finalsMoved(res.moves).length} final ${finalsMoved(res.moves).length === 1 ? 'date' : 'dates'} moved.`, target_type: 'task', target_id: req.task_id, actor: user.email });
    return json({ ok: true, applied: true, revision: res.revision, history_id: res.history_id, moves: res.moves });
  }
  return null;
}
