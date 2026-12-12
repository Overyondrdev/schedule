// The scheduling engine: a port of the reference scheduler (reference_scheduler.py in the handoff), shared by the
// Worker (it runs on every write and the plan is stored) and the browser (previews, ripples and what-ifs).
// Pure functions, no dependencies, no clock: the same input always gives the same plan.
//
// Rules (from the VP of Brand):
// - Every asset: Round 1 → 1 day feedback → Round 2 → 1 day feedback → Final. Feedback is one full working day: the
//   working day after a round is delivered. Work resumes the day after that.
// - The owner works on other tasks during a feedback day (feedback costs calendar time, not design time).
// - Working days are Mon–Fri minus holidays. Time is planned in half-days ("slots": slot = day index × 2 + 0|1).
// - Per person, each half-day goes to the highest-priority task whose next phase is ready, whose earliest start has
//   passed and whose dependencies are met.
// - Actuals beat the plan: a delivered round, feedback that came back (or is late) and a delivered final replace the
//   plan from that point; everything after them is recalculated.
//
// Where the reference hard-codes things, the data now says them (and the seed reproduces the reference exactly):
// - Each lane starts planning at its person's `plan_from` date, or after their onboarding (reference: Tom Dec 14,
//   the Sr. Brand Designer Jan 25 = the working day after five days of onboarding from Jan 18).
// - Lanes are planned in dependency order (a lane whose tasks wait on another lane's finals goes after it).
// - A task with no earliest start that waits on another lane's final starts the working day after that final.
// - Per-person time off (`person.time_off`: dates; owner, 12 Dec 2026): that person's lane plans no work on those
//   days and their capacity leaves them out. Office holidays stay on the shared calendar (feedback days skip them too);
//   a feedback day can fall on a day the designer is off, because feedback is the reviewer's time, not theirs.
// - Moving an item on the timeline (owner, 12 Dec 2026) works in half-days: `earliest_start_half` (1 = from the
//   afternoon of `earliest_start`) and, for an item the engine already has mid-way (a round delivered),
//   `resume_from` + `resume_half`: its remaining work starts no earlier than that half-day. Both are absent on every
//   row that was never moved, so the seed's finals are unchanged.

export const PHASES = ['round1', 'round2', 'final'];
const SHORT = { round1: 'r1', round2: 'r2', final: 'fin' };
export const DAY_MS = 86400000;

// ---------------------------------------------------------------- dates (ISO yyyy-mm-dd, UTC arithmetic)
export const parseIso = (s) => { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, m - 1, d); };
export const isoOf = (t) => new Date(t).toISOString().slice(0, 10);
export const addDays = (iso, n) => isoOf(parseIso(iso) + n * DAY_MS);
export const weekday = (iso) => new Date(parseIso(iso)).getUTCDay(); // 0 Sun … 6 Sat
export const isIso = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && isoOf(parseIso(s)) === s;
/** The Monday on or before a date. */
export const mondayOf = (iso) => addDays(iso, -((weekday(iso) + 6) % 7));

/** Working days (Mon–Fri minus holidays) from start to end inclusive. */
export function buildCalendar(holidays = [], start = '2026-11-30', end = '2028-12-29') {
  const hol = new Set(holidays);
  const days = [];
  for (let t = parseIso(start), e = parseIso(end); t <= e; t += DAY_MS) {
    const iso = isoOf(t);
    const wd = new Date(t).getUTCDay();
    if (wd >= 1 && wd <= 5 && !hol.has(iso)) days.push(iso);
  }
  const index = new Map(days.map((d, i) => [d, i]));
  /** Index of a working day; for a non-working date, the next working day (or the previous one with before=true). */
  const at = (iso, { before = false } = {}) => {
    if (index.has(iso)) return index.get(iso);
    let lo = 0;
    let hi = days.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (days[mid] < iso) lo = mid + 1; else hi = mid; }
    return before ? lo - 1 : lo;
  };
  return { days, index, at, isWorking: (iso) => index.has(iso), next: (iso) => days[at(iso) + (index.has(iso) ? 1 : 0)] };
}

// ---------------------------------------------------------------- actuals → current state of a task
/**
 * Where a task stands, from its confirmed actuals (newest wins) or, without any, from its stored `in_progress`.
 * Returns null (not started), { done, final } or { phase, ready_from, feedback: [iso], late: [bool] }.
 */
