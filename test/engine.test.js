// The engine: the handoff's acceptance test and the "Done when" checks.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildCalendar, calendarFor, capacityWarnings, computePlan, diffPlans, gridIndex, taskState } from '../public/js/engine.js';
import { modelFrom, mondayAfter, seedToRecords } from '../src/importer.js';
import { SEED } from './helpers.js';

const planFor = (seed, actuals = [], mutate = (r) => r) => {
  const r = mutate(seedToRecords(seed));
  return { r, plan: computePlan(modelFrom({ ...r, actuals })) };
};
const finalsByName = (r, plan) => Object.fromEntries(r.tasks.filter((t) => t.kind === 'asset').map((t) => [t.name, plan.tasks[t.id].final]));

test('acceptance: the seed reproduces expected_output_for_tests.finals exactly', () => {
  const { r, plan } = planFor(SEED);
  assert.deepEqual(finalsByName(r, plan), SEED.expected_output_for_tests.finals);
});

// The real seed is not in this public repository (it holds internal plans). Run with SEED_PATH=/path/to/schedule-seed.json.
test('acceptance on the real seed (SEED_PATH)', { skip: !process.env.SEED_PATH || !existsSync(process.env.SEED_PATH) }, () => {
  const seed = JSON.parse(readFileSync(process.env.SEED_PATH, 'utf8'));
  const { r, plan } = planFor(seed);
  assert.deepEqual(finalsByName(r, plan), seed.expected_output_for_tests.finals);
});

test('bars match the reference page: half-days, feedback days, the high-end range', () => {
  const { plan } = planFor(SEED);
  assert.deepEqual(plan.tasks.booth.segments, [
    { date: '2026-12-14', off: 0, len: 1, type: 'r1' }, { date: '2026-12-17', off: 0, len: 1, type: 'r1' }, { date: '2026-12-18', off: 0.5, len: 0.5, type: 'r1' },
    { date: '2026-12-22', off: 0, len: 1, type: 'r2' }, { date: '2027-01-04', off: 0, len: 0.5, type: 'fin' }]);
  assert.deepEqual(plan.tasks.booth.feedback, ['2026-12-21', '2026-12-23']);
  assert.deepEqual(plan.tasks.gl.segments.slice(-2), [{ date: '2027-03-04', off: 0, len: 1, type: 'fin' }, { date: '2027-03-05', off: 0, len: 3, type: 'rng' }]);
  assert.equal(plan.tasks.gl.range_end, '2027-03-09');
  assert.equal(plan.tasks.cat.range_end, '2027-03-05');
  assert.deepEqual(plan.tasks.deck.feedback, ['2026-12-14', '2026-12-17']); // in progress: history + planned
});

test('the VP of Brand lane shows an overbooked warning with the seed data (from Dec 14)', () => {
  const { plan } = planFor(SEED);
  const over = plan.warnings.filter((w) => w.type === 'overbooked');
  assert.equal(over.length, 1);
  assert.equal(over[0].person, 'vp');
  assert.equal(over[0].from, '2026-12-14');
  assert.ok(over[0].to >= '2027-01-14' && over[0].to <= '2027-01-15', over[0].to);
  assert.ok(over[0].demand > over[0].available);
});

test('a late delivery shifts that asset and everything that depends on it', () => {
  const { plan: base } = planFor(SEED);
  // The studio master deck (entm): Round 1 delivered 8 working days later than planned.
  const cal = calendarFor({ calendar: { holidays: SEED.calendar.holidays } });
  const planned = base.tasks.entm.rounds.round1.delivered;
  const late = cal.days[cal.at(planned) + 8];
  const { plan } = planFor(SEED, [{ task_id: 'entm', phase: 'round1', event: 'delivered', date: late, status: 'confirmed' }]);
  assert.ok(plan.tasks.entm.final > base.tasks.entm.final, 'the asset itself moves');
  assert.equal(plan.tasks.entm.feedback[0], cal.days[cal.at(late) + 1], 'feedback is the working day after the real delivery');
  const moves = Object.fromEntries(diffPlans(base, plan, cal).filter((m) => m.field === 'final').map((m) => [m.id, m.days]));
  assert.equal(moves.entm, 8);
  assert.equal(moves.entfly, 8, 'same-lane dependant (after round 2 starts)');
  assert.equal(moves.comm, 8, 'same-lane dependant');
  assert.ok(moves.cmf > 0 && moves.eop > 0, 'dependants in the other lane move once their slack is used up');
  assert.ok(moves.gl < 0, 'the freelancer works on the guidelines while waiting');
});

