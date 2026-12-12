// Moving items on the timeline (owner, 12 Dec 2026): the rules, shared by the Worker (which enforces them) and the
// browser (which previews them). Pure functions, no dependencies besides the engine, no clock: "today" is passed in.
//
// A move is one of:
//   { type: 'shift', task, by }            horizontal: `by` half-days on the timeline's Mon–Fri grid (+ is later)
//   { type: 'order', task, owner, order }  vertical: `order` is the whole queue of `owner` (asset ids, top first) with
//                                          `task` in its new place. `owner` other than the task's lane = reassigning.
//
// What a shift does:
//   - An auto-scheduled asset: the half-day it was dropped on becomes its earliest start (`earliest_start` +
//     `earliest_start_half`). If the engine already has it mid-way (a round delivered, or a stored current phase), the
//     earliest start no longer applies, so the drop sets `resume_from` + `resume_half` instead: its remaining work
//     starts no earlier than that. The engine then recalculates everything, so dependencies, the queue and time off
//     still apply and the bar may land later than the drop.
//   - The bar's start is what moves (the first planned half-day). Requested dates are never changed by a drag: they
//     are hidden (owner, 11 Dec 2026) and don't drive the plan.
//   - A row scheduled by hand (manual, target window, waiting on others): every bar shifts by `by` half-days on the
//     grid; its final date and feedback days move by the number of days its last bar's end moved.
//   - Onboarding moves with the person's start date (Settings), never by dragging.
//
// Who may move what (enforced in the Worker, src/api.js):
//   - Delivered ("done"): nobody. An asset whose final is delivered, or a row whose final is marked delivered.
//   - In progress: not done, and any of: an update recorded on it (a delivery, feedback, a file or link, or a delivery
//     waiting to be confirmed; declined and withdrawn ones don't count), a stored current phase or delivered segments
//     from the seed, or its first planned bar starts today or earlier.
//   - Not started: everything else (its first planned bar starts after today, nothing recorded).
//   - Not started → anyone with access moves it (applied at once, in History under their name; the owner is told).
//   - In progress → the Editor moves it after a second confirmation; anyone else sends a move request that the Editor
//     approves (applied then, recalculated at that moment) or declines.
//   - Reassigning to another person's lane: the Editor only.
//   - A reorder moves every item whose place in the queue changes: if any of them is in progress, the in-progress rule
//     applies to the whole reorder.
import { addDays, gridIndex, taskState } from './engine.js';

export const GRID_ORIGIN = '2026-11-30';
/** The date of a column on the Mon–Fri grid (the inverse of gridIndex). */
export function gridDate(col, origin = GRID_ORIGIN) {
  const week = Math.floor(col / 5);
  return addDays(origin, week * 7 + (col - week * 5));
}
/** Half-day position on the grid of a date (+ afternoon). */
export const gridHalf = (iso, half = 0) => gridIndex(iso, GRID_ORIGIN) * 2 + (half ? 1 : 0);
const fromHalf = (h) => ({ date: gridDate(Math.floor(h / 2)), half: ((h % 2) + 2) % 2 });

const MOVABLE_KINDS = new Set(['asset', 'manual', 'window', 'external']);

/**
 * Where an item stands for moving: 'done' | 'in_progress' | 'not_started'.
 * `planTask`: the plan's entry for it; `actuals`: every actual (any status); `today`: ISO date.
 */
export function moveState(task, planTask, actuals, today) {
  const mine = (actuals || []).filter((a) => a.task_id === task.id);
  const finalDelivered = mine.some((a) => a.status === 'confirmed' && a.phase === 'final' && a.event === 'delivered');
  if ((planTask && planTask.status === 'done') || finalDelivered) return 'done';
  const recorded = mine.some((a) => a.status === 'confirmed' || a.status === 'proposed');
  const seeded = !!(task.in_progress && task.in_progress.current_phase) || (task.done_segments || []).length > 0;
  const begun = !!(planTask && planTask.start && planTask.start <= today);
  return recorded || seeded || begun ? 'in_progress' : 'not_started';
}

export const STATE_LABEL = { done: 'Delivered', in_progress: 'In progress', not_started: 'Not started' };

