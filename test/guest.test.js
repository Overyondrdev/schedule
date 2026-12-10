// Guest sign-in (src/guest.js): the owner's choice that a guest signs in by entering their email address (no email
// check), rolling device sessions, revocation, rate limits, and the rules that keep it apart from the Yondr sign-in.
// Plus the optional email confirmation (owner setting, off by default).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, cookieFrom, GUEST, NOBODY, OWNER, seeded, VIEWER } from './helpers.js';

const UA = { 'user-agent': 'Mozilla/5.0 (Macintosh; Mac OS X) Chrome/140 Safari/537', 'cf-connecting-ip': '198.51.100.7' };
const signIn = (env, email, opts = {}) => call(env, '/signin', { method: 'POST', as: null, csrf: false, form: { email, next: opts.next || '/' }, headers: { ...UA, ...(opts.headers || {}) }, ...opts });

test('a guest on the list signs in by typing their email: a host-only rolling cookie, in History and the Inbox', async () => {
  const env = await seeded();
  const r = await signIn(env, GUEST.toUpperCase(), { next: '/table' });
  assert.equal(r.status, 303);
  assert.equal(r.res.headers.get('location'), '/table');
  const set = r.res.headers.get('set-cookie');
  assert.match(set, /^__Host-yondr_schedule_guest=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=7776000$/);
  assert.doesNotMatch(set, /Domain=/i);
  const token = cookieFrom(r.res).split('=')[1];
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM guest_sessions WHERE hash = ?').get(token).n, 0, 'only a hash is stored');
  const me = await call(env, '/api/me', { as: null, cookie: cookieFrom(r.res) });
  assert.equal(me.status, 200);
  assert.equal(me.data.email, GUEST);
  assert.equal(me.data.kind, 'guest');
  assert.equal(me.data.role, 'viewer');
  const hist = (await call(env, '/api/history?limit=5', { as: OWNER })).data.items;
  assert.match(hist.find((h) => h.action === 'guest.signin').summary, /signed in with their email address on Chrome on Mac/);
  assert.equal((await call(env, '/api/history?limit=50', { as: VIEWER })).data.items.filter((h) => h.action === 'guest.signin').length, 0, 'access history is the Editor’s');
  const note = (await call(env, '/api/inbox', { as: OWNER })).data.items.find((n) => n.kind === 'device');
  assert.match(note.text, /new device/);
});

test('guests view and comment like other members, and never edit', async () => {
  const env = await seeded();
  const cookie = cookieFrom((await signIn(env, GUEST)).res);
  assert.equal((await call(env, '/api/schedule', { as: null, cookie })).status, 200);
  assert.equal((await call(env, '/api/comments', { method: 'POST', as: null, cookie, body: { target_type: 'task', target_id: 'gl', body: 'Is the palette final?' } })).status, 201);
  assert.equal((await call(env, '/api/tasks/gl', { method: 'PATCH', as: null, cookie, body: { priority: 1 } })).status, 403);
  assert.equal((await call(env, '/api/lanes/tess/order', { method: 'PUT', as: null, cookie, body: { order: [] } })).status, 403);
  assert.equal((await call(env, '/api/members', { as: null, cookie })).status, 403);
  assert.equal((await call(env, '/api/tasks/gl/actuals', { method: 'POST', as: null, cookie, body: { phase: 'round1', event: 'delivered', date: '2027-01-29' } })).status, 403);
  // Even as a contributor on their lane, they only propose (the Editor confirms).
  await call(env, `/api/members/${encodeURIComponent(GUEST)}`, { method: 'PATCH', as: OWNER, body: { role: 'contributor', lane: 'tess' } });
  const p = await call(env, '/api/tasks/booth/actuals', { method: 'POST', as: null, cookie, body: { phase: 'round1', event: 'delivered', date: '2026-12-21' } });
  assert.equal(p.data.status, 'proposed');
});

test('an address not on the list gets the polite no-access page (staff and strangers alike can’t use the box)', async () => {
  const env = await seeded();
  const r = await signIn(env, 'someone@example.com');
  assert.equal(r.status, 403);
  assert.match(r.text, /This email doesn’t have access\. Ask Chad’s team to add you\./);
  assert.equal(r.res.headers.get('set-cookie'), null);
  // Yondr addresses always use Google, even ones on the list.
  const staff = await signIn(env, VIEWER);
  assert.equal(staff.status, 200);
  assert.match(staff.text, /Yondr accounts sign in with Google/);
  assert.equal(staff.res.headers.get('set-cookie'), null);
  // A request from another site is refused.
  assert.equal((await signIn(env, GUEST, { origin: 'https://evil.example' })).status, 403);
  // A removed guest is refused like anyone else.
  await call(env, `/api/members/${encodeURIComponent(GUEST)}/remove`, { method: 'POST', as: OWNER, body: {} });
  assert.equal((await signIn(env, GUEST, { headers: { 'cf-connecting-ip': '198.51.100.9' } })).status, 403);
});

test('attempts are rate-limited per network address', async () => {
  const env = await seeded();
  for (let i = 0; i < 10; i++) assert.notEqual((await signIn(env, `someone${i}@example.com`)).status, 429);
  const blocked = await signIn(env, GUEST);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.res.headers.get('set-cookie'), null, 'not even a guest on the list gets in while blocked');
  assert.equal((await signIn(env, GUEST, { headers: { 'cf-connecting-ip': '203.0.113.5' } })).status, 303, 'another network is not affected');
});

