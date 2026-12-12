// The Worker end to end (fake D1): sign-in gate, access list, roles, the schedule API, history, comments, import.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, DESIGNER, GUEST, makeEnv, NOBODY, OWNER, SEED, seeded, VIEWER } from './helpers.js';

test('signed out: pages redirect (302) to the sign-in page (Google for staff, email for guests), the API answers 401', async () => {
  const env = await makeEnv();
  const page = await call(env, '/table', { as: null });
  assert.equal(page.status, 302);
  assert.equal(page.res.headers.get('location'), '/signin?return=%2Ftable');
  const signin = await call(env, '/signin?return=%2Ftable', { as: null });
  assert.match(signin.text, /href="https:\/\/auth\.overyondrdev\.com\/login\?return=https%3A%2F%2Fschedule\.overyondrdev\.com%2Ftable"/);
  assert.match(signin.text, /Your email address/);
  // Not no-referrer: with it, browsers send "Origin: null" on form posts and the sign-in form would be refused.
  assert.equal(signin.res.headers.get('referrer-policy'), 'same-origin');
  assert.equal((await call(env, '/api/schedule', { as: null })).status, 401);
  assert.equal((await call(env, '/robots.txt', { as: null })).status, 200);
});

test('a Yondr account that is not on the schedule gets the polite no-access page', async () => {
  const env = await seeded();
  const r = await call(env, '/', { as: NOBODY });
  assert.equal(r.status, 403);
  assert.match(r.text, /You don’t have access to this page/);
  assert.match(r.res.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal((await call(env, '/api/schedule', { as: NOBODY })).status, 403);
});

test('ACCESS_EMAILS people get in as Viewers; OWNER_EMAILS is the Editor', async () => {
  const env = await seeded();
  const v = await call(env, '/api/me', { as: VIEWER });
  assert.equal(v.status, 200);
  assert.equal(v.data.role, 'viewer');
  const o = await call(env, '/api/me', { as: OWNER });
  assert.equal(o.data.editor, true);
  assert.ok(o.data.members.some((m) => m.email === GUEST && m.kind === 'guest'), 'ACCESS_EMAILS is lower-cased');
  const page = await call(env, '/', { as: VIEWER });
  assert.equal(page.status, 200);
  assert.match(page.res.headers.get('content-security-policy'), /script-src 'self' https:\/\/auth\.overyondrdev\.com;/);
});

test('import is idempotent and the stored plan matches the seed', async () => {
  const env = await seeded();
  const again = await call(env, '/api/import', { method: 'POST', as: OWNER, body: { seed: SEED } });
  assert.equal(again.data.already, true);
  const s = await call(env, '/api/schedule', { as: VIEWER });
  const byName = Object.fromEntries(s.data.tasks.filter((t) => t.kind === 'asset').map((t) => [t.name, s.data.plan.tasks[t.id].final]));
  assert.deepEqual(byName, SEED.expected_output_for_tests.finals);
  assert.ok(!s.data.plan.warnings.some((w) => w.type === 'overbooked'), 'capacity is for the Editor only');
  const o = await call(env, '/api/schedule', { as: OWNER });
  assert.ok(o.data.plan.warnings.some((w) => w.type === 'overbooked' && w.person === 'vp' && w.from === '2026-12-14'));
  const row = env.DB.sqlite.prepare('SELECT revision FROM plan_cache').get();
  assert.equal(Number(row.revision), s.data.settings.revision, 'the plan is stored for the current revision');
});

test('only the Editor changes the schedule', async () => {
  const env = await seeded();
  assert.equal((await call(env, '/api/tasks/booth', { method: 'PATCH', as: VIEWER, body: { priority: 1 } })).status, 403);
  assert.equal((await call(env, '/api/lanes/tess/order', { method: 'PUT', as: VIEWER, body: { order: [] } })).status, 403);
  assert.equal((await call(env, '/api/settings', { method: 'PATCH', as: VIEWER, body: { holidays: [] } })).status, 403);
  assert.equal((await call(env, '/api/members', { as: VIEWER })).status, 403);
  assert.equal((await call(env, '/api/tasks/booth/actuals', { method: 'POST', as: VIEWER, body: { phase: 'round1', event: 'delivered', date: '2026-12-18' } })).status, 403);
});

test('CSRF: a change without the header or from another origin is refused', async () => {
  const env = await seeded();
  assert.equal((await call(env, '/api/tasks/booth', { method: 'PATCH', as: OWNER, body: { note: 'x' }, csrf: false })).status, 403);
  assert.equal((await call(env, '/api/tasks/booth', { method: 'PATCH', as: OWNER, body: { note: 'x' }, origin: 'https://evil.example' })).status, 403);
});

test('marking a round delivered late shifts dependants and logs the moves in history', async () => {
  const env = await seeded();
  const before = (await call(env, '/api/schedule', { as: OWNER })).data.plan;
  const r = await call(env, '/api/tasks/entm/actuals', { method: 'POST', as: OWNER, body: { phase: 'round1', event: 'delivered', date: '2027-02-08', link: 'https://drive.example/round1' } });
  assert.equal(r.status, 201);
  assert.ok(r.data.moves.some((m) => m.id === 'entfly' && m.field === 'final' && m.days > 0));
  const after = (await call(env, '/api/schedule', { as: VIEWER })).data.plan;
  assert.ok(after.tasks.comm.final > before.tasks.comm.final);
  const h = await call(env, '/api/history?target_type=task&target_id=entm', { as: VIEWER });
  assert.match(h.data.items[0].summary, /Round 1 delivered Feb 8/);
  assert.ok(h.data.items[0].moves.some((m) => m.id === 'comm'));
  assert.equal(h.data.items[0].actor, OWNER);
});

test('feedback needs a delivered round; feedback late moves the asset', async () => {
  const env = await seeded();
  assert.equal((await call(env, '/api/tasks/entm/actuals', { method: 'POST', as: OWNER, body: { phase: 'round1', event: 'feedback_received', date: '2027-01-29' } })).status, 400);
  await call(env, '/api/tasks/entm/actuals', { method: 'POST', as: OWNER, body: { phase: 'round1', event: 'delivered', date: '2027-01-27' } });
  const a = (await call(env, '/api/schedule', { as: OWNER })).data.plan.tasks.entm.final;
  const late = await call(env, '/api/tasks/entm/actuals', { method: 'POST', as: OWNER, body: { phase: 'round1', event: 'feedback_late', date: '2027-02-01' } });
  assert.equal(late.status, 201);
  const b = (await call(env, '/api/schedule', { as: OWNER })).data.plan.tasks.entm.final;
  assert.ok(b > a);
});

test('a contributor proposes "delivered" on their own lane; the Editor confirms with one click', async () => {
  const env = await seeded();
  await call(env, `/api/members/${encodeURIComponent(DESIGNER)}`, { method: 'PATCH', as: OWNER, body: { role: 'contributor', lane: 'tess' } });
  assert.equal((await call(env, '/api/tasks/inf/actuals', { method: 'POST', as: DESIGNER, body: { phase: 'round1', event: 'delivered', date: '2027-01-27' } })).status, 403, 'not their lane');
  assert.equal((await call(env, '/api/tasks/booth/actuals', { method: 'POST', as: DESIGNER, body: { phase: 'round1', event: 'feedback_received', date: '2026-12-21' } })).status, 403, 'feedback is the Editor’s');
  assert.equal((await call(env, '/api/tasks/booth', { method: 'PATCH', as: DESIGNER, body: { priority: 1 } })).status, 403, 'no plan data');
  const before = (await call(env, '/api/schedule', { as: OWNER })).data.plan.tasks.booth.final;
  const p = await call(env, '/api/tasks/booth/actuals', { method: 'POST', as: DESIGNER, body: { phase: 'round1', event: 'delivered', date: '2026-12-22', link: 'https://drive.example/booth' } });
  assert.equal(p.data.status, 'proposed');
  assert.equal((await call(env, '/api/schedule', { as: OWNER })).data.plan.tasks.booth.final, before, 'a proposal changes nothing');
  const inbox = await call(env, '/api/inbox', { as: OWNER });
  assert.equal(inbox.data.items[0].kind, 'proposal');
  assert.equal((await call(env, `/api/actuals/${p.data.id}/confirm`, { method: 'POST', as: DESIGNER, body: {} })).status, 403);
  const c = await call(env, `/api/actuals/${p.data.id}/confirm`, { method: 'POST', as: OWNER, body: {} });
  assert.equal(c.status, 200);
  assert.notEqual((await call(env, '/api/schedule', { as: OWNER })).data.plan.tasks.booth.final, before);
  assert.equal((await call(env, '/api/inbox', { as: DESIGNER })).data.items[0].kind, 'confirmed');
  // An attachment on their round needs no confirmation and moves nothing.
  const up = await call(env, '/api/tasks/booth/files?name=proof.pdf', { method: 'POST', as: DESIGNER, raw: new Uint8Array([37, 80, 68, 70]), headers: { 'content-type': 'application/pdf' } });
  assert.equal(up.status, 201);
  const att = await call(env, '/api/tasks/booth/actuals', { method: 'POST', as: DESIGNER, body: { phase: 'round2', event: 'attachment', date: '2026-12-23', file_id: up.data.id } });
  assert.equal(att.data.status, 'confirmed');
  const f = await call(env, `/files/${up.data.id}`, { as: VIEWER });
  assert.equal(f.status, 200);
  assert.match(f.res.headers.get('content-disposition'), /attachment/);
  assert.equal((await call(env, `/files/${up.data.id}`, { as: NOBODY })).status, 403);
});

test('reorder a queue: saved, logged with moves; a bad order is refused', async () => {
  const env = await seeded();
  const s = (await call(env, '/api/schedule', { as: OWNER })).data;
  const lane = s.tasks.filter((t) => t.owner === 'tess' && t.kind === 'asset').sort((a, b) => a.priority - b.priority).map((t) => t.id);
  assert.equal((await call(env, '/api/lanes/tess/order', { method: 'PUT', as: OWNER, body: { order: lane.slice(1) } })).status, 400);
  const order = ['gl', ...lane.filter((x) => x !== 'gl')];
  const r = await call(env, '/api/lanes/tess/order', { method: 'PUT', as: OWNER, body: { order } });
  assert.equal(r.status, 200);
  assert.ok(r.data.moves.some((m) => m.id === 'gl' && m.days < 0));
  const h = await call(env, '/api/history?limit=1', { as: VIEWER });
  assert.match(h.data.items[0].summary, /Reordered Tess Tomlin’s queue/);
});

test('editing validates input, refuses dependency loops, and moving a start moves the lane', async () => {
  const env = await seeded();
  assert.equal((await call(env, '/api/tasks/booth', { method: 'PATCH', as: OWNER, body: { effort: { round1: 1.3 } } })).status, 400);
  assert.equal((await call(env, '/api/tasks/entm', { method: 'PATCH', as: OWNER, body: { depends_on: [{ task: 'entfly', type: 'after_final' }] } })).status, 400);
  const before = (await call(env, '/api/schedule', { as: OWNER })).data.plan.tasks;
  const r = await call(env, '/api/people/sr_designer', { method: 'PATCH', as: OWNER, body: { start: '2027-01-25' } });
  assert.equal(r.status, 200);
  const after = (await call(env, '/api/schedule', { as: OWNER })).data;
  assert.equal(after.tasks.find((t) => t.id === 'onb').fixed.start, '2027-01-25');
  assert.equal(after.tasks.find((t) => t.id === 'inf').earliest_start, '2027-02-01');
  assert.ok(after.plan.tasks.inf.final > before.inf.final);
});

test('time off: the Editor sets it per person, it replans the lane, is kept in History and can be undone', async () => {
  const env = await seeded();
  const before = (await call(env, '/api/schedule', { as: OWNER })).data.plan.tasks;
  assert.equal((await call(env, '/api/people/tess', { method: 'PATCH', as: OWNER, body: { time_off: ['2026-12-2x'] } })).status, 400);
  assert.equal((await call(env, '/api/people/tess', { method: 'PATCH', as: OWNER, body: { time_off: '2026-12-21' } })).status, 400);
  assert.equal((await call(env, '/api/people/tess', { method: 'PATCH', as: DESIGNER, body: { time_off: ['2026-12-21'] } })).status, 403);
  const r = await call(env, '/api/people/tess', { method: 'PATCH', as: OWNER, body: { time_off: ['2026-12-23', '2026-12-21', '2026-12-22', '2026-12-26', '2026-12-25'] } });
  assert.equal(r.status, 200);
  assert.ok(r.data.moves.some((m) => m.id === 'booth' && m.field === 'final' && m.days > 0));
  const after = (await call(env, '/api/schedule', { as: VIEWER })).data;
  assert.deepEqual(after.people.find((p) => p.id === 'tess').time_off, ['2026-12-21', '2026-12-22', '2026-12-23'], 'weekends and holidays dropped, sorted');
  assert.ok(after.plan.tasks.booth.final > before.booth.final);
  const h = await call(env, '/api/history?limit=1', { as: VIEWER });
  assert.match(h.data.items[0].summary, /Changed time off for Tess Tomlin/);
  assert.equal((await call(env, '/api/people/tess', { method: 'PATCH', as: OWNER, body: { time_off: ['2026-12-21', '2026-12-22', '2026-12-23'] } })).data.unchanged, true);
  await call(env, '/api/people/tess', { method: 'PATCH', as: OWNER, body: { time_off: [] } });
  assert.equal((await call(env, '/api/schedule', { as: OWNER })).data.plan.tasks.booth.final, before.booth.final);
});

test('comments: threads, @mentions to the inbox, replies, the owner adjusts from a thread and it resolves with a link', async () => {
  const env = await seeded();
  const q = await call(env, '/api/comments', { method: 'POST', as: VIEWER, body: { target_type: 'task', target_id: 'booth', part: 'round2', body: 'Can Round 2 move a day earlier? @Ada Owner', mentions: [OWNER, 'someone@overyondr.com'] } });
  assert.equal(q.status, 201);
  assert.deepEqual(q.data.mentions, [OWNER], 'only people with access can be mentioned');
  const ownerInbox = (await call(env, '/api/inbox', { as: OWNER })).data.items;
  assert.ok(ownerInbox.some((n) => n.kind === 'mention'));
  const reply = await call(env, '/api/comments', { method: 'POST', as: OWNER, body: { target_type: 'task', target_id: 'booth', parent_id: q.data.id, body: 'Looking at it.' } });
  assert.equal(reply.status, 201);
  assert.ok((await call(env, '/api/inbox', { as: VIEWER })).data.items.some((n) => n.kind === 'reply'));
  const qs = await call(env, '/api/questions', { as: OWNER });
  assert.equal(qs.data.threads.length, 1);
  assert.equal(qs.data.threads[0].target_name, 'Expo booth materials');
  assert.equal((await call(env, `/api/comments/${q.data.id}/resolve`, { method: 'POST', as: NOBODY, body: {} })).status, 403);
  // "Adjust this item": the edit carries the thread, and saving resolves it with a link to the change.
  const adj = await call(env, '/api/tasks/booth', { method: 'PATCH', as: OWNER, body: { effort: { round1: 2, round2: 1, final: 0.5 }, resolve_comment: q.data.id } });
  assert.equal(adj.data.resolved, q.data.id);
  const list = (await call(env, '/api/comments?target_type=task&target_id=booth', { as: VIEWER })).data.items;
  const root = list.find((c) => c.id === q.data.id);
  assert.ok(root.resolved_at);
  assert.equal(root.resolution_history_id, adj.data.history_id);
  assert.equal((await call(env, '/api/questions', { as: OWNER })).data.threads.length, 0);
  assert.equal(qs.data.open_items, undefined, 'no open-item flags (owner, 11 Dec 2026)');
});

test('milestones and V2 phases take comments; open items are gone everywhere', async () => {
  const env = await seeded();
  await call(env, '/api/import', { method: 'POST', as: OWNER, body: { seed: SEED, extras: { open_items: [{ title: 'Who owns copy?', body: 'Website V2' }] } } });
  const sched = (await call(env, '/api/schedule', { as: VIEWER })).data;
  assert.equal(sched.open_items, undefined);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM open_items').get().n, 0, 'the import no longer adds open items');
  assert.equal((await call(env, '/api/questions', { as: VIEWER })).data.open_items, undefined);
  assert.equal((await call(env, '/api/comments', { method: 'POST', as: VIEWER, body: { target_type: 'open_item', target_id: 'open-1', body: 'x' } })).status, 400);
  assert.equal((await call(env, '/api/open-items', { method: 'POST', as: OWNER, body: { title: 'x' } })).status, 404);
  assert.equal((await call(env, '/api/comments', { method: 'POST', as: VIEWER, body: { target_type: 'v2', target_id: sched.v2[0].id, body: 'Shortlist ready?' } })).status, 201);
  assert.equal((await call(env, '/api/comments', { method: 'POST', as: VIEWER, body: { target_type: 'milestone', target_id: sched.milestones[0].id, body: 'Fixed?' } })).status, 201);
});

test('the baseline: only the Editor sets it; it records today’s plan, and “behind” is measured against it', async () => {
  const env = await seeded();
  assert.equal((await call(env, '/api/baseline', { method: 'POST', as: VIEWER, body: {} })).status, 403);
  const r = await call(env, '/api/baseline', { method: 'POST', as: OWNER, body: {} });
  assert.equal(r.status, 200);
  const s = (await call(env, '/api/schedule', { as: VIEWER })).data;
  assert.equal(s.settings.baseline.finals.gl, s.plan.tasks.gl.final, 'the baseline is today’s plan: nothing is behind');
  assert.equal(Object.keys(s.settings.baseline.finals).length, Object.values(s.plan.tasks).filter((t) => t.final).length);
  // A later change moves the plan, not the baseline.
  await call(env, '/api/tasks/gl', { method: 'PATCH', as: OWNER, body: { effort: { round1: 13, round2: 3, final: 1 } } });
  const after = (await call(env, '/api/schedule', { as: VIEWER })).data;
  assert.ok(after.plan.tasks.gl.final > after.settings.baseline.finals.gl);
  assert.ok((await call(env, '/api/history?limit=5', { as: VIEWER })).data.items.some((h) => h.action === 'baseline.set'));
});

test('Requested vs planned is hidden: no requested dates or variances unless the owner turns it on (then for the owner only)', async () => {
  const env = await seeded();
  const strip = (d) => {
    assert.ok(d.tasks.every((t) => !('requested_date' in t)));
    assert.ok(Object.values(d.plan.tasks).every((p) => !('requested' in p) && !('variance' in p) && !('late' in p)));
  };
  strip((await call(env, '/api/schedule', { as: VIEWER })).data);
  strip((await call(env, '/api/schedule', { as: OWNER })).data);
  assert.doesNotMatch((await call(env, '/api/export.csv', { as: OWNER })).text.split('\r\n')[0], /Requested|Variance/);
  assert.equal((await call(env, '/api/settings', { method: 'PATCH', as: VIEWER, body: { show_requested: true } })).status, 403);
  assert.equal((await call(env, '/api/settings', { method: 'PATCH', as: OWNER, body: { show_requested: true } })).status, 200);
  const o = (await call(env, '/api/schedule', { as: OWNER })).data;
  assert.equal(o.tasks.find((t) => t.id === 'booth').requested_date, null);
  assert.equal(o.tasks.find((t) => t.id === 'bett').requested_date, '2027-01-12');
  assert.equal(o.plan.tasks.bett.variance, -3);
  assert.match((await call(env, '/api/export.csv', { as: OWNER })).text.split('\r\n')[0], /Requested,Variance/);
  strip((await call(env, '/api/schedule', { as: VIEWER })).data);
  assert.doesNotMatch((await call(env, '/api/export.csv', { as: VIEWER })).text.split('\r\n')[0], /Requested/);
});

test('history of access changes is for the Editor only; CSV export works', async () => {
  const env = await seeded();
  await call(env, '/api/members', { method: 'POST', as: OWNER, body: { email: 'someone@overyondr.com', role: 'viewer' } });
  const mine = await call(env, '/api/history?limit=5', { as: OWNER });
  assert.ok(mine.data.items.some((h) => h.scope === 'access'));
  const theirs = await call(env, '/api/history?limit=50', { as: VIEWER });
  assert.ok(!theirs.data.items.some((h) => h.scope === 'access'));
  const csv = await call(env, '/api/export.csv', { as: VIEWER });
  assert.equal(csv.status, 200);
  assert.match(csv.text.split('\r\n')[0], /^Section,Item,Owner/);
});

test('removing someone in-app sticks, even though they are on ACCESS_EMAILS', async () => {
  const env = await seeded();
  assert.equal((await call(env, `/api/members/${encodeURIComponent(VIEWER)}/remove`, { method: 'POST', as: OWNER, body: {} })).status, 200);
  assert.equal((await call(env, '/api/me', { as: VIEWER })).status, 403);
  assert.equal((await call(env, `/api/members/${encodeURIComponent(OWNER)}/remove`, { method: 'POST', as: OWNER, body: {} })).status, 400, 'the owner can’t be removed');
  assert.equal((await call(env, '/api/members', { method: 'POST', as: OWNER, body: { email: 'someone@overyondr.com', role: 'editor' } })).status, 201);
  assert.equal((await call(env, '/api/me', { as: 'someone@overyondr.com' })).data.role, 'viewer', 'editor only comes from OWNER_EMAILS in production');
});

test('Ops health: token only, no personal data', async () => {
  const env = await seeded();
  assert.equal((await call(env, '/api/ops/health', { as: null })).status, 401);
  const ok = await call(env, '/api/ops/health', { as: null, headers: { 'x-ops-token': env.OPS_HEALTH_TOKEN } });
  assert.equal(ok.status, 200);
  assert.deepEqual(Object.keys(ok.data).sort(), ['db_ms', 'ok']);
});

test('timeline groups: Website V1.5 comes before the target windows; the Editor reorders with a History entry; CSV follows', async () => {
  const env = await seeded();
  const s = (await call(env, '/api/schedule', { as: OWNER })).data;
  const keys = s.sections.map((x) => x.key);
  assert.ok(keys.includes('website') && keys.includes('windows'));
  assert.ok(keys.indexOf('website') < keys.indexOf('windows'), `website before windows: ${keys.join(', ')}`);
  // CSV rows are grouped in the same order.
  const csv = (await call(env, '/api/export.csv', { as: OWNER })).text.split('\r\n').slice(1).filter(Boolean).map((l) => l.split(',')[0].replace(/^"|"$/g, ''));
  const firstRow = (title) => csv.indexOf(title);
  const title = (k) => s.sections.find((x) => x.key === k).title;
  assert.ok(firstRow(title('website')) >= 0 && firstRow(title('website')) < firstRow(title('windows')));
  // Reordering: Editor only, every key once, recorded in History.
  const swapped = [...keys];
  [swapped[keys.indexOf('website')], swapped[keys.indexOf('windows')]] = ['windows', 'website'];
  assert.equal((await call(env, '/api/sections/order', { method: 'PUT', as: VIEWER, body: { order: swapped } })).status, 403);
  assert.equal((await call(env, '/api/sections/order', { method: 'PUT', as: OWNER, body: { order: swapped.slice(1) } })).status, 400);
  assert.equal((await call(env, '/api/sections/order', { method: 'PUT', as: OWNER, body: { order: swapped } })).status, 200);
  assert.deepEqual((await call(env, '/api/schedule', { as: OWNER })).data.sections.map((x) => x.key), swapped);
  const h = (await call(env, '/api/history', { as: OWNER })).data;
  const entry = (h.items || h.history || h).find((x) => x.action === 'section.reorder');
  assert.ok(entry, 'history entry');
  assert.equal(entry.changes.length, 2);
  assert.equal((await call(env, '/api/sections/order', { method: 'PUT', as: OWNER, body: { order: keys } })).status, 200);
});
