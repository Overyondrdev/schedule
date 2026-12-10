// Test doubles: D1 over node:sqlite (in memory), an R2 bucket, an email binding, and signed Yondr sessions.
// People are fictional (scripts/check.mjs).
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { resetAccessCache } from '../src/auth.js';
import { resetSchemaCache } from '../src/schema.js';
import { resetStagingCache } from '../src/staging.js';
import { resetPlanCache } from '../src/store.js';
import worker from '../src/index.js';

export { worker };
export const SEED = JSON.parse(readFileSync(new URL('./fixtures/seed-fictional.json', import.meta.url), 'utf8'));

export function fakeD1(sqlite = new DatabaseSync(':memory:')) {
  const plain = (r) => (r == null ? null : { ...r });
  const reads = (sql) => /^\s*(SELECT|PRAGMA|WITH)/i.test(sql) || /\bRETURNING\b/i.test(sql);
  class Stmt {
    constructor(sql, args = []) { this.sql = sql; this.args = args; }
    bind(...args) { return new Stmt(this.sql, args.map((a) => (a === undefined ? null : typeof a === 'boolean' ? Number(a) : a))); }
    async first() { return plain(sqlite.prepare(this.sql).get(...this.args)); }
    async all() { return { results: sqlite.prepare(this.sql).all(...this.args).map(plain), success: true }; }
    async run() { const r = sqlite.prepare(this.sql).run(...this.args); return { success: true, meta: { changes: Number(r.changes) } }; }
  }
  return {
    sqlite,
    prepare: (sql) => new Stmt(sql),
    async batch(stmts) {
      sqlite.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) {
          const st = sqlite.prepare(s.sql);
          if (reads(s.sql)) out.push({ results: st.all(...s.args).map(plain) });
          else { const r = st.run(...s.args); out.push({ results: [], meta: { changes: Number(r.changes) } }); }
        }
        sqlite.exec('COMMIT');
        return out;
      } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
    },
  };
}

export function fakeR2() {
  const m = new Map();
  return {
    map: m,
    async put(key, value, opts = {}) { m.set(key, { bytes: new Uint8Array(value instanceof ArrayBuffer ? value : await new Response(value).arrayBuffer()), opts }); return { key }; },
    async get(key) { const o = m.get(key); return o ? { size: o.bytes.byteLength, body: new Response(o.bytes).body } : null; },
    async list() { return { objects: [...m.keys()].map((key) => ({ key })), truncated: false }; },
    async delete(keys) { for (const k of [].concat(keys)) m.delete(k); },
  };
}
export function fakeMail() {
  const sent = [];
  return { sent, async send(msg) { sent.push(msg); } };
}

// Fictional people (scripts/check.mjs).
export const OWNER = 'ada.owner@overyondr.com';      // the Editor (OWNER_EMAILS)
export const VIEWER = 'ben.viewer@overyondr.com';    // on ACCESS_EMAILS
export const DESIGNER = 'dee.designer@overyondr.com'; // a contributor on the tess lane (set in tests)
export const GUEST = 'gus.guest@example.com';        // the external designer (no Yondr account)
export const NOBODY = 'nob.ody@overyondr.com';       // Yondr staff, not on the schedule

const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
export const PUBLIC_JWK = JSON.stringify({ ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'test-key' });
const b64u = (b) => Buffer.from(b).toString('base64url');
export async function session(email, { exp = Date.now() / 1000 + 3600, name = 'Test Person' } = {}) {
  const h = b64u(JSON.stringify({ alg: 'ES256', kid: 'test-key', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ typ: 'session', iss: 'https://auth.overyondrdev.com', aud: 'overyondrdev.com', exp, email, name }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}

export async function makeEnv(extra = {}) {
  resetSchemaCache(); resetStagingCache(); resetPlanCache(); resetAccessCache();
  return {
    DB: fakeD1(), FILES: fakeR2(), EMAIL: fakeMail(), YONDR_AUTH_PUBLIC_JWK: PUBLIC_JWK, ALLOWED_EMAIL_DOMAINS: 'overyondr.com',
    OWNER_EMAILS: OWNER, ACCESS_EMAILS: `${VIEWER}, ${DESIGNER}, ${GUEST.toUpperCase()}`, OPS_HEALTH_TOKEN: 'ops-token-for-tests-0123456789', ...extra,
  };
}

export const BASE = 'https://schedule.overyondrdev.com';
/** One request through the Worker. `as`: a Yondr session; `cookie`: raw cookies (guests). CSRF header and Origin on changes. */
export async function call(env, path, { method = 'GET', as = VIEWER, body, raw, csrf = true, headers = {}, cookie = null, form = null, origin = BASE } = {}) {
  const h = { ...headers };
  const cookies = [];
  if (as) cookies.push(`yondr_session=${await session(as)}`);
  if (cookie) cookies.push(cookie);
  if (cookies.length) h.cookie = cookies.join('; ');
  if (method !== 'GET' && method !== 'HEAD') { if (origin) h.origin = origin; if (csrf) h['x-yondr-schedule'] = '1'; }
  let payload;
  if (form) { payload = new URLSearchParams(form).toString(); h['content-type'] = 'application/x-www-form-urlencoded'; }
  else if (body !== undefined) { payload = JSON.stringify(body); h['content-type'] = 'application/json'; }
  else if (raw !== undefined) payload = raw;
  const pending = [];
  const res = await worker.fetch(new Request(BASE + path, { method, headers: h, body: payload, redirect: 'manual' }), env, { waitUntil: (p) => pending.push(p) });
  while (pending.length) await Promise.all(pending.splice(0));
  const type = res.headers.get('content-type') || '';
  const isJson = type.includes('json');
  return { res, status: res.status, data: isJson ? await res.json() : null, text: isJson ? null : await res.text() };
}

/** A database with the fictional seed imported by the Editor. */
export async function seeded(extra = {}) {
  const env = await makeEnv(extra);
  const r = await call(env, '/api/import', { method: 'POST', as: OWNER, body: { seed: SEED } });
  if (r.status !== 201) throw new Error(JSON.stringify(r.data));
  return env;
}
export const cookieFrom = (res) => (res.headers.get('set-cookie') || '').split(';')[0];