test('late feedback moves that asset by the same amount', () => {
  const cal = calendarFor({ calendar: { holidays: SEED.calendar.holidays } });
  const d = '2027-01-26';
  const onTime = planFor(SEED, [{ task_id: 'entm', phase: 'round1', event: 'delivered', date: d, status: 'confirmed' }]).plan;
  const fb = cal.days[cal.at(d) + 1 + 2]; // two working days late
  const late = planFor(SEED, [{ task_id: 'entm', phase: 'round1', event: 'delivered', date: d, status: 'confirmed' }, { task_id: 'entm', phase: 'round1', event: 'feedback_received', date: fb, status: 'confirmed' }]).plan;
  assert.equal(cal.at(late.tasks.entm.final) - cal.at(onTime.tasks.entm.final), 2);
  assert.deepEqual(late.tasks.entm.late_feedback, [true]);
});

test('proposed (unconfirmed) deliveries never change the plan', () => {
  const { plan: base } = planFor(SEED);
  const { plan } = planFor(SEED, [{ task_id: 'entm', phase: 'round1', event: 'delivered', date: '2027-02-10', status: 'proposed' }]);
  assert.equal(plan.tasks.entm.final, base.tasks.entm.final);
});

test('reordering a queue: the ripple preview names what moves', () => {
  const { r, plan: base } = planFor(SEED);
  const { plan } = planFor(SEED, [], (rec) => {
    const lane = rec.tasks.filter((t) => t.owner === 'tess' && t.kind === 'asset').sort((a, b) => a.priority - b.priority);
    const gl = lane.find((t) => t.id === 'gl');
    lane.splice(lane.indexOf(gl), 1); lane.unshift(gl);
    lane.forEach((t, i) => { t.priority = i + 1; });
    return rec;
  });
  const moves = diffPlans(base, plan, calendarFor({ calendar: { holidays: r.settings.holidays } })).filter((m) => m.field === 'final');
  assert.ok(moves.find((m) => m.id === 'gl' && m.days < 0), 'guidelines earlier');
  assert.ok(moves.find((m) => m.id === 'booth' && m.days > 0), 'booth later');
});

test('a delivered final marks the asset done and dependants start after it', () => {
  const { plan } = planFor(SEED, [{ task_id: 'cat', phase: 'final', event: 'delivered', date: '2027-02-19', status: 'confirmed' }]);
  assert.equal(plan.tasks.cat.status, 'done');
  assert.equal(plan.tasks.cat.final, '2027-02-19');
  assert.ok(plan.tasks.vc.start > '2027-02-19');
});

test('calendar: weekends and holidays are skipped; grid index ignores weekends', () => {
  const cal = buildCalendar(['2026-12-24', '2026-12-25'], '2026-11-30', '2027-01-31');
  assert.equal(cal.next('2026-12-23'), '2026-12-28');
  assert.equal(cal.at('2026-12-26'), cal.at('2026-12-28'));
  assert.equal(gridIndex('2026-12-07'), 5);
  assert.equal(mondayAfter('2026-12-10'), '2026-12-14');
});

test('taskState: in-progress from the seed equals the state rebuilt from actuals', () => {
  const cal = calendarFor({ calendar: { holidays: SEED.calendar.holidays } });
  const fly = seedToRecords(SEED).tasks.find((t) => t.id === 'fly');
  const fromSeed = taskState(fly, [], cal);
  const fromActuals = taskState({ ...fly, in_progress: null }, [
    { task_id: 'fly', phase: 'round1', event: 'delivered', date: '2026-12-04' }, { task_id: 'fly', phase: 'round2', event: 'delivered', date: '2026-12-11' }], cal);
  assert.equal(fromActuals.phase, fromSeed.phase);
  assert.equal(fromActuals.ready_from, fromSeed.ready_from);
  assert.deepEqual(fromActuals.feedback, ['2026-12-07', '2026-12-14']);
});

