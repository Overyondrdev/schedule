// The Yondr home's hub API (src/hub.js): only through the binding-only `Hub` entrypoint, members only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hub } from '../src/index.js';
import { BASE, call, makeEnv, NOBODY, OWNER, seeded, session, VIEWER } from './helpers.js';

async function hub(env, path, as) {
  const headers = as ? { cookie: `yondr_session=${await session(as)}` } : {};
  const res = await Hub.fetch(new Request(BASE + path, { headers }), env);
  return { status: res.status, cache: res.headers.get('cache-control'), data: await res.json() };
}
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

test('the public host answers 404 on /api/hub/*, even for a member', async () => {
  const env = await makeEnv();
  for (const p of ['/api/hub/summary', '/api/hub/search?q=x']) assert.equal((await call(env, p, { as: OWNER })).status, 404);
});

test('the Hub entrypoint: two GET paths only; signed out is 401', async () => {
  const env = await makeEnv();
  assert.equal((await hub(env, '/api/schedule', VIEWER)).status, 404);
  assert.equal((await hub(env, '/api/hub/summary')).status, 401);
});

test('members get the upcoming key dates and their unread inbox; others get nothing about the schedule', async () => {
  const env = await seeded();
  const ins = (id, name, date, soft = 0) => env.DB.prepare('INSERT INTO milestones (id, date, name, soft, sort) VALUES (?, ?, ?, ?, 0)').bind(id, date, name, soft).run();
  await ins('hub-past', 'Old launch', day(-30));
  await ins('hub-soon', 'Website V1.5 live', day(5));
  await ins('hub-far', 'Far future', day(400));
  await env.DB.prepare("INSERT INTO inbox (email, kind, text, actor, created_at) VALUES (?, 'question', 'Ben asked about the booth', ?, ?)").bind(OWNER, VIEWER, new Date().toISOString()).run();

  const o = await hub(env, '/api/hub/summary', OWNER);
  assert.equal(o.status, 200);
  assert.match(o.cache, /no-store/);
  assert.equal(o.data.role, 'editor');
  const ids = o.data.key_dates.map((d) => d.id);
  assert.ok(ids.includes('hub-soon'));
  assert.ok(!ids.includes('hub-past') && !ids.includes('hub-far'));
  assert.ok(o.data.key_dates.length <= 6);
  assert.deepEqual(o.data.needs_you.map((n) => [n.kind, n.title]), [['question', 'Ben asked about the booth']]);

  const v = await hub(env, '/api/hub/summary', VIEWER);
  assert.equal(v.data.role, 'viewer');
  assert.deepEqual(v.data.needs_you, []);

  const n = await hub(env, '/api/hub/summary', NOBODY);
  assert.equal(n.status, 200);
  assert.equal(n.data.role, null);
  assert.deepEqual(n.data.key_dates, []);
  assert.deepEqual((await hub(env, '/api/hub/search?q=website', NOBODY)).data.results, []);
});

test('search: members find key dates by name', async () => {
  const env = await seeded();
  await env.DB.prepare('INSERT INTO milestones (id, date, name, soft, sort) VALUES (?, ?, ?, 0, 0)').bind('hub-m', day(10), 'Hubtest summit').run();
  const s = await hub(env, '/api/hub/search?q=hubtest', VIEWER);
  assert.deepEqual(s.data.results.map((r) => [r.type, r.id]), [['key_date', 'hub-m']]);
});