test('rolling session: every visit renews it; idleness, sign-out or the Editor end it', async () => {
  const env = await seeded();
  const cookie = cookieFrom((await signIn(env, GUEST)).res);
  env.DB.sqlite.prepare("UPDATE guest_sessions SET last_seen_at = '2026-01-01T00:00:00.000Z', expires_at = ?").run(new Date(Date.now() + 86400_000).toISOString());
  const visit = await call(env, '/api/me', { as: null, cookie });
  assert.match(visit.res.headers.get('set-cookie') || '', /^__Host-yondr_schedule_guest=.*Max-Age=7776000$/, 'the cookie is renewed');
  const exp = env.DB.sqlite.prepare('SELECT expires_at FROM guest_sessions').get().expires_at;
  assert.ok(Date.parse(exp) > Date.now() + 89 * 86400_000, 'expiry moved 90 days on');
  // Idle past the limit: asked to sign in again.
  env.DB.sqlite.prepare("UPDATE guest_sessions SET expires_at = '2026-01-01T00:00:00.000Z'").run();
  const ended = await call(env, '/', { as: null, cookie });
  assert.equal(ended.status, 401);
  assert.match(ended.text, /Please sign in again/);
  // The Editor signs a device out.
  const c2 = cookieFrom((await signIn(env, GUEST)).res);
  const dev = (await call(env, '/api/members', { as: OWNER })).data.devices.find((d) => d.active);
  assert.equal((await call(env, `/api/devices/${dev.id}/revoke`, { method: 'POST', as: OWNER, body: {} })).status, 200);
  assert.equal((await call(env, '/api/me', { as: null, cookie: c2 })).status, 401);
  // The guest signs out themselves.
  const c3 = cookieFrom((await signIn(env, GUEST)).res);
  const out = await call(env, '/signout', { method: 'POST', as: null, cookie: c3, csrf: false });
  assert.equal(out.status, 303);
  assert.equal((await call(env, '/api/me', { as: null, cookie: c3 })).status, 401);
  // Removing the guest ends every device.
  const c4 = cookieFrom((await signIn(env, GUEST)).res);
  await call(env, `/api/members/${encodeURIComponent(GUEST)}/remove`, { method: 'POST', as: OWNER, body: {} });
  assert.equal((await call(env, '/api/me', { as: null, cookie: c4 })).status, 401);
});

test('the guest path never mixes with the Yondr sign-in', async () => {
  const env = await seeded();
  const cookie = cookieFrom((await signIn(env, GUEST)).res);
  assert.equal((await call(env, '/api/me', { as: GUEST })).status, 401, 'a Yondr session for a non-Yondr address is refused by the unchanged session.js');
  assert.equal((await call(env, '/api/me', { as: NOBODY, cookie })).status, 403, 'a Yondr session wins and is checked on its own');
  // A guest session can never belong to a Yondr address (even if one were written into the table).
  env.DB.sqlite.prepare('UPDATE guest_sessions SET email = ?').run(VIEWER);
  assert.equal((await call(env, '/api/me', { as: null, cookie })).status, 403);
});

test('optional email confirmation (owner setting, off by default): same answer for anyone, a one-time 15-minute link', async () => {
  const env = await seeded();
  assert.equal((await call(env, '/api/members', { as: OWNER })).data.email_confirmation, false);
  assert.equal((await call(env, '/api/settings', { method: 'PATCH', as: VIEWER, body: { guest_email_confirmation: true } })).status, 403);
  assert.equal((await call(env, '/api/settings', { method: 'PATCH', as: OWNER, body: { guest_email_confirmation: true } })).status, 200);
  const a = await signIn(env, 'someone@example.com');
  const b = await signIn(env, GUEST);
  assert.equal(a.status, 200);
  assert.equal(a.text, b.text, 'nobody can tell which addresses are on the list');
  assert.equal(b.res.headers.get('set-cookie'), null, 'no session without the link');
  assert.equal(env.EMAIL.sent.length, 1);
  const msg = env.EMAIL.sent[0];
  assert.equal(msg.to, GUEST);
  assert.equal(msg.from.email, 'schedule@overyondrdev.com');
  const link = new URL(msg.text.match(/https:\/\/\S+/)[0]).pathname;
  assert.match((await call(env, link, { as: null })).text, /Continue to the schedule/, 'opening the link uses nothing');
  const used = await call(env, link, { method: 'POST', as: null, csrf: false, headers: UA });
  assert.equal(used.status, 303);
  assert.equal((await call(env, '/api/me', { as: null, cookie: cookieFrom(used.res) })).data.email, GUEST);
  assert.equal((await call(env, link, { method: 'POST', as: null, csrf: false, headers: UA })).status, 410, 'it works once');
  // Resend is used when its key is set.
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push([String(url), JSON.parse(init.body)]); return new Response('{}', { status: 200 }); };
  try {
    const env2 = await seeded({ RESEND_API_KEY: 'test-only-not-a-key' });
    await call(env2, '/api/settings', { method: 'PATCH', as: OWNER, body: { guest_email_confirmation: true } });
    await signIn(env2, GUEST);
    assert.equal(calls[0][0], 'https://api.resend.com/emails');
    assert.deepEqual(calls[0][1].to, [GUEST]);
  } finally { globalThis.fetch = realFetch; }
});

test('a guest on ACCESS_EMAILS can sign in before anyone else has ever opened the schedule', async () => {
  const { makeEnv } = await import('./helpers.js');
  const env = await makeEnv();
  const r = await signIn(env, GUEST);
  assert.equal(r.status, 303);
});
