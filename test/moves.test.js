// Moving items on the timeline (owner, 12 Dec 2026; public/js/moves.js + src/moves.js): who may move what, in
// progress or not, move requests (approve / decline / withdraw), stale previews and the engine's recalculation.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { computePlan, buildCalendar } from '../public/js/engine.js';
import { gridDate, gridHalf, moveState, resolveMove } from '../public/js/moves.js';
import { setToday } from '../src/clock.js';
import { modelFrom } from '../src/importer.js';
import { loadAll } from '../src/store.js';
import { call, cookieFrom, DESIGNER, GUEST, OWNER, seeded, VIEWER } from './helpers.js';

// The fictional seed: Tess's lane plans from Mon Dec 14. On Sat Dec 12 "fly" and "deck" are in progress (a stored
// current phase), "inf" (Sam's lane, from Jan 25) has not started.
before(() => setToday('2026-12-12'));
after(() => setToday(null));

const UA = { 'user-agent': 'Mozilla/5.0 (Macintosh; Mac OS X) Chrome/140 Safari/537', 'cf-connecting-ip': '198.51.100.9' };
async function env4() {
  const env = await seeded();
  await call(env, `/api/members/${encodeURIComponent(DESIGNER)}`, { method: 'PATCH', as: OWNER, body: { role: 'contributor', lane: 'tess' } });
  const g = await call(env, '/signin', { method: 'POST', as: null, csrf: false, form: { email: GUEST, next: '/' }, headers: UA });
  const guest = cookieFrom(g.res);
  // Each role as call() options.
  const roles = { owner: { as: OWNER }, viewer: { as: VIEWER }, contributor: { as: DESIGNER }, guest: { as: null, cookie: guest } };
  return { env, roles };
}
const schedule = async (env) => (await call(env, '/api/schedule', { as: OWNER })).data;
const move = async (env, who, m, extra = {}) => {
  const rev = extra.revision ?? (await schedule(env)).settings.revision;
  return call(env, '/api/moves', { method: 'POST', ...who, body: { move: m, revision: rev, ...extra } });
};

test('engine: an afternoon earliest start and a "resumes no earlier than" bound move the plan by half-days', () => {
  const plan = (tasks) => computePlan({ calendar: { holidays: [] }, people: [{ id: 'p', plan_from: '2027-01-04' }], tasks, actuals: [] });
  const t = { id: 'a', name: 'A', owner: 'p', kind: 'asset', priority: 1, effort: { round1: 1, round2: 0.5, final: 0.5 }, earliest_start: '2027-01-05' };
  const am = plan([t]).tasks.a;
  const pm = plan([{ ...t, earliest_start_half: 1 }]).tasks.a;
  assert.deepEqual(am.segments[0], { date: '2027-01-05', off: 0, len: 1, type: 'r1' });
  assert.deepEqual(pm.segments[0], { date: '2027-01-05', off: 0.5, len: 1, type: 'r1' });
  const mid = { ...t, in_progress: { current_phase: 'round2', ready_from: '2027-01-05' } };
  assert.equal(plan([mid]).tasks.a.segments[0].date, '2027-01-05');
  assert.equal(plan([{ ...mid, resume_from: '2027-01-11', resume_half: 1 }]).tasks.a.segments[0].date, '2027-01-11');
  assert.equal(plan([{ ...mid, resume_from: '2027-01-11', resume_half: 1 }]).tasks.a.segments[0].off, 0.5);
});

test('rules: grid half-days, and the three states from the data', () => {
  assert.equal(gridDate(5), '2026-12-07');
  assert.equal(gridDate(gridHalf('2027-01-15', 1) >> 1), '2027-01-15');
  const t = { id: 'x' };
  assert.equal(moveState(t, { start: '2026-12-14' }, [], '2026-12-12'), 'not_started');
  assert.equal(moveState(t, { start: '2026-12-14' }, [], '2026-12-14'), 'in_progress', 'today falls in its first bar');
  assert.equal(moveState(t, { start: '2027-01-14' }, [{ task_id: 'x', status: 'proposed', phase: 'round1', event: 'delivered' }], '2026-12-12'), 'in_progress', 'a proposed delivery counts');
  assert.equal(moveState(t, { start: '2027-01-14' }, [{ task_id: 'x', status: 'declined', phase: 'round1', event: 'delivered' }], '2026-12-12'), 'not_started', 'a declined one doesn’t');
  assert.equal(moveState(t, { start: '2027-01-14', status: 'done' }, [], '2026-12-12'), 'done');
  assert.equal(moveState({ id: 'x', in_progress: { current_phase: 'round2' } }, { start: '2027-01-14' }, [], '2026-12-12'), 'in_progress');
});