export function taskState(task, actuals, cal) {
  const acts = (actuals || []).filter((a) => a.task_id === task.id && (a.status || 'confirmed') === 'confirmed');
  const by = (phase, event) => acts.filter((a) => a.phase === phase && a.event === event).sort((a, b) => (a.date < b.date ? -1 : 1)).pop();
  const fin = by('final', 'delivered');
  const feedback = [];
  const late = [];
  for (const [i, phase] of ['round1', 'round2'].entries()) {
    const d = by(phase, 'delivered');
    if (!d) break;
    const planned = cal.next(d.date); // the full working day after delivery
    const fb = by(phase, 'feedback_received') || by(phase, 'feedback_late');
    feedback[i] = fb && fb.date > planned ? fb.date : planned;
    late[i] = !!fb && fb.date > planned;
  }
  if (fin) return { done: true, final: fin.date, feedback, late };
  if (feedback.length) {
    const phase = PHASES[feedback.length];
    return { phase, ready_from: cal.next(feedback[feedback.length - 1]), feedback, late, from_actuals: true };
  }
  if (task.in_progress && task.in_progress.current_phase) {
    return { phase: task.in_progress.current_phase, ready_from: task.in_progress.ready_from, feedback: task.feedback_history || [], late: [] };
  }
  return null;
}

// ---------------------------------------------------------------- one lane (the reference's schedule_lane)
/**
 * tasks: this lane's auto-scheduled tasks sorted by priority. `external`: finals ({id: slot}) and round-2 starts
 * ({id: slot}) of tasks in lanes already planned, for cross-lane dependencies. `off`: working-day indexes this
 * person doesn't work (their time off): no half-day of those days is given to any task.
 */
export function scheduleLane(tasks, cal, startSlot, { external = { finals: {}, r2: {} }, states = {}, off = null } = {}) {
  const slotOf = (iso) => cal.at(iso) * 2;
  const st = {};
  for (const t of tasks) {
    const e = t.effort || {};
    const w = [Number(e.round1) || 0, Number(e.round2) || 0, Number(e.final) || 0];
    const s = { w, phase: 0, left: w[0] * 2, ready: t.earliest_start ? slotOf(t.earliest_start) + (t.earliest_start_half ? 1 : 0) : 0, work: [], feedback: [], final: null, r2At: null };
    const state = states[t.id];
    if (state && state.done) {
      s.phase = 3;
      s.final = cal.at(state.final, { before: true }) * 2 + 2;
      s.r2At = -1;
    } else if (state) {
      const ph = PHASES.indexOf(state.phase);
      s.phase = ph; s.left = w[ph] * 2; s.ready = slotOf(state.ready_from);
      if (t.resume_from) s.ready = Math.max(s.ready, slotOf(t.resume_from) + (t.resume_half ? 1 : 0));
      if (ph >= 1) s.r2At = -1;
    }
    st[t.id] = s;
  }

  const depsOk = (t, slot) => {
    for (const d of t.depends_on || []) {
      const other = st[d.task];
      if (d.type === 'after_final') {
        const fin = other ? other.final : external.finals[d.task];
        if (fin == null || fin > slot) return false;
      } else if (d.type === 'after_round2_started') {
        if (other) { if (other.phase < 2) return false; }
        else { const at = external.r2[d.task]; if (at == null || at > slot) return false; }
      }
    }
    return true;
  };

  const total = cal.days.length * 2;
  for (let slot = startSlot; slot < total; slot++) {
    if (off && off.has(slot >> 1)) continue; // away that day
    let open = false;
    for (const t of tasks) {
      const s = st[t.id];
      if (s.phase <= 2) open = true;
      if (s.phase > 2 || s.ready > slot || !depsOk(t, slot)) continue;
      s.work.push([slot, PHASES[s.phase]]);
      s.left -= 1;
      while (s.phase <= 2 && s.left <= 0) {
        if (s.phase === 2) { s.final = slot + 1; s.phase = 3; break; }
        const fbDay = Math.floor(slot / 2) + 1; // next full working day
        s.feedback.push(fbDay);
        s.ready = (fbDay + 1) * 2;
        s.phase += 1;
        if (s.phase === 2) s.r2At = slot + 1;
        s.left = s.w[s.phase] * 2;
      }
      break; // one task per half-day
    }
    if (!open) break;
  }
  return st;
}

// ---------------------------------------------------------------- the whole plan
const AUTO = (t) => (t.kind || 'asset') === 'asset' && !t.archived_at;

