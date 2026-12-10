// Guest sign-in (src/guest.js): the external designer's email sign-in and personal link, rolling device sessions,
// revocation, and the rules that keep it apart from the Yondr sign-in.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, cookieFrom, GUEST, NOBODY, OWNER, seeded, session, VIEWER } from './helpers.js';

const personalLink = async (env) => {
  const r = await call(env, `/api/members/${encodeURIComponent(GUEST)}/link`, { method: 'POST', as: OWNER, body: {} });
  assert.equal(r.status, 201);
  return new URL(r.data.link).pathname;
};
const useLink = (env, path, opts = {}) => call(env, path, { method: 'POST', as: null, csrf: false, headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Mac OS X) Chrome/140 Safari/537' }, ...opts });

test('personal link: never expires, reusable, hash only, a host-only rolling cookie, logged and noted', async () => {
  const env = await seeded();
  const path = await personalLink(env);
  assert.match(path, /^\/k\/[A-Za-z0-9_-]{43}$/);
  const token = path.slice(3);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM signin_links WHERE hash = ?').get(token).n, 0, 'the token itself is never stored');
  // Opening the link shows a button and uses nothing.
  const page = await call(env, path, { as: null });
  assert.equal(page.status, 200);
  assert.match(page.text, /Continue to the schedule/);
  assert.match(page.text, /like a password/);
  // A cross-site POST can't use it.
  assert.equal((await useLink(env, path, { origin: 'https://evil.example' })).status, 403);
  const r = await useLink(env, path);
  assert.equal(r.status, 303);
  const set = r.res.headers.get('set-cookie');
  assert.match(set, /^__Host-yondr_schedule_guest=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=7776000$/);
  assert.doesNotMatch(set, /Domain=/i);
  const me = await call(env, '/api/me', { as: null, cookie: cookieFrom(r.res) });
  assert.equal(me.status, 200);
  assert.equal(me.data.email, GUEST);
  assert.equal(me.data.kind, 'guest');
  assert.equal(me.data.via, 'guest');
  // Reusable (a bookmark on a second device).
  assert.equal((await useLink(env, path)).status, 303);
  const inbox = (await call(env, '/api/inbox', { as: OWNER })).data.items.filter((n) => n.kind === 'device');
  assert.equal(inbox.length, 2, 'each new device is noted in the Editor’s inbox');
  const hist = (await call(env, '/api/history?limit=20', { as: OWNER })).data.items.filter((h) => h.action === 'guest.signin');
  assert.equal(hist.length, 2, 'every use is logged');
  // A new personal link replaces the old one; switching it off ends it.
  const path2 = await personalLink(env);
  assert.equal((await useLink(env, path)).status, 410);
  assert.equal((await call(env, `/api/members/${encodeURIComponent(GUEST)}/link/revoke`, { method: 'POST', as: OWNER, body: {} })).status, 200);
  assert.equal((await useLink(env, path2)).status, 410);
});

test('rolling session: every visit renews it; only idleness or the Editor ends it', async () => {
  const env = await seeded();
  const r = await useLink(env, await personalLink(env));
  const cookie = cookieFrom(r.res);
  const before = env.DB.sqlite.prepare('SELECT expires_at FROM guest_sessions').get().expires_at;
  env.DB.sqlite.prepare("UPDATE guest_sessions SET last_seen_at = '2026-01-01T00:00:00.000Z', expires_at = ?").run(new Date(Date.now() + 86400_000).toISOString());
  const visit = await call(env, '/api/me', { as: null, cookie });
  assert.match(visit.res.headers.get('set-cookie') || '', /^__Host-yondr_schedule_guest=.*Max-Age=7776000$/, 'the cookie is renewed');
  const after = env.DB.sqlite.prepare('SELECT expires_at FROM guest_sessions').get().expires_at;
  assert.ok(after >= before, 'expiry moved 90 days on');
  // Idle for longer than the limit: signed out, with the email sign-in form.
  env.DB.sqlite.prepare("UPDATE guest_sessions SET expires_at = '2026-01-01T00:00:00.000Z'").run();
  const ended = await call(env, '/', { as: null, cookie });
  assert.equal(ended.status, 401);
  assert.match(ended.text, /Email me a sign-in link/);
  // The Editor signs a device out.
  const r2 = await useLink(env, await personalLink(env));
  const dev = (await call(env, '/api/members', { as: OWNER })).data.devices.find((d) => d.active);
  assert.equal((await call(env, `/api/devices/${dev.id}/revoke`, { method: 'POST', as: OWNER, body: {} })).status, 200);
  assert.equal((await call(env, '/api/me', { as: null, cookie: cookieFrom(r2.res) })).status, 401);
});

test('email sign-in: same answer for anyone, a one-time 15-minute link for a guest member, rate-limited', async () => {
  const env = await seeded();
  const ask = (email) => call(env, '/signin', { method: 'POST', as: null, csrf: false, form: { email }, headers: { 'cf-connecting-ip': '198.51.100.7' } });
  const a = await ask('stranger@example.org');
  const b = await ask(GUEST);
  const c = await ask(VIEWER);
  assert.equal(a.status, 200);
  assert.equal(a.text, b.text, 'nobody can tell which addresses are on the list');
  assert.equal(a.text, c.text);
  assert.equal(env.EMAIL.sent.length, 1, 'only the guest member is emailed (staff use Google)');
  const msg = env.EMAIL.sent[0];
  assert.equal(msg.to, GUEST);
  assert.equal(msg.from.email, 'schedule@overyondrdev.com');
  const link = new URL(msg.text.match(/https:\/\/\S+/)[0]).pathname;
  assert.match(link, /^\/signin\/[A-Za-z0-9_-]{43}$/);
  const row = env.DB.sqlite.prepare("SELECT expires_at FROM signin_links WHERE kind = 'email'").get();
  assert.ok(Date.parse(row.expires_at) - Date.now() <= 15 * 60_000 + 1000);
  // Works once.
  const used = await useLink(env, link);
  assert.equal(used.status, 303);
  assert.equal((await call(env, '/api/me', { as: null, cookie: cookieFrom(used.res) })).data.email, GUEST);
  assert.equal((await useLink(env, link)).status, 410);
  // Rate limit: at most 3 per address per 15 minutes.
  await ask(GUEST); await ask(GUEST);
  const n = env.EMAIL.sent.length;
  await ask(GUEST);
  assert.equal(env.EMAIL.sent.length, n, 'the 4th request sends nothing');
  // An expired emailed link doesn't work.
  env.DB.sqlite.prepare("UPDATE signin_links SET expires_at = '2026-01-01T00:00:00.000Z' WHERE kind = 'email' AND used_at IS NULL").run();
  const last = new URL(env.EMAIL.sent[env.EMAIL.sent.length - 1].text.match(/https:\/\/\S+/)[0]).pathname;
  assert.equal((await useLink(env, last)).status, 410);
  // A request from another site is refused.
  assert.equal((await call(env, '/signin', { method: 'POST', as: null, csrf: false, form: { email: GUEST }, origin: 'https://evil.example' })).status, 403);
});

test('email sign-in uses Resend when RESEND_API_KEY is set; without any transport it sends nothing', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push([String(url), JSON.parse(init.body)]); return new Response('{}', { status: 200 }); };
  try {
    const env = await seeded({ RESEND_API_KEY: 'test-only-not-a-key' });
    await call(env, '/signin', { method: 'POST', as: null, csrf: false, form: { email: GUEST } });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'https://api.resend.com/emails');
    assert.deepEqual(calls[0][1].to, [GUEST]);
    assert.equal(env.EMAIL.sent.length, 0);
  } finally { globalThis.fetch = realFetch; }
  const env2 = await seeded({ EMAIL: undefined });
  const r = await call(env2, '/signin', { method: 'POST', as: null, csrf: false, form: { email: GUEST } });
  assert.equal(r.status, 200);
  assert.match((await call(env2, '/api/members', { as: OWNER })).data.email_transport, /^off$/);
});