test('permissions: every role moves a not-started item at once; History has their name; the owner is told', async () => {
  for (const [role, who] of Object.entries((await env4()).roles)) {
    const { env, roles } = await env4();
    const before = (await schedule(env)).plan.tasks.inf;
    const r = await move(env, roles[role], { type: 'shift', task: 'inf', by: 4 });
    assert.equal(r.status, 200, `${role}: ${JSON.stringify(r.data)}`);
    assert.equal(r.data.applied, true);
    const s = await schedule(env);
    const t = s.tasks.find((x) => x.id === 'inf');
    assert.equal(t.earliest_start, '2027-01-27', `${role}: dropped two days later`);
    assert.ok(s.plan.tasks.inf.final > before.final);
    const h = (await call(env, '/api/history?target_type=task&target_id=inf', { as: OWNER })).data.items[0];
    assert.match(h.summary, /Moved “.*”: Earliest start Wed, Jan 27/);
    assert.ok(h.moves.some((m) => m.id === 'inf' && m.days > 0), 'History has the dates it moved');
    const inbox = (await call(env, '/api/inbox', { as: OWNER })).data.items;
    if (role === 'owner') assert.ok(!inbox.some((n) => n.kind === 'moved'));
    else { assert.ok(inbox.some((n) => n.kind === 'moved'), `${role}: the owner gets a note`); assert.notEqual(h.actor, OWNER); }
    void who;
  }
});

test('permissions: an in-progress item needs the second confirmation; the owner applies, everyone else asks', async () => {
  for (const role of ['owner', 'viewer', 'contributor', 'guest']) {
    const { env, roles } = await env4();
    const before = (await schedule(env)).plan.tasks.deck.final;
    const once = await move(env, roles[role], { type: 'shift', task: 'deck', by: 6 });
    assert.equal(once.status, 409, role);
    assert.equal(once.data.needs_confirm, true);
    assert.equal(once.data.action, role === 'owner' ? 'confirm' : 'propose');
    const twice = await move(env, roles[role], { type: 'shift', task: 'deck', by: 6 }, { confirm_in_progress: true });
    const after = (await schedule(env)).plan.tasks.deck.final;
    if (role === 'owner') {
      assert.equal(twice.status, 200);
      assert.ok(after > before, 'applied');
      const t = (await schedule(env)).tasks.find((x) => x.id === 'deck');
      assert.equal(t.resume_from, '2026-12-18', 'the engine has it mid-way: its remaining work moves');
      assert.equal(t.earliest_start, null);
    } else {
      assert.equal(twice.status, 201, `${role}: ${JSON.stringify(twice.data)}`);
      assert.equal(twice.data.proposed, true);
      assert.equal(after, before, 'a request changes nothing');
      const pend = (await schedule(env)).move_requests;
      assert.equal(pend.length, 1);
      assert.deepEqual(pend[0].move.to, { date: '2026-12-18', half: 1 });
      assert.ok(pend[0].preview.some((m) => m.id === 'deck'));
      const inbox = (await call(env, '/api/inbox', { as: OWNER })).data.items;
      assert.ok(inbox.some((n) => n.kind === 'move_request'));
    }
  }
});

