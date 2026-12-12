// The staging twin (https://staging-schedule.overyondrdev.com, `wrangler deploy --env staging`). Everything here is OFF
// unless the Worker runs with STAGING = "1", which only `env.staging` in wrangler.jsonc sets (scripts/check-staging.mjs
// fails the build if the production config ever gets it). In production every /__staging/ path is a plain 404 and the
// test sign-in below never runs.
//
// What staging adds:
//   - A test sign-in for the fictional people in ./test-people.js: a `yondr_test_session` cookie (this host only), signed
//     with a staging-only key pair and verified by the UNCHANGED ./yondr-session.js, given the staging PUBLIC key
//     (STAGING_TEST_JWK) instead of the real one. Production has no STAGING_TEST_JWK, so it can't accept one.
//   - Test sign-ins are handed out by POST /__staging/test-login to (a) the end-to-end tests, holding a CI key (the
//     GitHub secret STAGING_TEST_SESSION_KEY; only its SHA-256 is stored here), or (b) an owner signed in for real
//     (OWNER_EMAILS), who wants to try the app as someone else ("Try it as someone else").
//   - POST /__staging/reset (CI key): empties the staging database and bucket, then loads the sample schedule
//     (src/sample.js: the fictional copy of the seed, test/fixtures/seed-fictional.json) and the fictional members.
//   - Nothing leaves staging: the app sends no email at all (the Inbox is in-app); the Outbox exists for parity.
//   - A "STAGING · test data" ribbon on every page, and [STAGING] in the tab title.
// Local development (`npm run dev` = this twin on localhost with DEV_EMAIL): the CI key is not needed, because DEV_EMAIL
// already signs you in as anyone on your own machine; the twin's database is then the local one.
// Staging-only tables (staging_test_keys, staging_outbox) are created here, never in production's database.
import { json } from './http.js';
import { loadSample } from './sample.js';
import { TEST_EMAILS, TEST_PEOPLE, testPerson } from './test-people.js';
import { sha256Hex } from './util.js';
import { loadAll, planOf, resetPlanCache } from './store.js';

const trimSlashes = (p) => p.replace(/\/+$/, '') || '/';
import { loginUrl, readCookie, SESSION_AUDIENCE, SESSION_ISSUER, verifySession, yondrUser } from './yondr-session.js';

export const TEST_COOKIE = 'yondr_test_session';
const TEST_SESSION_SECONDS = 2 * 3600;
const KEY_HEADER = 'x-staging-key';
const REPO = 'Overyondrdev/schedule';

export const isStaging = (env) => !!env && env.STAGING === '1';
const devLocal = (request, env) => !!env.DEV_EMAIL && /^(localhost|127\.0\.0\.1)$/.test(new URL(request.url).hostname);

// ------------------------------------------------------------------ test sign-in

/** The fictional test person signed in on staging, or null (always null in production). */
export async function stagingTestUser(request, env) {
  if (!isStaging(env) || !env.STAGING_TEST_JWK) return null;
  const token = readCookie(request, TEST_COOKIE);
  if (!token) return null;
  const user = await verifySession(token, { YONDR_AUTH_PUBLIC_JWK: env.STAGING_TEST_JWK, ALLOWED_EMAIL_DOMAINS: env.ALLOWED_EMAIL_DOMAINS });
  if (!user || !TEST_EMAILS.includes(user.email)) return null;
  const person = testPerson(user.email);
  return { email: user.email, name: person ? person.name : null, test: true };
}

const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));