/** Lane start: the person's plan_from, or the working day after their onboarding, whichever is later. */
function laneStart(person, tasks, cal) {
  let slot = 0;
  if (person && person.plan_from) slot = cal.at(person.plan_from) * 2;
  for (const t of tasks) {
    if (t.kind === 'onboarding' && t.owner === (person && person.id) && t.fixed && t.fixed.start) {
      slot = Math.max(slot, (cal.at(t.fixed.start) + Number(t.fixed.days || 0)) * 2);
    }
  }
  return slot;
}

/** A person's time off as a Set of working-day indexes (dates that aren't working days anyway are ignored). */
export function offDays(person, cal) {
  const out = new Set();
  for (const d of (person && person.time_off) || []) if (cal.isWorking(d)) out.add(cal.index.get(d));
  return out;
}

/** Lanes ordered so that a lane comes after the lanes it depends on (stable: people order, then first seen). */
function laneOrder(owners, tasks) {
  const ownerOf = new Map(tasks.map((t) => [t.id, t.owner]));
  const needs = new Map(owners.map((o) => [o, new Set()]));
  for (const t of tasks) {
    for (const d of t.depends_on || []) {
      const o = ownerOf.get(d.task);
      if (o && o !== t.owner && needs.has(t.owner)) needs.get(t.owner).add(o);
    }
  }
  const out = [];
  const seen = new Set();
  const visit = (o, stack = new Set()) => {
    if (seen.has(o) || stack.has(o)) return;
    stack.add(o);
    for (const n of needs.get(o) || []) visit(n, stack);
    seen.add(o); out.push(o);
  };
  owners.forEach((o) => visit(o));
  return out;
}

/** Position on a Mon–Fri grid (weekends take no space; holidays do), as the timeline draws it. */
export const gridIndex = (iso, origin = '2026-11-30') => {
  const days = Math.round((parseIso(iso) - parseIso(origin)) / DAY_MS);
  return Math.floor(days / 7) * 5 + Math.min((weekday(iso) + 6) % 7, 4);
};

/** Consecutive work slots of one phase → segments, split where the grid skips a day (a holiday). */
function segmentsOf(work, cal) {
  const segs = [];
  let cur = null;
  for (const [slot, phase] of work) {
    const day = Math.floor(slot / 2);
    const contiguous = cur && cur.phase === phase && slot === cur.end &&
      (slot % 2 === 1 || gridIndex(cal.days[day]) - gridIndex(cal.days[day - 1]) === 1);
    if (contiguous) { cur.end = slot + 1; continue; }
    cur = { phase, start: slot, end: slot + 1 };
    segs.push(cur);
  }
  return segs.map((s) => ({ date: cal.days[Math.floor(s.start / 2)], off: (s.start % 2) / 2, len: (s.end - s.start) / 2, type: SHORT[s.phase] }));
}

/** Working days from a to b (b − a in working-day index; a non-working date counts as the working day before it). */
export function workingDaysBetween(cal, a, b) {
  return cal.at(b, { before: true }) - cal.at(a, { before: true });
}

/**
 * The plan for a whole model:
 *   model = { calendar: { holidays, flagged }, people: [...], tasks: [...], actuals: [...] }
 * Returns { tasks: { id: {...} }, warnings: [...], lanes: [owner ids in planning order] }.
 */
