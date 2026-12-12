// What a move does to the whole schedule, in plain words (owner, 12 Dec 2026: "tell what's gained by moving the task
// and what's affected ... a real picture of what the move will do to the overall schedule"). Pure functions over the
// engine's plan before and after the move; the browser (move preview, second confirmation, move requests) and the
// Worker (the move-request email) share them. No clock, no DOM.
//
// impactOf() returns:
//   headline  { text, tone: 'sooner' | 'later' | 'same' | 'unscheduled' }  one sentence about the moved item
//   why       a sentence, or null: why it lands later than where it was dropped (a dependency, time off, the lane's
//             start, an office closure, or the queue)
//   gains     [{ kind, text, items? }]  items finishing sooner, capacity relief, key dates and requested dates now met
//   affects   [{ kind, text, items? }]  items finishing later (by lane, worst first), key dates now missed, capacity
//             worse or new, items in progress that move
//   net       one line: how many items sooner and later, and the overall finish (the last final in the plan)
//   lanes     [{ owner, name, items: [{ id, name, from, to, days, in_progress }] }]  every date change, by lane
//   onlyThis  nothing but the moved item changes; nothing: no final date changes at all
import { workingDaysBetween } from './engine.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const shortDate = (iso) => { if (!iso) return '—'; const [, m, d] = iso.split('-').map(Number); return `${MONTHS[m - 1]} ${d}`; };
export const wdays = (n) => `${Math.abs(n)} working ${Math.abs(n) === 1 ? 'day' : 'days'}`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const range = (list) => { const a = Math.min(...list); const b = Math.max(...list); return a === b ? wdays(a) : `${a}–${b} working days`; };

/** Final-date changes between two plans: [{ id, from, to, days }] (days: + later, − sooner; null if unscheduled). */
export function finalChanges(before, after, cal) {
  const out = [];
  for (const [id, b] of Object.entries(before.tasks || {})) {
    const a = (after.tasks || {})[id];
    if (!a || (b.final || null) === (a.final || null)) continue;
    out.push({ id, from: b.final || null, to: a.final || null, days: b.final && a.final ? workingDaysBetween(cal, b.final, a.final) : null });
  }
  return out;
}

/** The last final date of a plan (the overall finish). */
export const overallFinish = (plan) => Object.values(plan.tasks || {}).map((t) => t.final).filter(Boolean).sort().pop() || null;

/** Per person: how many days of planned work go past the working days they have, in overbooked windows. */
export function overCapacity(plan) {
  const out = {};
  for (const w of (plan.warnings || []).filter((x) => x.type === 'overbooked')) out[w.person] = (out[w.person] || 0) + Math.max(0, w.demand - w.available);
  for (const k of Object.keys(out)) out[k] = Math.round(out[k] * 2) / 2;
  return out;
}

/** Key dates an item can cross: milestones (by their date, or end), and office closures (runs of holidays). */
export function keyDates(milestones, holidays, cal) {
  const out = (milestones || []).filter((m) => !m.archived_at).map((m) => ({ name: m.name, date: m.end || m.date, kind: 'milestone' }));
  const runs = [];
  for (const h of [...(holidays || [])].sort()) {
    const last = runs[runs.length - 1];
    // Back-to-back holidays (weekends between don't break a run) are one closure.
    if (last && cal && cal.next(last.to) > h) last.to = h; else runs.push({ from: h, to: h });
  }
  for (const r of runs) out.push({ name: 'the office closure', date: r.from, end: r.to, kind: 'closed' });
  return out;
}
/** Key dates an item's final now misses (was on or before, now after), and ones it now makes. */
export function crossings(change, dates) {
  const missed = [];
  const made = [];
  if (!change.from || !change.to) return { missed, made };
  for (const k of dates) {
    // A closure is crossed when the final moves from before it to after it (and the reverse).
    const was = k.kind === 'closed' ? change.from < k.date : change.from <= k.date;
    const now = k.kind === 'closed' ? change.to < k.date : change.to <= k.date;
    if (was && !now) missed.push(k); else if (!was && now) made.push(k);
  }
  return { missed, made };
}

/**
 * Why the moved item starts later than where it was dropped. ctx: { task, dropped: { date, half }, landed: { date,
 * half }, after (plan), tasks, people, holidays, names (id → name) }. Returns a sentence or null.
 */