test('guest access ends when they are removed, and never mixes with the Yondr sign-in', async () => {
  const env = await seeded();
  const r = await useLink(env, await personalLink(env));
  const cookie = cookieFrom(r.res);
  // Staff never get a personal link; a Yondr session for a non-Yondr address is refused by the unchanged session.js.
  assert.equal((await call(env, `/api/members/${encodeURIComponent(VIEWER)}/link`, { method: 'POST', as: OWNER, body: {} })).status, 400);
  assert.equal((await call(env, '/api/me', { as: GUEST })).status, 401);
  // A guest cookie doesn't help a Yondr person who isn't on the list.
  assert.equal((await call(env, '/api/me', { as: NOBODY, cookie })).status, 403);
  // Guests can't manage access or change the plan.
  assert.equal((await call(env, '/api/members', { as: null, cookie })).status, 403);
  assert.equal((await call(env, '/api/tasks/booth', { method: 'PATCH', as: null, cookie, body: { priority: 1 } })).status, 403);
  // Removed: every device and link stops at once.
  await call(env, `/api/members/${encodeURIComponent(GUEST)}/remove`, { method: 'POST', as: OWNER, body: {} });
  assert.equal((await call(env, '/api/me', { as: null, cookie })).status, 401);
  const s = await session(OWNER);
  assert.ok(s.length > 10);
});