export function computePlan(model) {
  const holidays = (model.calendar && model.calendar.holidays) || [];
  const dates = [];
  for (const t of model.tasks || []) {
    for (const k of ['earliest_start', 'requested_date']) if (t[k]) dates.push(t[k]);
    for (const s of t.segments || []) dates.push(s.date || s.start);
    if (t.fixed && t.fixed.start) dates.push(t.fixed.start);
  }
  for (const p of model.people || []) if (p.plan_from) dates.push(p.plan_from);
  const first = dates.filter(isIso).sort()[0] || '2026-11-30';
  const calStart = mondayOf(first < '2026-11-30' ? first : '2026-11-30');
  const cal = buildCalendar(holidays, calStart, addDays(calStart, 365 * 2 + 30));
  const tasks = (model.tasks || []).filter((t) => !t.archived_at);
  const people = model.people || [];
  const personOf = new Map(people.map((p) => [p.id, p]));
  const states = {};
  for (const t of tasks.filter(AUTO)) states[t.id] = taskState(t, model.actuals, cal);

  const lanes = new Map();
  for (const t of tasks.filter(AUTO)) {
    if (!lanes.has(t.owner)) lanes.set(t.owner, []);
    lanes.get(t.owner).push(t);
  }
  for (const list of lanes.values()) list.sort((a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0));
  const owners = [...people.map((p) => p.id).filter((id) => lanes.has(id)), ...[...lanes.keys()].filter((o) => !personOf.has(o))];
  const order = laneOrder(owners, tasks.filter(AUTO));

  const external = { finals: {}, r2: {} };
  const out = {};
  const loads = new Map(); // person → Map(dayIndex → days of work)
  const addLoad = (person, day, amount) => {
    if (!loads.has(person)) loads.set(person, new Map());
    const m = loads.get(person);
    m.set(day, (m.get(day) || 0) + amount);
  };

  for (const owner of order) {
    const list = lanes.get(owner).map((t) => ({ ...t }));
    const ids = new Set(list.map((t) => t.id));
    for (const t of list) {
      if (t.earliest_start) continue;
      const cross = (t.depends_on || []).filter((d) => !ids.has(d.task) && d.type === 'after_final');
      const fins = cross.map((d) => external.finals[d.task]);
      if (cross.length && fins.every((f) => f != null)) t.earliest_start = cal.days[Math.floor((Math.max(...fins) - 1) / 2) + 1];
    }
    const off = offDays(personOf.get(owner), cal);
    const st = scheduleLane(list, cal, laneStart(personOf.get(owner), tasks, cal), { external, states, off: off.size ? off : null });
    for (const t of list) {
      const s = st[t.id];
      const state = states[t.id];
      if (s.final != null) external.finals[t.id] = s.final;
      if (s.r2At != null) external.r2[t.id] = s.r2At;
      for (const [slot] of s.work) addLoad(owner, Math.floor(slot / 2), 0.5);
      const finalDay = s.final != null ? Math.floor((s.final - 1) / 2) : null;
      const final = finalDay != null ? cal.days[finalDay] : null;
      const plannedFb = s.feedback.map((d) => cal.days[d]);
      const feedback = [...((state && state.feedback) || []), ...plannedFb].slice(0, 2);
      const segments = segmentsOf(s.work, cal);
      const extra = Number(t.high_end_extra_days) || 0;
      let rangeEnd = null;
      if (extra > 0 && finalDay != null && !(state && state.done)) {
        segments.push({ date: cal.days[finalDay + 1], off: 0, len: extra, type: 'rng' });
        rangeEnd = cal.days[finalDay + extra];
      }
      const lastOf = (ph) => { const w = s.work.filter(([, p]) => p === ph); return w.length ? cal.days[Math.floor(w[w.length - 1][0] / 2)] : null; };
      const firstOf = (ph) => { const w = s.work.find(([, p]) => p === ph); return w ? cal.days[Math.floor(w[0] / 2)] : null; };
      const status = state && state.done ? 'done' : final == null ? 'unscheduled' : state ? 'in_progress' : 'planned';
      const variance = t.requested_date && final ? workingDaysBetween(cal, t.requested_date, final) : null;
      out[t.id] = {
        id: t.id, owner, status, final, range_end: rangeEnd, feedback, late_feedback: (state && state.late) || [], segments,
        start: segments.length ? segments[0].date : null,
        rounds: {
          round1: { start: firstOf('round1'), delivered: lastOf('round1') },
          round2: { start: firstOf('round2'), delivered: lastOf('round2') },
          final: { start: firstOf('final'), delivered: final },
        },
        current_phase: state && !state.done ? state.phase : null,
        requested: t.requested_date || null, variance, late: variance != null && variance > 0,
        earliest_start: t.earliest_start || null, earliest_start_half: t.earliest_start_half ? 1 : 0,
        resume_from: t.resume_from || null, resume_half: t.resume_half ? 1 : 0,
      };
    }
  }

  // Rows that are not auto-scheduled: drawn as stored. Their segments count towards their owner's load.
  const WORK = new Set(['r1', 'r2', 'fin', 'onb']);
  for (const t of tasks.filter((x) => !AUTO(x))) {
    let segments = (t.segments || []).map((s) => ({ date: s.date || s.start, off: Number(s.off ?? s.offset_days ?? 0), len: Number(s.len ?? s.days ?? 0), type: s.type }));
    if (t.kind === 'onboarding' && t.fixed && t.fixed.start && !segments.length) segments = [{ date: t.fixed.start, off: 0, len: Number(t.fixed.days) || 0, type: 'onb' }];
    for (const s of segments) {
      if (!WORK.has(s.type) || !personOf.has(t.owner)) continue;
      let slot = cal.at(s.date) * 2 + Math.round(s.off * 2);
      for (let k = 0; k < Math.round(s.len * 2); k++, slot++) addLoad(t.owner, Math.floor(slot / 2), 0.5);
    }
    const variance = t.requested_date && t.final ? workingDaysBetween(cal, t.requested_date, t.final) : null;
    out[t.id] = {
      id: t.id, owner: t.owner, status: t.kind === 'window' ? 'window' : t.kind === 'external' ? 'waiting' : 'manual',
      final: t.final || null, feedback: t.feedback_days || [], segments, start: segments.length ? segments.map((s) => s.date).sort()[0] : null,
      end: segments.length ? segments.map((s) => cal.days[Math.min(cal.days.length - 1, cal.at(s.date) + Math.max(0, Math.ceil(s.off + s.len) - 1))]).sort().pop() : null,
      requested: t.requested_date || null, variance, late: variance != null && variance > 0,
    };
  }

  const warnings = [];
  for (const t of tasks.filter(AUTO)) if (out[t.id] && out[t.id].status === 'unscheduled') warnings.push({ type: 'unscheduled', task: t.id });
  warnings.push(...capacityWarnings(people, loads, cal));
  return { tasks: out, warnings, lanes: order, calendar_start: calStart };
}