test('permissions: delivered items can’t be moved by anyone; reassigning is the Editor’s', async () => {
  const { env, roles } = await env4();
  await call(env, '/api/tasks/inf/actuals', { method: 'POST', as: OWNER, body: { phase: 'final', event: 'delivered', date: '2027-01-29' } });
  for (const role of Object.keys(roles)) {
    const r = await move(env, roles[role], { type: 'shift', task: 'inf', by: 2 }, { confirm_in_progress: true });
    assert.equal(r.status, 409, role);
    assert.match(r.data.error, /Delivered items can’t be moved/);
  }
  const s = await schedule(env);
  const tess = s.tasks.filter((t) => t.owner === 'tess' && t.kind === 'asset').sort((a, b) => a.priority - b.priority).map((t) => t.id);
  const order = ['how', ...tess];
  for (const role of ['viewer', 'contributor', 'guest']) {
    const r = await move(env, roles[role], { type: 'order', task: 'how', owner: 'tess', order }, { confirm_in_progress: true });
    assert.equal(r.status, 403, role);
  }
  const ok = await move(env, roles.owner, { type: 'order', task: 'how', owner: 'tess', order }, { confirm_in_progress: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const t = (await schedule(env)).tasks.find((x) => x.id === 'how');
  assert.equal(t.owner, 'tess');
  assert.equal(t.priority, 1);
});

test('reordering within a lane: anyone, unless it changes the place of an item in progress', async () => {
  const { env, roles } = await env4();
  const s = await schedule(env);
  const lane = s.tasks.filter((t) => t.owner === 'sr_designer' && t.kind === 'asset').sort((a, b) => a.priority - b.priority).map((t) => t.id);
  const swap = [lane[1], lane[0], ...lane.slice(2)];
  const r = await move(env, roles.guest, { type: 'order', task: lane[1], owner: 'sr_designer', order: swap });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const h = (await call(env, '/api/history?limit=1', { as: OWNER })).data.items[0];
  assert.match(h.summary, /Now #1 in the queue/);
  // Tess's queue: moving "booth" above "deck" changes deck's place, and deck is in progress.
  const tess = s.tasks.filter((t) => t.owner === 'tess' && t.kind === 'asset').sort((a, b) => a.priority - b.priority).map((t) => t.id);
  const up = ['fly', 'booth', 'deck', ...tess.slice(3)];
  const once = await move(env, roles.viewer, { type: 'order', task: 'booth', owner: 'tess', order: up });
  assert.equal(once.status, 409);
  assert.equal(once.data.action, 'propose');
  // An order that isn't the whole queue is refused.
  assert.equal((await move(env, roles.owner, { type: 'order', task: 'booth', owner: 'tess', order: ['booth'] })).status, 409);
});

test('a stale preview is refused (the plan changed); nothing is applied', async () => {
  const { env, roles } = await env4();
  const rev = (await schedule(env)).settings.revision;
  await call(env, '/api/tasks/gl', { method: 'PATCH', as: OWNER, body: { note: 'changed meanwhile' } });
  const r = await move(env, roles.viewer, { type: 'shift', task: 'inf', by: 2 }, { revision: rev });
  assert.equal(r.status, 409);
  assert.equal(r.data.stale, true);
  assert.equal(r.data.revision, rev + 1);
  assert.equal((await schedule(env)).tasks.find((t) => t.id === 'inf').earliest_start, '2027-01-25');
});

test('move requests: the owner approves (recalculated now, proposer told) or declines with a note; the asker can withdraw', async () => {
  const { env, roles } = await env4();
  const req1 = await move(env, roles.contributor, { type: 'shift', task: 'deck', by: 6 }, { confirm_in_progress: true });
  assert.equal(req1.status, 201);
  // Not the asker's to approve, and not someone else's to withdraw.
  assert.equal((await call(env, `/api/moves/${req1.data.id}/approve`, { method: 'POST', as: DESIGNER, body: {} })).status, 403);
  assert.equal((await call(env, `/api/moves/${req1.data.id}/withdraw`, { method: 'POST', as: VIEWER, body: {} })).status, 403);
  // Something else changes first; the approval recalculates from the schedule as it is now.
  await call(env, '/api/tasks/gl', { method: 'PATCH', as: OWNER, body: { note: 'meanwhile' } });
  const stale = await call(env, `/api/moves/${req1.data.id}/approve`, { method: 'POST', as: OWNER, body: { revision: 1 } });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.stale, true);
  const rev = (await schedule(env)).settings.revision;
  const ok = await call(env, `/api/moves/${req1.data.id}/approve`, { method: 'POST', as: OWNER, body: { revision: rev } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.ok(ok.data.moves.some((m) => m.id === 'deck' && m.days > 0));
  const s = await schedule(env);
  assert.equal(s.tasks.find((t) => t.id === 'deck').resume_from, '2026-12-18');
  assert.equal(s.move_requests.length, 0);
  assert.equal((await call(env, '/api/inbox', { as: DESIGNER })).data.items[0].kind, 'move_approved');
  assert.match((await call(env, '/api/history?limit=1', { as: VIEWER })).data.items[0].summary, /Approved a requested move of/);
  assert.equal((await call(env, `/api/moves/${req1.data.id}/decline`, { method: 'POST', as: OWNER, body: {} })).status, 409, 'already decided');

  const req2 = await move(env, roles.viewer, { type: 'shift', task: 'fly', by: 2 }, { confirm_in_progress: true });
  const d = await call(env, `/api/moves/${req2.data.id}/decline`, { method: 'POST', as: OWNER, body: { note: 'The printer needs it Monday.' } });
  assert.equal(d.status, 200);
  const note = (await call(env, '/api/inbox', { as: VIEWER })).data.items[0];
  assert.equal(note.kind, 'move_declined');
  assert.match(note.text, /The printer needs it Monday/);

  const req3 = await move(env, roles.guest, { type: 'shift', task: 'fly', by: -1 }, { confirm_in_progress: true });
  assert.equal(req3.status, 201);
  assert.equal((await call(env, `/api/moves/${req3.data.id}/withdraw`, { method: 'POST', as: null, cookie: roles.guest.cookie, body: {} })).status, 200);
  assert.equal((await schedule(env)).move_requests.length, 0);
});

test('a move request emails the owner when email is set up (staging: the Outbox never leaves)', async () => {
  const { env, roles } = await env4();
  const r = await move(env, roles.viewer, { type: 'shift', task: 'deck', by: 2 }, { confirm_in_progress: true });
  assert.equal(r.status, 201);
  assert.equal(env.EMAIL.sent.length, 1);
  assert.equal(env.EMAIL.sent[0].to, OWNER);
  assert.match(env.EMAIL.sent[0].subject, /Move request/);
  assert.match(env.EMAIL.sent[0].text, /questions#moves/);
  assert.match(env.EMAIL.sent[0].text, /Spring Pitch Deck finishes \d+ working days? later/);
  assert.match(env.EMAIL.sent[0].text, /Net: .*Overall finish/);
});

test('rows scheduled by hand shift their bars by half-days; final and feedback days follow the last bar', async () => {
  const { env, roles } = await env4();
  const data = await loadAll(env);
  const row = data.tasks.find((t) => t.kind === 'manual' && (t.segments || []).length && t.final);
  assert.ok(row, 'the seed has a manual row with a final');
  const plan = computePlan(modelFrom(data));
  const state = moveState(row, plan.tasks[row.id], data.actuals, '2026-12-12');
  const r = await move(env, roles.owner, { type: 'shift', task: row.id, by: 2 }, { confirm_in_progress: state === 'in_progress' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const t = (await schedule(env)).tasks.find((x) => x.id === row.id);
  assert.equal(gridHalf(t.segments[0].date, t.segments[0].off ? 1 : 0) - gridHalf(row.segments[0].date, row.segments[0].off ? 1 : 0), 2);
  assert.ok(t.final > row.final);
  // Onboarding never moves by dragging.
  const onb = data.tasks.find((x) => x.kind === 'onboarding');
  const cal = buildCalendar([], '2026-11-30', '2029-01-31');
  assert.throws(() => resolveMove({ type: 'shift', task: onb.id, by: 2 }, { tasks: data.tasks, plan, cal, actuals: [] }), /start date/);
});

test('staging: a reset keeps revisions going up, so no isolate serves a plan from before the reset', async () => {
  const { resetStaging } = await import('../src/staging.js');
  const env = await seeded({ STAGING: '1' });
  const r0 = (await schedule(env)).settings.revision;
  await resetStaging(env);
  const r1 = Number(env.DB.sqlite.prepare("SELECT value FROM settings WHERE key = 'revision'").get().value);
  assert.ok(r1 > r0, `${r1} > ${r0}`);
  await resetStaging(env);
  assert.ok(Number(env.DB.sqlite.prepare("SELECT value FROM settings WHERE key = 'revision'").get().value) > r1);
});
