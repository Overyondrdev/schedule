// Seed import: turns a schedule seed (the handoff's schedule-seed.json format) into the app's records. Pure, so the
// Editor's in-app import (POST /api/import), the staging sample and the tests all use the same code.
//
// Idempotent by design: every record gets a stable id (the seed's id, or a slug of its group and name), and the
// database import inserts with INSERT OR IGNORE, so importing the same seed twice changes nothing and never overwrites
// what the Editor has changed since.
//
// Optional `extras` (not part of the handoff seed format): { done_segments:
// {taskId: [[date, off, len]]}, sections: {key: title}, section_order: [key], plan_from: {personId: date} }.
import { addDays, isIso, weekday } from '../public/js/engine.js';


export const slug = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_-]+/g, '-').slice(0, 48) || 'item';

/** The Monday after a date (planning starts the Monday after the schedule's "as of" date, as the reference does). */
export function mondayAfter(iso) {
  const wd = weekday(iso);
  return addDays(iso, wd === 1 ? 7 : ((8 - wd) % 7) || 7);
}

const num = (v) => (v == null || v === '' ? null : Number(v));
const seg = (s) => ({ date: s.start || s.date, off: Number(s.offset_days ?? s.off ?? 0), len: Number(s.days ?? s.len ?? 0), type: String(s.type || 'r1') });