export function whyLater({ task, dropped, landed, after, tasks, people, holidays }) {
  if (!dropped || !landed || landed.date < dropped.date || (landed.date === dropped.date && landed.half <= dropped.half)) return null;
  const nameOf = (id) => (tasks.find((t) => t.id === id) || { name: id }).name;
  const person = (people || []).find((p) => p.id === task.owner);
  const who = person ? person.name : 'this lane';
  // 1. A dependency that isn't met before the landing.
  for (const d of task.depends_on || []) {
    const o = after.tasks[d.task];
    if (!o) continue;
    if (d.type === 'after_final' && o.final && o.final >= dropped.date) return `It waits for the ${nameOf(d.task)} final (${shortDate(o.final)}).`;
    const r2 = o.rounds && o.rounds.round2 && o.rounds.round2.start;
    if (d.type === 'after_round2_started' && r2 && r2 > dropped.date) return `It waits for ${nameOf(d.task)} to reach Round 2 (${shortDate(r2)}).`;
  }
  // 2. The person is away on the dropped day (or between it and the landing).
  const away = ((person && person.time_off) || []).filter((d) => d >= dropped.date && d < landed.date).sort();
  if (away.length) return `It can’t start before ${shortDate(landed.date)} because ${who} is away ${away.length === 1 ? shortDate(away[0]) : `${shortDate(away[0])}–${shortDate(away[away.length - 1])}`}.`;
  // 3. The lane doesn't plan that early (a start date or onboarding).
  if (person && person.plan_from && person.plan_from > dropped.date) return `${who}’s lane plans from ${shortDate(person.plan_from)}.`;
  // 4. An office closure in between.
  const closed = (holidays || []).filter((d) => d >= dropped.date && d < landed.date).sort();
  if (closed.length) return `The office is closed ${closed.length === 1 ? shortDate(closed[0]) : `${shortDate(closed[0])}–${shortDate(closed[closed.length - 1])}`}.`;
  // 5. Otherwise the queue: higher-priority work comes first.
  return `${who} has higher-priority work in the queue until ${shortDate(landed.date)}.`;
}

/**
 * The whole picture. ctx = { task (moved), before, after (plans), cal, tasks, people, milestones, holidays, states
 * ({ id: move state }), dropped, landed, showCapacity (the Editor only), showRequested (owner setting), label (what was
 * changed, e.g. "Earliest start Wed, Jan 27") }.
 */