/**
 * Overbooked windows: per person and working week (Mon–Fri), the days of work planned against the working days they
 * have (× capacity, from their start date, without their time off). Back-to-back overbooked weeks join into one window.
 */
export function capacityWarnings(people, loads, cal) {
  const out = [];
  for (const p of people) {
    const m = loads.get(p.id);
    if (!m) continue;
    const cap = p.capacity == null ? 1 : Number(p.capacity);
    const away = new Set(p.time_off || []);
    const weeks = new Map();
    for (const [day, amount] of [...m.entries()].sort((a, b) => a[0] - b[0])) {
      const wk = mondayOf(cal.days[day]);
      if (!weeks.has(wk)) weeks.set(wk, { week: wk, demand: 0, first: cal.days[day], last: cal.days[day] });
      const w = weeks.get(wk);
      w.demand += amount; w.last = cal.days[day];
    }
    for (const w of weeks.values()) {
      let avail = 0;
      for (let i = 0; i < 5; i++) {
        const d = addDays(w.week, i);
        if (cal.isWorking(d) && (!p.start || d >= p.start) && !away.has(d)) avail += cap;
      }
      w.available = avail;
      w.over = w.demand > avail + 1e-9;
    }
    let run = null;
    const flush = () => { if (run) out.push(run); run = null; };
    for (const w of [...weeks.values()].sort((a, b) => (a.week < b.week ? -1 : 1))) {
      if (!w.over) { flush(); continue; }
      // Weeks in between with no working days at all (an office closure) don't break a run.
      const gapOk = run && workingDaysBetween(cal, run.last_week, w.week) <= 5;
      if (!gapOk) flush();
      if (!run) run = { type: 'overbooked', person: p.id, from: w.first, to: w.last, demand: 0, available: 0, weeks: [], last_week: w.week };
      run.to = w.last; run.demand += w.demand; run.available += w.available; run.last_week = w.week;
      run.weeks.push({ week: w.week, demand: w.demand, available: w.available });
    }
    flush();
  }
  return out.map(({ last_week, ...r }) => r);
}

/** What moved between two plans: [{ id, field, from, to, days }] (days = working days later, + is later). */
export function diffPlans(before, after, cal) {
  const moves = [];
  const fields = [['final', 'Final'], ['range_end', 'High end']];
  for (const [id, b] of Object.entries(before.tasks || {})) {
    const a = (after.tasks || {})[id];
    if (!a) continue;
    for (const [f] of fields) {
      if ((b[f] || null) === (a[f] || null)) continue;
      const days = b[f] && a[f] ? workingDaysBetween(cal, b[f], a[f]) : null;
      moves.push({ id, field: f, from: b[f] || null, to: a[f] || null, days });
    }
    if (JSON.stringify(b.feedback) !== JSON.stringify(a.feedback)) moves.push({ id, field: 'feedback', from: b.feedback, to: a.feedback, days: null });
  }
  return moves;
}

/** The calendar a plan was computed on (for diffs and labels in the browser). */
export function calendarFor(model) {
  const holidays = (model.calendar && model.calendar.holidays) || [];
  return buildCalendar(holidays, '2026-11-30', '2029-01-31');
}

// ---------------------------------------------------------------- website V2 plan (its own 10-week timeline)
/** Review days of a phase: two one-day reviews in its last week (the reference: 3 and 1 working days before the end). */
export function v2Reviews(phase, cal) {
  if (!phase.reviews || !phase.end) return [];
  const end = cal.at(phase.end, { before: true });
  return [cal.days[end - 3], cal.days[end - 1]].filter(Boolean);
}