/** The first planned half-day of an item (its bar's start), on the grid, or null. */
function startHalf(planTask) {
  const segs = ((planTask && planTask.segments) || []).filter((s) => s.type !== 'rng');
  if (!segs.length) return null;
  return Math.min(...segs.map((s) => gridHalf(s.date) + Math.round(Number(s.off || 0) * 2)));
}

class MoveError extends Error { constructor(message, status = 400) { super(message); this.name = 'MoveError'; this.status = status; } }
export { MoveError };

/**
 * Turn a move into the changes it makes. ctx = { tasks, plan, cal, actuals, today }.
 * Returns { op, task, kind, patches: [{ id, patch }] (column → value; the engine reads the same keys), changes:
 * [{ field, from, to }], affected: [task ids], dropped?: { date, half }, field?, label }.
 * Throws MoveError for a move that can't be made by anyone.
 */
export function resolveMove(op, ctx) {
  const { tasks, plan } = ctx;
  if (!op || typeof op !== 'object') throw new MoveError('Say what to move.');
  const task = tasks.find((t) => t.id === op.task && !t.archived_at);
  if (!task) throw new MoveError('That item isn’t on the schedule.', 404);
  if (task.kind === 'onboarding') throw new MoveError('Onboarding moves with the person’s start date (Settings).');
  if (!MOVABLE_KINDS.has(task.kind)) throw new MoveError('This row can’t be moved.');
  const p = plan.tasks[task.id];

  if (op.type === 'shift') {
    const by = Number(op.by);
    if (!Number.isInteger(by) || by === 0 || Math.abs(by) > 520) throw new MoveError('Move by whole half-days (up to a year).');
    if (task.kind === 'asset') {
      const from = startHalf(p);
      let to;
      if (op.to && op.to.date) to = { date: op.to.date, half: op.to.half ? 1 : 0 }; // a request keeps its exact drop
      else if (from == null) throw new MoveError('This asset isn’t scheduled yet, so there is no bar to move. Change its queue place or dependencies instead.');
      else to = fromHalf(Math.max(0, from + by));
      // A dropped holiday means the next working day, from the morning.
      if (ctx.cal && !ctx.cal.isWorking(to.date)) to = { date: ctx.cal.days[ctx.cal.at(to.date)], half: 0 };
      const midway = !!taskState(task, (ctx.actuals || []).filter((a) => a.status === 'confirmed'), ctx.cal || { next: (d) => d });
      const field = midway ? 'resume_from' : 'earliest_start';
      const halfKey = midway ? 'resume_half' : 'earliest_start_half';
      const was = { date: task[field] || null, half: task[halfKey] ? 1 : 0 };
      const label = midway ? 'Remaining work starts no earlier than' : 'Earliest start';
      return {
        op, task, kind: 'shift', field, dropped: to, affected: [task.id],
        patches: [{ id: task.id, patch: { [field]: to.date, [halfKey]: to.half } }],
        changes: [{ field: label, from: was.date ? halfLabel(was) : null, to: halfLabel(to) }],
        label: `${label} ${halfLabel(to)}`,
      };
    }
    const segs = task.segments || [];
    if (!segs.length) throw new MoveError('This row has no bars to move.');
    const moved = segs.map((s) => ({ ...s, ...shiftSeg(s, by) }));
    const endDay = (list) => Math.max(...list.map((s) => Math.floor((gridHalf(s.date) + Math.round(Number(s.off || 0) * 2) + Math.round(Number(s.len) * 2) - 1) / 2)));
    const days = endDay(moved) - endDay(segs);
    const shiftDay = (iso) => gridDate(gridIndex(iso, GRID_ORIGIN) + days);
    const patch = { segments: moved };
    const changes = [{ field: 'Bars', from: halfLabel({ date: segs[0].date, half: segs[0].off ? 1 : 0 }), to: halfLabel({ date: moved[0].date, half: moved[0].off ? 1 : 0 }) }];
    if (days && task.final) { patch.final = shiftDay(task.final); changes.push({ field: 'Final date', from: task.final, to: patch.final }); }
    if (days && (task.feedback_days || []).length) { patch.feedback_days = task.feedback_days.map(shiftDay).sort(); changes.push({ field: 'Feedback days', from: task.feedback_days.join(', '), to: patch.feedback_days.join(', ') }); }
    return { op, task, kind: 'shift', field: 'segments', affected: [task.id], patches: [{ id: task.id, patch }], changes, label: `Bars ${by > 0 ? 'later' : 'earlier'} by ${halfDaysText(by)}` };
  }

  if (op.type === 'order') {
    if (task.kind !== 'asset') throw new MoveError('Only auto-scheduled assets have a place in a queue.');
    const owner = String(op.owner || '');
    const lane = tasks.filter((t) => t.owner === owner && t.kind === 'asset' && !t.archived_at && t.id !== task.id)
      .sort((a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0));
    const expected = [...lane.map((t) => t.id), task.id];
    const order = Array.isArray(op.order) ? op.order.map(String) : [];
    if (order.length !== expected.length || new Set(order).size !== order.length || !order.every((id) => expected.includes(id))) {
      throw new MoveError('The queue changed. Look again and try once more.', 409);
    }
    const reassign = owner !== task.owner;
    const patches = [];
    const affected = [];
    const changes = [];
    order.forEach((id, i) => {
      const t = id === task.id ? task : lane.find((x) => x.id === id);
      const patch = {};
      if ((Number(t.priority) || 0) !== i + 1) patch.priority = i + 1;
      if (reassign && id === task.id) { patch.owner = owner; if (task.section === task.owner) patch.section = owner; }
      if (Object.keys(patch).length) {
        patches.push({ id, patch });
        affected.push(id);
        if ('priority' in patch) changes.push({ field: `${t.name}, place in the queue`, from: t.priority ?? null, to: i + 1 });
      }
    });
    if (!patches.length) throw new MoveError('Nothing moved.');
    if (reassign) changes.unshift({ field: 'Owner', from: task.owner, to: owner });
    return { op, task, kind: reassign ? 'reassign' : 'order', affected, patches, changes, label: reassign ? 'Moved to another person’s queue' : `Now #${order.indexOf(task.id) + 1} in the queue` };
  }
  throw new MoveError('Unknown kind of move.');
}