export function impactOf(ctx) {
  const { task, before, after, cal, tasks, people } = ctx;
  const nameOf = (id) => (tasks.find((t) => t.id === id) || { name: id }).name;
  const laneOf = (id) => (after.tasks[id] && after.tasks[id].owner) || (tasks.find((t) => t.id === id) || {}).owner;
  const personName = (id) => (id === 'external' ? 'Waiting on others' : ((people || []).find((p) => p.id === id) || { name: id }).name);
  const states = ctx.states || {};
  const changes = finalChanges(before, after, cal).map((c) => ({ ...c, name: nameOf(c.id), lane: laneOf(c.id), in_progress: states[c.id] === 'in_progress' }));
  const mine = changes.find((c) => c.id === task.id);
  const others = changes.filter((c) => c.id !== task.id);

  // Headline: the moved item.
  let headline;
  const was = (before.tasks[task.id] || {}).final;
  if (mine && !mine.to) headline = { tone: 'unscheduled', text: `${task.name} can’t be scheduled after this move.` };
  else if (mine && mine.days > 0) headline = { tone: 'later', text: `${task.name} finishes ${wdays(mine.days)} later (${shortDate(mine.from)} → ${shortDate(mine.to)}).` };
  else if (mine && mine.days < 0) headline = { tone: 'sooner', text: `${task.name} finishes ${wdays(mine.days)} sooner (${shortDate(mine.from)} → ${shortDate(mine.to)}).` };
  else headline = { tone: 'same', text: was ? `${task.name} still finishes ${shortDate(was)}.` : `${task.name} has no final date.` };

  const why = whyLater({ task, dropped: ctx.dropped, landed: ctx.landed, after, tasks, people, holidays: ctx.holidays });

  const gains = [];
  const affects = [];
  const sooner = changes.filter((c) => c.days != null && c.days < 0).sort((a, b) => a.days - b.days);
  const later = changes.filter((c) => c.days == null || c.days > 0).sort((a, b) => (b.days ?? 1e9) - (a.days ?? 1e9));
  const soonerOthers = sooner.filter((c) => c.id !== task.id);
  const laterOthers = later.filter((c) => c.id !== task.id);
  if (soonerOthers.length) gains.push({ kind: 'sooner', text: `${plural(soonerOthers.length, 'other item finishes', 'other items finish')} sooner`, items: soonerOthers });
  if (laterOthers.length) {
    const byLane = new Map();
    for (const c of laterOthers) { if (!byLane.has(c.lane)) byLane.set(c.lane, []); byLane.get(c.lane).push(c); }
    const groups = [...byLane.entries()].map(([lane, items]) => ({ lane, name: personName(lane), items })).sort((a, b) => (b.items[0].days ?? 1e9) - (a.items[0].days ?? 1e9));
    affects.push({ kind: 'later', text: `${plural(laterOthers.length, 'other item finishes', 'other items finish')} later`, groups });
  }

  // Key dates crossed (milestones and office closures).
  const dates = keyDates(ctx.milestones, ctx.holidays, cal);
  for (const c of changes) {
    const { missed, made } = crossings(c, dates);
    for (const k of missed) affects.push({ kind: 'key_date', text: k.kind === 'closed' ? `${c.name} now finishes after the office closure (${shortDate(k.date)}–${shortDate(k.end)})` : `${c.name} now finishes after ${k.name} (${shortDate(k.date)})` });
    for (const k of made) gains.push({ kind: 'key_date', text: k.kind === 'closed' ? `${c.name} now finishes before the office closure (${shortDate(k.date)})` : `${c.name} now finishes before ${k.name} (${shortDate(k.date)})` });
  }

  // Requested dates (only where the viewer may see them: the owner, with the setting on).
  if (ctx.showRequested) {
    for (const c of changes) {
      const req = (tasks.find((t) => t.id === c.id) || {}).requested_date;
      if (!req || !c.from || !c.to) continue;
      if (c.from > req && c.to <= req) gains.push({ kind: 'requested', text: `${c.name} now meets its requested date (${shortDate(req)})` });
      if (c.from <= req && c.to > req) affects.push({ kind: 'requested', text: `${c.name} now misses its requested date (${shortDate(req)})` });
    }
  }

  // Capacity (the Editor only).
  if (ctx.showCapacity) {
    const b = overCapacity(before);
    const a = overCapacity(after);
    for (const p of new Set([...Object.keys(b), ...Object.keys(a)])) {
      const x = b[p] || 0;
      const y = a[p] || 0;
      if (x === y) continue;
      const who = personName(p);
      if (y < x) gains.push({ kind: 'capacity', text: y === 0 ? `${who} is no longer over capacity (was ${x} days over)` : `${who}: over capacity by ${y} days instead of ${x}` });
      else affects.push({ kind: 'capacity', text: x === 0 ? `${who} is now over capacity by ${y} days` : `${who}: over capacity by ${y} days instead of ${x}` });
    }
  }

  // Items in progress that move.
  const touched = changes.filter((c) => c.in_progress && c.id !== task.id);
  if (touched.length) affects.push({ kind: 'in_progress', text: `${plural(touched.length, 'item in progress moves', 'items in progress move')}: ${touched.map((c) => c.name).join(', ')}` });

  // Net, with the overall finish.
  const parts = [];
  if (sooner.length) parts.push(`${plural(sooner.length, 'item', 'items')} sooner by ${range(sooner.map((c) => -c.days))}`);
  if (later.length) {
    const known = later.filter((c) => c.days != null).map((c) => c.days);
    parts.push(`${plural(later.length, 'item', 'items')} later${known.length ? ` by ${range(known)}` : ''}`);
  }
  const f0 = overallFinish(before);
  const f1 = overallFinish(after);
  const fd = f0 && f1 ? workingDaysBetween(cal, f0, f1) : 0;
  const finish = !fd ? `Overall finish unchanged (${shortDate(f1)}).` : `Overall finish ${wdays(fd)} ${fd > 0 ? 'later' : 'sooner'} (${shortDate(f0)} → ${shortDate(f1)}).`;
  const net = `${parts.length ? `Net: ${parts.join(', ')}.` : 'Net: no final date changes.'} ${finish}`;

  const lanes = [];
  const seen = new Map();
  for (const c of changes) {
    if (!seen.has(c.lane)) { const g = { owner: c.lane, name: personName(c.lane), items: [] }; seen.set(c.lane, g); lanes.push(g); }
    seen.get(c.lane).items.push(c);
  }
  for (const g of lanes) g.items.sort((a, b) => Math.abs(b.days ?? 1e9) - Math.abs(a.days ?? 1e9));

  return {
    headline, why, gains, affects, net, lanes, label: ctx.label || null,
    onlyThis: !others.length, nothing: !changes.length, overall: { from: f0, to: f1, days: fd },
  };
}

/** The same picture as plain text (emails, inbox notes). */
export function impactText(imp) {
  const lines = [imp.headline.text];
  if (imp.why) lines.push(imp.why);
  if (imp.onlyThis) lines.push(imp.nothing ? 'No final date changes.' : 'Only this item moves. Nothing else changes.');
  const item = (c) => `${c.name} ${c.days == null ? 'can’t be scheduled' : `${c.days > 0 ? '+' : '−'}${wdays(c.days)} (${shortDate(c.to)})`}${c.in_progress ? ', in progress' : ''}`;
  if (imp.gains.length) { lines.push('', 'What you gain:'); for (const g of imp.gains) lines.push(`- ${g.text}${g.items ? `: ${g.items.map(item).join('; ')}` : ''}`); }
  if (imp.affects.length) {
    lines.push('', 'What it affects:');
    for (const a of imp.affects) lines.push(`- ${a.text}${a.groups ? `: ${a.groups.map((g) => `${g.name}: ${g.items.map(item).join('; ')}`).join(' · ')}` : ''}`);
  }
  lines.push('', imp.net);
  return lines.join('\n');
}