/** A session token for a test person, signed with the staging-only private key (Worker secret STAGING_TEST_PRIVATE_JWK). */
export async function mintTestSession(env, email) {
  if (!isStaging(env) || !env.STAGING_TEST_PRIVATE_JWK || !env.STAGING_TEST_JWK) throw new Error('test sign-in is not set up');
  const pub = JSON.parse(env.STAGING_TEST_JWK);
  const priv = JSON.parse(env.STAGING_TEST_PRIVATE_JWK);
  const key = await crypto.subtle.importKey('jwk', { kty: priv.kty, crv: priv.crv, x: priv.x, y: priv.y, d: priv.d },
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const person = testPerson(email);
  const now = Math.floor(Date.now() / 1000);
  const h = enc({ alg: 'ES256', typ: 'JWT', kid: pub.kid });
  const p = enc({ typ: 'session', iss: SESSION_ISSUER, aud: SESSION_AUDIENCE, email, name: person ? person.name : null, staging_test: true,
    iat: now, nbf: now, exp: now + TEST_SESSION_SECONDS });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}

/** Is this request carrying a valid (unrevoked) CI key? (Local development with DEV_EMAIL needs none.) */
async function hasCiKey(request, env) {
  if (devLocal(request, env)) return true;
  const key = request.headers.get(KEY_HEADER) || '';
  if (key.length < 32) return false;
  const hash = await sha256Hex(key);
  const row = await env.DB.prepare('SELECT hash FROM staging_test_keys WHERE hash = ? AND revoked_at IS NULL').bind(hash).first();
  if (!row) return false;
  await env.DB.prepare('UPDATE staging_test_keys SET last_used_at = ? WHERE hash = ?').bind(new Date().toISOString(), hash).run();
  return true;
}

const owners = (env) => String(env.OWNER_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
/** An owner signed in with their real Yondr account (never a test session). */
async function realOwner(request, env) {
  const user = await yondrUser(request, env).catch(() => null);
  return user && owners(env).includes(user.email) ? user.email : null;
}

function sameOrigin(request, url) {
  const origin = request.headers.get('origin');
  try { return !!origin && new URL(origin).host === url.host; } catch { return false; }
}

// ------------------------------------------------------------------ staging-only tables (never in production)

let tablesReady = false;
export async function stagingTables(env) {
  if (tablesReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS staging_test_keys (hash TEXT PRIMARY KEY, label TEXT NOT NULL, created_by TEXT NOT NULL,
      created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS staging_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, kind TEXT,
      to_email TEXT NOT NULL, subject TEXT NOT NULL, text TEXT NOT NULL, html TEXT)`),
  ]);
  tablesReady = true;
}
export function resetStagingCache() { tablesReady = false; }

/** Staging: keep the emails in the Outbox instead of sending them. */
export async function captureEmails(env, messages) {
  if (!messages.length) return;
  await stagingTables(env);
  const ts = new Date().toISOString();
  await env.DB.batch(messages.map((m) => env.DB.prepare('INSERT INTO staging_outbox (created_at, kind, to_email, subject, text, html) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(ts, m.kind || null, m.to, String(m.subject).slice(0, 300), String(m.text).slice(0, 8000), String(m.html || '').slice(0, 60000))));
}

// ------------------------------------------------------------------ reset

/** Empty every table (not the CI keys) and the bucket, then load the sample workspace. Staging only. */
export async function resetStaging(env, { sample = true } = {}) {
  if (!isStaging(env)) throw new Error('not staging');
  await stagingTables(env);
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT IN ('d1_migrations', 'staging_test_keys', 'schema_meta')",
  ).all();
  resetPlanCache();
  // Revisions only ever go up, also across resets: other isolates keep the plan of a revision in memory (src/store.js),
  // and a restarted count would hand them a plan from before the reset (and stale-preview checks would pass wrongly).
  const prev = await env.DB.prepare("SELECT value FROM settings WHERE key = 'revision'").first().catch(() => null);
  const keepFrom = (Number(prev && prev.value) || 0) + 1;
  const seq = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'").first();
  // Staging only (checked above): the one place that empties tables and the bucket (scripts/check.mjs allows it here).
  await env.DB.batch([
    ...results.map((t) => env.DB.prepare(`DELETE FROM "${t.name.replace(/"/g, '')}"`)),
    ...(seq ? [env.DB.prepare('DELETE FROM sqlite_sequence')] : []),
  ]);
  let cursor;
  let files = 0;
  do {
    const page = await env.FILES.list({ cursor, limit: 1000 });
    if (page.objects.length) { await env.FILES.delete(page.objects.map((o) => o.key)); files += page.objects.length; }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const out = { people: Object.keys(TEST_PEOPLE).length, files_removed: files };
  const keepRevision = () => env.DB.prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('revision', ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).bind(String(keepFrom), new Date().toISOString()).run();
  if (sample) {
    out.sample = await loadSample(env);
    await keepRevision();
    // Day 1: the sample's plan is the agreed baseline, so nothing shows as behind (as in production).
    const plan = planOf(await loadAll(env));
    const finals = Object.fromEntries(Object.values(plan.tasks).filter((t) => t.final).map((t) => [t.id, t.final]));
    await env.DB.prepare("INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('baseline', ?, 'staging-sample', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(JSON.stringify({ at: new Date().toISOString(), by: 'staging-sample', finals }), new Date().toISOString()).run();
  } else await keepRevision();
  resetPlanCache();
  return out;
}

// ------------------------------------------------------------------ pages and endpoints

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const PAGE_CSP = "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const NO_STORE = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff' };

/** Styles for the ribbon and the staging pages (a file, so the strict CSP needs no inline styles). */
export const STAGING_CSS = `body{padding-bottom:64px}
.stg-ribbon{position:fixed;z-index:2147483646;left:50%;bottom:10px;transform:translateX(-50%);max-width:calc(100% - 24px);box-sizing:border-box;background:#B3261E;color:#fff;font:700 13px/1.3 Arial,sans-serif;letter-spacing:.04em;padding:7px 14px;border-radius:999px;box-shadow:0 2px 10px rgba(0,0,0,.25);text-align:center;pointer-events:auto}
.stg-ribbon a{color:#fff}
.stg-page{margin:0;background:#FAFBF7;color:#1E1E1E;font:16px/1.5 'Inter Tight',Arial,sans-serif}
.stg-page main{max-width:880px;margin:0 auto;padding:24px 16px 96px}
.stg-page h1{font:500 30px/1.2 Fraunces,Georgia,serif;color:#1C300B;margin:8px 0 12px}
.stg-page h2{font:500 21px/1.3 Fraunces,Georgia,serif;color:#1C300B;margin:28px 0 8px}
.stg-page a{color:#1C300B}
.stg-page .card{background:#fff;border:1px solid #E7ECDF;border-radius:12px;padding:14px 16px;margin:10px 0;overflow-wrap:anywhere}
.stg-page .muted{color:#4F6B35;font-size:14px}
.stg-page button{font:600 15px/1 'Inter Tight',Arial,sans-serif;background:#1C300B;color:#F4F9D1;border:0;border-radius:999px;padding:11px 18px;cursor:pointer}
.stg-page button.alt{background:#DAFF6B;color:#1C300B}
.stg-page button:focus-visible,.stg-page a:focus-visible,.stg-page input:focus-visible{outline:3px solid #1C300B;outline-offset:2px}
.stg-page input{font:inherit;padding:9px 12px;border:1px solid #9DAE7E;border-radius:8px;max-width:100%}
.stg-page pre{white-space:pre-wrap;font:14px/1.5 ui-monospace,Menlo,monospace;margin:8px 0 0}
.stg-page code.key{display:block;padding:12px;background:#F4F9D1;border-radius:8px;font-size:15px;user-select:all;overflow-wrap:anywhere}
.stg-page .row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.stg-page form{margin:0}
`;

export const RIBBON = '<div class="stg-ribbon" role="note" aria-label="Staging">STAGING · test data, not the live Yondr Brand Schedule · <a href="/__staging/outbox">Outbox</a> · <a href="/__staging/">Staging tools</a></div>';

function page(title, body, status = 200) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${esc(title)} · Staging · Yondr Brand Schedule</title><link rel="stylesheet" href="/__staging/staging.css"></head>
<body class="stg-page">${RIBBON}<main><p class="muted"><a href="/">← Yondr Brand Schedule (staging)</a> · <a href="/__staging/">Staging tools</a> · <a href="/__staging/outbox">Outbox</a></p>${body}</main></body></html>`,
  { status, headers: { ...NO_STORE, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PAGE_CSP, 'x-frame-options': 'DENY' } });
}

/** Add the ribbon (and its stylesheet) to an HTML response. Staging only. */
export async function withRibbon(res) {
  if (res.status !== 200 || !(res.headers.get('content-type') || '').includes('text/html') || !res.body) return res;
  const html = await res.text();
  if (html.includes('class="stg-ribbon"')) return new Response(html, res);
  const out = html.replace(/<title>/i, '<title>[STAGING] ')
    // The feedback widget from the feedback tool's staging twin: nothing from staging reaches the live tool.
    .replace('https://feedback.overyondrdev.com/widget.js', 'https://staging-feedback.overyondrdev.com/widget.js')
    .replace(/<\/head>/i, '<link rel="stylesheet" href="/__staging/staging.css" />\n</head>')
    .replace(/<body([^>]*)>/i, (m) => m + RIBBON);
  const headers = new Headers(res.headers);
  headers.delete('etag');
  headers.delete('content-length');
  headers.set('cache-control', 'private, no-cache');
  return new Response(out, { status: res.status, headers });
}

const testCookie = (value, maxAge) => `${TEST_COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
const notFoundText = () => new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

/** Every /__staging/ path. `signedIn` is who is signed in (a test or a real person), or null. A plain 404 in production. */
export async function stagingRoute(request, env, url, signedIn) {
  if (!isStaging(env)) return notFoundText();
  const path = trimSlashes(url.pathname) || '/';
  const method = request.method;
  if (path === '/__staging/staging.css' && (method === 'GET' || method === 'HEAD')) {
    return new Response(method === 'HEAD' ? null : STAGING_CSS, { headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff' } });
  }
  await stagingTables(env);

  // ---- CI endpoints (CI key in the X-Staging-Key header) and the owner's "Try it as someone else" form.
  if (path === '/__staging/test-login' && method === 'POST') {
    const form = (request.headers.get('content-type') || '').includes('application/x-www-form-urlencoded');
    const b = form ? Object.fromEntries(await request.formData()) : await request.json().catch(() => ({}));
    const as = String(b.as || '').trim().toLowerCase();
    const allowed = (await hasCiKey(request, env)) || (sameOrigin(request, url) && !!(await realOwner(request, env)));
    if (!allowed) return json({ error: 'A CI key (X-Staging-Key) or an owner signed in with their own account is required.' }, 403);
    if (!TEST_EMAILS.includes(as)) return json({ error: 'Not a staging test person.', people: TEST_EMAILS }, 400);
    const cookie = testCookie(await mintTestSession(env, as), TEST_SESSION_SECONDS);
    if (form) return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': cookie, 'cache-control': 'no-store' } });
    return json({ ok: true, email: as, expires_in: TEST_SESSION_SECONDS }, 200, { 'set-cookie': cookie });
  }
  if (path === '/__staging/test-logout' && method === 'POST') {
    if (!sameOrigin(request, url) && !(await hasCiKey(request, env))) return json({ error: 'Request blocked.' }, 403);
    return new Response(null, { status: 303, headers: { location: '/__staging/', 'set-cookie': testCookie('', 0), 'cache-control': 'no-store' } });
  }
  if (path === '/__staging/reset' && method === 'POST') {
    if (!(await hasCiKey(request, env))) return json({ error: 'A CI key (X-Staging-Key) is required.' }, 403);
    const b = await request.json().catch(() => ({}));
    return json({ ok: true, ...(await resetStaging(env, { sample: b.sample !== false })) });
  }

  // ---- Everything else needs a sign-in (real or test), like the rest of the app.
  if (!signedIn) {
    return method === 'GET' && !path.endsWith('.json')
      ? new Response(null, { status: 302, headers: { location: loginUrl(request), 'cache-control': 'no-store' } })
      : json({ error: 'Please sign in.' }, 401);
  }
  if (path === '/__staging/outbox.json' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, created_at, kind, to_email, subject, text FROM staging_outbox ORDER BY id DESC LIMIT 200').all();
    return json({ items: results });
  }
  if (path === '/__staging/outbox' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, created_at, kind, to_email, subject, text FROM staging_outbox ORDER BY id DESC LIMIT 100').all();
    return page('Outbox', `<h1>Outbox</h1><p>Every email staging would have sent. Nothing here was sent; the newest 100 are shown. Reset empties it.</p>${results.length
      ? results.map((m) => `<div class="card"><div class="muted">${esc(m.created_at.replace('T', ' ').slice(0, 19))} UTC · ${esc(m.kind)} · to ${esc(m.to_email)}</div>
<b>${esc(m.subject)}</b><pre>${esc(m.text)}</pre></div>`).join('')
      : '<p class="card">No emails yet.</p>'}`);
  }

  // ---- Owner tools: CI keys and "Try it as someone else" (a real owner session only, never a test session).
  const owner = await realOwner(request, env);
  if (path === '/__staging/keys' && method === 'POST') {
    if (!owner || !sameOrigin(request, url)) return json({ error: 'Only an owner, signed in with their own account, can do this.' }, 403);
    const b = Object.fromEntries(await request.formData());
    if (b.revoke) {
      await env.DB.prepare('UPDATE staging_test_keys SET revoked_at = ? WHERE hash = ? AND revoked_at IS NULL').bind(new Date().toISOString(), String(b.revoke)).run();
      return new Response(null, { status: 303, headers: { location: '/__staging/' } });
    }
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const key = `stgkey_${b64u(raw)}`;
    const label = String(b.label || 'GitHub Actions').slice(0, 80);
    await env.DB.prepare('INSERT INTO staging_test_keys (hash, label, created_by, created_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256Hex(key), label, owner, new Date().toISOString()).run();
    return page('New CI key', `<h1>Your new CI key</h1>
<p>Copy it now: it is shown <strong>only once</strong> and only its fingerprint is stored. Don't paste it into chat or email.</p>
<code class="key">${esc(key)}</code>
<h2>Add it to GitHub (one time)</h2>
<ol><li>Open <a href="https://github.com/${REPO}/settings/secrets/actions/new" rel="noreferrer" target="_blank">github.com/${REPO} → Settings → Secrets and variables → Actions → New repository secret</a>.</li>
<li>Name: <strong>STAGING_TEST_SESSION_KEY</strong></li><li>Secret: paste the key above, then <strong>Add secret</strong>.</li></ol>
<p>Revoke a key any time on the <a href="/__staging/">staging tools</a> page.</p>`);
  }
  if (path === '/__staging' && method === 'GET') {
    const keys = owner ? (await env.DB.prepare('SELECT hash, label, created_at, last_used_at FROM staging_test_keys WHERE revoked_at IS NULL ORDER BY created_at DESC').all()).results : [];
    const acting = !!(await stagingTestUser(request, env));
    return page('Staging tools', `<h1>Staging: Yondr Brand Schedule</h1>
<p>This is the <strong>staging twin</strong> of the Yondr Brand Schedule: the next version of the code, with fictional people and a sample schedule.
Try changes here before they go live. Nothing you do here touches the live app, and no email is sent (it goes to the <a href="/__staging/outbox">Outbox</a>).</p>
<p class="muted">You are signed in as <strong>${esc(signedIn)}</strong>${acting ? ' (a staging test person)' : ''}.</p>
${acting ? `<form method="post" action="/__staging/test-logout"><button type="submit" class="alt">Stop acting as ${esc(signedIn)}</button></form>` : ''}
${owner ? `<h2>Try it as someone else</h2><p>Sign in as one of the fictional test people to see the app as their role (for 2 hours, on staging only).</p>
<div class="row">${Object.values(TEST_PEOPLE).filter((p) => p.kind === 'staff').map((p) => `<form method="post" action="/__staging/test-login"><input type="hidden" name="as" value="${esc(p.email)}"><button type="submit">${esc(p.name)} · ${esc(p.role)}</button></form>`).join('')}</div>
<h2>CI keys for the end-to-end tests</h2>
<p>The automatic tests sign in as the test people with a CI key, kept as the GitHub secret <strong>STAGING_TEST_SESSION_KEY</strong>.</p>
${keys.map((k) => `<div class="card row"><span><strong>${esc(k.label)}</strong> · created ${esc(k.created_at.slice(0, 10))} · last used ${esc(k.last_used_at ? k.last_used_at.replace('T', ' ').slice(0, 16) : 'never')}</span><form method="post" action="/__staging/keys"><input type="hidden" name="revoke" value="${esc(k.hash)}"><button type="submit" class="alt">Revoke</button></form></div>`).join('')}
<form method="post" action="/__staging/keys" class="row"><label for="label">Label</label><input id="label" name="label" value="GitHub Actions" maxlength="80"><button type="submit">Create a CI key</button></form>`
    : '<p class="muted">Owners signed in with their own account also see the test sign-in and CI key tools here.</p>'}`);
  }
  return json({ error: 'Not found' }, 404);
}