function shiftSeg(s, by) {
  const h = gridHalf(s.date) + Math.round(Number(s.off || 0) * 2) + by;
  const { date, half } = fromHalf(h);
  return { date, off: half ? 0.5 : 0 };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** "Tue, Jan 5" or "Tue, Jan 5 (afternoon)". */
export function halfLabel({ date, half }) {
  if (!date) return '—';
  const d = new Date(`${date}T12:00:00Z`);
  return `${DAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}${half ? ' (afternoon)' : ''}`;
}
export const halfDaysText = (by) => {
  const n = Math.abs(by) / 2;
  return `${n} ${n === 1 ? 'day' : 'days'}`;
};

/**
 * What happens when `user` makes this move: { action: 'apply' | 'confirm' | 'propose' } or { deny: reason }.
 *   apply    nothing affected is in progress: saved at once
 *   confirm  the Editor, and something affected is in progress: saved after the second confirmation
 *   propose  anyone else, and something affected is in progress: a move request for the Editor
 * `states`: { taskId: 'done' | 'in_progress' | 'not_started' }.
 */
export function movePermission(user, resolved, states) {
  if (!user) return { deny: 'Sign in first.' };
  if (states[resolved.task.id] === 'done') return { deny: 'Delivered items can’t be moved.' };
  if (resolved.kind === 'reassign' && !user.editor) return { deny: 'Only the schedule owner moves an item to another person.' };
  const inProgress = resolved.affected.some((id) => states[id] === 'in_progress');
  if (!inProgress) return { action: 'apply', in_progress: false };
  return { action: user.editor ? 'confirm' : 'propose', in_progress: true };
}

/** Every item's move state at once. */
export function moveStates(tasks, plan, actuals, today) {
  const out = {};
  for (const t of tasks) out[t.id] = moveState(t, plan.tasks[t.id], actuals, today);
  return out;
}

/** A copy of an engine model with these patches applied to its tasks (what a move would make). */
export function applyPatches(model, patches) {
  const byId = new Map(patches.map((x) => [x.id, x.patch]));
  return { ...model, tasks: model.tasks.map((t) => (byId.has(t.id) ? { ...t, ...byId.get(t.id) } : t)) };
}
