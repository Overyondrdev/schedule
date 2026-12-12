// The move preview's impact summary (public/js/impact.js): gains, what it affects, key-date crossings, capacity
// changes, why an item lands later than its drop, and the net line. Small hand-made plans, then the fictional seed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCalendar, computePlan } from '../public/js/engine.js';
import { crossings, finalChanges, impactOf, impactText, keyDates, overCapacity, whyLater } from '../public/js/impact.js';
import { applyPatches, resolveMove } from '../public/js/moves.js';
import { modelFrom } from '../src/importer.js';
import { loadAll } from '../src/store.js';
import { seeded } from './helpers.js';

const cal = buildCalendar(['2026-12-25', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01'], '2026-11-30', '2029-01-31');
const plan = (finals, warnings = []) => ({ tasks: Object.fromEntries(Object.entries(finals).map(([id, f]) => [id, { id, final: f, owner: id.startsWith('s') ? 'sam' : 'tess' }])), warnings });
const tasks = [{ id: 'a', name: 'Alpha', owner: 'tess' }, { id: 'b', name: 'Beta', owner: 'tess' }, { id: 's1', name: 'Sigma', owner: 'sam' }, { id: 'c', name: 'Gamma', owner: 'tess', requested_date: '2027-01-20' }];
const people = [{ id: 'tess', name: 'Tess' }, { id: 'sam', name: 'Sam' }];

test('gains, what it affects (by lane, worst first) and the net line with the overall finish', () => {
  const before = plan({ a: '2027-01-15', b: '2027-01-18', s1: '2027-02-01', c: '2027-01-19' });
  const after = plan({ a: '2027-01-12', b: '2027-01-20', s1: '2027-02-03', c: '2027-01-19' });
  const imp = impactOf({ task: tasks[0], before, after, cal, tasks, people, milestones: [], holidays: [] });
  assert.equal(imp.headline.text, 'Alpha finishes 3 working days sooner (Jan 15 → Jan 12).');
  assert.equal(imp.headline.tone, 'sooner');
  assert.equal(imp.gains.length, 0, 'the moved item is the headline, not a gain');
  const later = imp.affects.find((x) => x.kind === 'later');
  assert.equal(later.text, '2 other items finish later');
  assert.deepEqual(later.groups.map((g) => g.name), ['Tess', 'Sam']);
  assert.match(imp.net, /^Net: 1 item sooner by 3 working days, 2 items later by 2 working days\. Overall finish 2 working days later \(Feb 1 → Feb 3\)\.$/);
  assert.deepEqual(imp.lanes.map((l) => [l.name, l.items.map((i) => i.id)]), [['Tess', ['a', 'b']], ['Sam', ['s1']]]);
  assert.equal(imp.onlyThis, false);
});

test('a tiny move: only this item moves; nothing moves at all', () => {
  const before = plan({ a: '2027-01-15', b: '2027-01-18' });
  const one = impactOf({ task: tasks[0], before, after: plan({ a: '2027-01-18', b: '2027-01-18' }), cal, tasks, people });
  assert.equal(one.onlyThis, true);
  assert.equal(one.nothing, false);
  assert.match(one.net, /Overall finish unchanged \(Jan 18\)/);
  const none = impactOf({ task: tasks[0], before, after: before, cal, tasks, people });
  assert.equal(none.nothing, true);
  assert.equal(none.headline.text, 'Alpha still finishes Jan 15.');
  assert.match(none.net, /^Net: no final date changes\./);
  assert.match(impactText(one), /Only this item moves\. Nothing else changes\./);
});

test('key dates: milestones and office closures crossed either way', () => {
  const dates = keyDates([{ name: 'BETT', date: '2027-01-20' }, { name: 'Old', date: '2027-01-01', archived_at: 'x' }], cal.days ? ['2026-12-25', '2026-12-28', '2026-12-29'] : [], cal);
  assert.deepEqual(dates.map((d) => [d.name, d.date, d.end || null]), [['BETT', '2027-01-20', null], ['the office closure', '2026-12-25', '2026-12-29']]);
  assert.deepEqual(crossings({ from: '2027-01-19', to: '2027-01-21' }, dates).missed.map((d) => d.name), ['BETT']);
  assert.deepEqual(crossings({ from: '2027-01-21', to: '2027-01-20' }, dates).made.map((d) => d.name), ['BETT']);
  assert.deepEqual(crossings({ from: '2026-12-24', to: '2027-01-04' }, dates).missed.map((d) => d.name), ['the office closure']);
  const imp = impactOf({ task: tasks[0], before: plan({ a: '2027-01-19' }), after: plan({ a: '2027-01-21' }), cal, tasks, people, milestones: [{ name: 'BETT', date: '2027-01-20' }] });
  assert.ok(imp.affects.some((x) => x.text === 'Alpha now finishes after BETT (Jan 20)'));
});

test('capacity relief and new overbooking, for the Editor only; requested dates only when shown', () => {
  const w = (person, demand, available) => ({ type: 'overbooked', person, demand, available });
  assert.deepEqual(overCapacity({ warnings: [w('vp', 30.5, 18), w('vp', 6, 5)] }), { vp: 13.5 });
  const before = plan({ a: '2027-01-21', c: '2027-01-21' }, [w('tess', 12, 10)]);
  const after = plan({ a: '2027-01-21', c: '2027-01-20' }, [w('sam', 7, 5)]);
  const ed = impactOf({ task: tasks[0], before, after, cal, tasks, people, showCapacity: true, showRequested: true });
  assert.ok(ed.gains.some((g) => g.text === 'Tess is no longer over capacity (was 2 days over)'));
  assert.ok(ed.affects.some((g) => g.text === 'Sam is now over capacity by 2 days'));
  assert.ok(ed.gains.some((g) => g.text === 'Gamma now meets its requested date (Jan 20)'));
  const viewer = impactOf({ task: tasks[0], before, after, cal, tasks, people });
  assert.ok(!viewer.gains.concat(viewer.affects).some((g) => g.kind === 'capacity' || g.kind === 'requested'));
});

test('in-progress items that move are flagged', () => {
  const imp = impactOf({ task: tasks[0], before: plan({ a: '2027-01-15', b: '2027-01-18' }), after: plan({ a: '2027-01-12', b: '2027-01-20' }), cal, tasks, people, states: { b: 'in_progress' } });
  assert.ok(imp.affects.some((x) => x.kind === 'in_progress' && x.text === '1 item in progress moves: Beta'));
  assert.equal(imp.lanes[0].items.find((i) => i.id === 'b').in_progress, true);
});

test('why it lands later: a dependency, time off, the lane start, an office closure, else the queue', () => {
  const t = { id: 'x', name: 'X', owner: 'tess', depends_on: [{ task: 'dep', type: 'after_final' }] };
  const after = { tasks: { dep: { final: '2027-01-11', rounds: {} } } };
  const base = { task: t, after, tasks: [t, { id: 'dep', name: 'Master deck' }], dropped: { date: '2027-01-05', half: 0 }, landed: { date: '2027-01-12', half: 0 } };
  assert.equal(whyLater({ ...base, people }), 'It waits for the Master deck final (Jan 11).');
  const free = { ...base, task: { ...t, depends_on: [] } };
  assert.equal(whyLater({ ...free, people: [{ id: 'tess', name: 'Tess', time_off: ['2027-01-05', '2027-01-06'] }] }), 'It can’t start before Jan 12 because Tess is away Jan 5–Jan 6.');
  assert.equal(whyLater({ ...free, people: [{ id: 'tess', name: 'Tess', plan_from: '2027-01-11' }] }), 'Tess’s lane plans from Jan 11.');
  assert.equal(whyLater({ ...free, people, holidays: ['2027-01-07'] }), 'The office is closed Jan 7.');
  assert.equal(whyLater({ ...free, people }), 'Tess has higher-priority work in the queue until Jan 12.');
  assert.equal(whyLater({ ...free, people, landed: { date: '2027-01-05', half: 0 } }), null, 'landed where dropped');
});

test('on the fictional seed: a real reorder gives a coherent summary', async () => {
  const env = await seeded();
  const data = await loadAll(env);
  const model = modelFrom(data);
  const before = computePlan(model);
  const lane = data.tasks.filter((t) => t.owner === 'sr_designer' && t.kind === 'asset').sort((a, b) => a.priority - b.priority).map((t) => t.id);
  const order = [lane[1], lane[0], ...lane.slice(2)];
  const r = resolveMove({ type: 'order', task: lane[1], owner: 'sr_designer', order }, { tasks: data.tasks, plan: before, cal, actuals: [] });
  const after = computePlan(applyPatches(model, r.patches));
  const imp = impactOf({ task: r.task, before, after, cal, tasks: data.tasks, people: data.people, milestones: data.milestones, holidays: data.settings.holidays });
  const moved = finalChanges(before, after, cal);
  assert.equal(imp.lanes.reduce((n, l) => n + l.items.length, 0), moved.length);
  assert.equal(imp.headline.tone, 'sooner');
  assert.match(imp.net, /^Net: 1 item sooner by \d+ working days?, \d+ items? later/);
});