test('capacity: a part-time person is overbooked sooner', () => {
  const cal = buildCalendar([], '2026-11-30', '2027-01-31');
  const loads = new Map([['p', new Map([[0, 1], [1, 1], [2, 1]])]]);
  assert.equal(capacityWarnings([{ id: 'p', capacity: 1 }], loads, cal).length, 0);
  assert.equal(capacityWarnings([{ id: 'p', capacity: 0.5 }], loads, cal).length, 1);
});

// Per-person time off (owner, 12 Dec 2026): the designer's office is closed Dec 21–23 (the office holidays cover
// Dec 24 – Jan 1). The seed has none, so the acceptance test above is unchanged.
test('time off: no work on those days, the lane waits them out, and capacity leaves them out', () => {
  const OFF = ['2026-12-21', '2026-12-22', '2026-12-23'];
  const { plan: base } = planFor(SEED);
  const { r, plan } = planFor(SEED, [], (rec) => { rec.people.find((p) => p.id === 'tess').time_off = OFF; return rec; });
  const cal = calendarFor({ calendar: { holidays: SEED.calendar.holidays } });
  const covered = (seg) => { const out = []; let slot = cal.at(seg.date) * 2 + seg.off * 2; for (let k = 0; k < seg.len * 2; k++, slot++) out.push(cal.days[slot >> 1]); return out; };
  for (const t of r.tasks.filter((x) => x.owner === 'tess' && x.kind === 'asset')) {
    const days = plan.tasks[t.id].segments.filter((s) => s.type !== 'rng').flatMap(covered);
    assert.ok(!days.some((d) => OFF.includes(d)), `${t.id} works on a day off`);
  }
  // Before: the booth's Round 2 ran on Dec 22; now it waits for Jan 4, and nothing in the lane finishes earlier.
  assert.ok(base.tasks.booth.segments.some((s) => s.date === '2026-12-22'));
  assert.ok(plan.tasks.booth.final > base.tasks.booth.final);
  for (const t of r.tasks.filter((x) => x.owner === 'tess' && x.kind === 'asset')) assert.ok(plan.tasks[t.id].final >= base.tasks[t.id].final, t.id);
  // Feedback is the reviewer's time: a feedback day may still fall on the designer's day off.
  assert.ok(Object.values(plan.tasks).some((p) => p.owner === 'tess' && (p.feedback || []).some((d) => OFF.includes(d))));
  // Other lanes don't plan around someone else's time off.
  assert.deepEqual(plan.tasks.inf.segments, base.tasks.inf.segments);
});

test('time off: capacity counts only the days a person works; weekends and holidays in the list are ignored', () => {
  const cal = buildCalendar(['2026-12-25'], '2026-11-30', '2027-03-01');
  const loads = new Map([['a', new Map([[cal.at('2026-12-14'), 1], [cal.at('2026-12-15'), 1], [cal.at('2026-12-16'), 1]])]]);
  const people = (off) => [{ id: 'a', capacity: 1, time_off: off }];
  assert.equal(capacityWarnings(people([]), loads, cal).length, 0);
  const w = capacityWarnings(people(['2026-12-17', '2026-12-18', '2026-12-16']), loads, cal);
  assert.equal(w.length, 1);
  assert.equal(w[0].available, 2);
  assert.equal(w[0].demand, 3);
  // Dates that aren't working days anyway change nothing in the plan.
  const { plan: base } = planFor(SEED);
  const { plan } = planFor(SEED, [], (rec) => { rec.people.find((p) => p.id === 'tess').time_off = ['2026-12-19', '2026-12-25']; return rec; });
  assert.deepEqual(plan.tasks, base.tasks);
});