/** seed (+ extras) → { settings, people, sections, tasks, milestones, v2 } (all plain objects). */
export function seedToRecords(seed, extras = {}) {
  if (!seed || typeof seed !== 'object' || !Array.isArray(seed.people) || !Array.isArray(seed.tasks_auto_scheduled)) {
    throw new Error('Not a schedule seed: it needs people and tasks_auto_scheduled.');
  }
  const asOf = (seed.meta && seed.meta.as_of) || null;
  const settings = {
    title: (seed.meta && seed.meta.title) || 'Brand asset delivery schedule',
    as_of: asOf,
    timezone: (seed.meta && seed.meta.timezone) || null,
    holidays: ((seed.calendar && seed.calendar.holidays) || []).filter(isIso).sort(),
    flagged: ((seed.calendar && seed.calendar.counted_as_working_but_flag) || []).map((f) => {
      const [date, ...rest] = String(f).split(' ');
      return { date, name: rest.join(' ') };
    }).filter((f) => isIso(f.date)),
  };

  const people = seed.people.map((p, i) => ({
    id: String(p.id), name: String(p.name || p.id), role_label: String(p.role || ''),
    start: isIso(p.start) ? p.start : null, start_is_estimate: p.start_is_estimate ? 1 : 0,
    capacity: p.capacity == null ? 1 : Number(p.capacity),
    // The lane plans from here (the reference: the Monday after the as-of date for people already working).
    plan_from: (extras.plan_from && extras.plan_from[p.id]) || (!p.start && asOf ? mondayAfter(asOf) : null),
    sort: i,
  }));


  const tasks = [];
  const done = extras.done_segments || {};
  seed.tasks_auto_scheduled.forEach((t, i) => {
    const onboarding = t.kind === 'onboarding';
    tasks.push({
      id: String(t.id), name: String(t.name), owner: String(t.owner), kind: onboarding ? 'onboarding' : 'asset',
      section: String(t.owner),
      note: t.note || '',
      effort: t.effort_days ? { round1: num(t.effort_days.round1) || 0, round2: num(t.effort_days.round2) || 0, final: num(t.effort_days.final) || 0 } : null,
      priority: t.priority == null ? null : Number(t.priority),
      earliest_start: isIso(t.earliest_start) ? t.earliest_start : null,
      requested_date: isIso(t.requested_date) ? t.requested_date : null,
      high_end_extra_days: num(t.high_end_extra_days),
      in_progress: t.in_progress ? { current_phase: t.in_progress.current_phase, ready_from: t.in_progress.ready_from } : null,
      feedback_history: Array.isArray(t.feedback_history) ? t.feedback_history.filter(isIso) : [],
      depends_on: (t.depends_on || []).map((d) => ({ task: String(d.task), type: String(d.type) })),
      fixed: onboarding && t.fixed ? { start: t.fixed.start, days: Number(t.fixed.days) || 0 } : null,
      done_segments: (done[t.id] || []).map(([date, off, len]) => ({ date, off, len, type: 'done' })),
      review_every_days: null,
      sort: i,
    });
  });

  // Manual groups: target windows, website work and waiting-on-others get their own sections; any other group (the
  // VP of Brand's own work) joins its owner's lane.
  const manualGroups = { website_v1_5: 'website', target_windows: 'windows', external_waits: 'external' };
  let sort = 1000;
  for (const [group, list] of Object.entries(seed.tasks_manual || {})) {
    for (const t of list || []) {
      const section = manualGroups[group] || String(t.owner || 'vp');
      const kind = t.kind === 'window' ? 'window' : t.kind === 'external' ? 'external' : 'manual';
      const cadence = /review every (\d+) days?/i.exec(t.note || '');
      tasks.push({
        id: t.id ? String(t.id) : `${section}-${slug(t.name)}`, name: String(t.name), owner: String(t.owner || 'vp'), kind, section,
        note: t.note || '', effort: null, priority: null, earliest_start: null, requested_date: null, high_end_extra_days: null,
        in_progress: null, feedback_history: [], depends_on: [], fixed: null,
        segments: (t.segments || []).map(seg), feedback_days: (t.feedback_days || []).filter(isIso), final: isIso(t.final) ? t.final : null,
        label: t.label || null, review_every_days: cadence ? Number(cadence[1]) : null, done_segments: [], sort: sort++,
      });
    }
  }

  const milestones = (seed.milestones || []).map((m, i) => ({
    id: m.id ? String(m.id) : `ms-${slug(m.name)}`, date: m.date, end: isIso(m.end) ? m.end : null, name: String(m.name),
    soft: /estimate/i.test(m.name) ? 1 : 0, sort: i,
  }));

  const v2 = (seed.website_v2 || []).map((p, i) => ({
    id: p.id ? String(p.id) : `v2-${slug(p.phase)}`, phase: String(p.phase), owner: p.owner || null,
    start: isIso(p.start) ? p.start : null, end: isIso(p.end) ? p.end : null, high_end: isIso(p.high_end) ? p.high_end : null,
    date: isIso(p.date) ? p.date : null, reviews: Number(p.reviews) || 0, note: p.note || '', sort: i,
  }));

  // Sections (the timeline's groups), in the reference page's order: each person's lane, then the sections whose rows
  // they own (target windows, website), and the rest (waiting on others) last.
  const keys = [];
  const add = (k) => { if (!keys.includes(k)) keys.push(k); };
  for (const p of people) {
    add(p.id);
    for (const t of tasks) if (t.owner === p.id && t.section !== p.id && t.section !== 'external') add(t.section);
  }
  for (const t of tasks) add(t.section);
  // Website V1.5 comes before the VP of Brand's target windows (owner, 11 Dec 2026).
  if (keys.includes('website') && keys.includes('windows') && keys.indexOf('website') > keys.indexOf('windows')) {
    keys.splice(keys.indexOf('website'), 1);
    keys.splice(keys.indexOf('windows'), 0, 'website');
  }
  if (Array.isArray(extras.section_order)) keys.sort((a, b) => (extras.section_order.indexOf(a) + 1 || 99) - (extras.section_order.indexOf(b) + 1 || 99));
  const defaultTitle = (k) => {
    const p = people.find((x) => x.id === k);
    if (p) return p.role_label ? `${p.name} · ${p.role_label}` : p.name;
    return { windows: 'Target windows · no fixed schedule', website: 'Website V1.5', external: 'Waiting on others · printers, translation' }[k] || k;
  };
  const sections = keys.map((key, i) => ({ key, title: (extras.sections && extras.sections[key]) || defaultTitle(key), sort: i }));

  return { settings, people, sections, tasks, milestones, v2 };
}

/** The engine's model from records (what the Worker and the browser both feed to computePlan). */
export function modelFrom({ settings, people, tasks, actuals }) {
  return { calendar: { holidays: settings.holidays || [], flagged: settings.flagged || [] }, people, tasks, actuals: actuals || [] };
}
