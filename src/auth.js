// Who is signing in, and may they open the schedule?
//
// Identity (one of):
//   - the Yondr Google sign-in: the shared yondr_session cookie, checked by the UNCHANGED ./yondr-session.js
//     (verified @overyondr.com Workspace accounts only);
//   - a guest device (./guest.js): the external designer's invite-link sign-in, this host only;
//   - staging only: a fictional test person (./staging.js);
//   - local development only: DEV_EMAIL in .dev.vars, on localhost (an X-Dev-Email header or dev_as cookie acts as
//     someone else, to try roles). Never set on a deployed Worker (scripts/check.mjs).
//
// Access (this Worker's own allowlist; a valid sign-in is not enough):
//   - Editor: OWNER_EMAILS (secret). Only Editors change the schedule. On staging, a fictional member with role
//     "editor" too (production refuses that role: it can only come from the secret).
//   - Contributor (on their own lane) or Viewer: an active row in `members`. The ACCESS_EMAILS secret adds its people
//     once (as Viewers; the Editor then sets roles and lanes in-app). Removing someone in-app sticks.
//   - Anyone else signed in gets the polite "You don't have access" page (403).
import { guestUser } from './guest.js';
import { isStaging, stagingTestUser } from './staging.js';
import { emailList, isStaffEmail, nowIso, quietly } from './util.js';
import { yondrUser } from './yondr-session.js';

const LOCAL_HOST = /^(localhost|127\.0\.0\.1)$/;
export const isDevLocal = (request, env) => !!(env && env.DEV_EMAIL) && LOCAL_HOST.test(new URL(request.url).hostname);
export const owners = (env) => emailList(env.OWNER_EMAILS);

function devCookie(request) {
  const m = (request.headers.get('cookie') || '').match(/(?:^|;\s*)dev_as=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

/** The person signed in (any of the ways above), or null. */
export async function identify(request, env) {
  if (isDevLocal(request, env)) {
    const as = String(request.headers.get('x-dev-email') || devCookie(request) || env.DEV_EMAIL).trim().toLowerCase();
    return { email: as, name: null, via: 'dev' };
  }
  const test = await stagingTestUser(request, env);
  if (test) return { ...test, via: 'test' };
  const staff = await yondrUser(request, env);
  if (staff) return { ...staff, via: 'google' };
  return guestUser(request, env);
}

let synced = '';
/** Add ACCESS_EMAILS and OWNER_EMAILS people to members once (never re-adds someone the Editor removed). */
export async function syncAccessList(env) {
  const list = [...new Set([...owners(env), ...emailList(env.ACCESS_EMAILS)])];
  const key = list.join(',');
  if (!list.length || synced === key) return;
  const now = nowIso();
  const own = new Set(owners(env));
  await env.DB.batch(list.map((email) => env.DB.prepare(
    'INSERT OR IGNORE INTO members (email, role, kind, added_by, added_at) VALUES (?, ?, ?, ?, ?)',
  ).bind(email, own.has(email) ? 'editor' : 'viewer', isStaffEmail(email, env) ? 'staff' : 'guest', own.has(email) ? 'OWNER_EMAILS' : 'ACCESS_EMAILS', now)));
  synced = key;
}
export function resetAccessCache() { synced = ''; }

/**
 * The person's access, or null when they may not open the schedule:
 * { email, name, role: editor|contributor|viewer, lane, kind, editor: bool, via }.
 */
export async function accessFor(env, who) {
  if (!who) return null;
  await syncAccessList(env);
  const email = who.email;
  const row = await env.DB.prepare('SELECT email, name, role, lane, kind, removed_at, last_seen_at FROM members WHERE email = ?').bind(email).first();
  const owner = owners(env).includes(email);
  // A guest device can only ever belong to a guest member; a Google session never to a guest address (session.js).
  if (who.via === 'guest' && (owner || isStaffEmail(email, env))) return null;
  let role = null;
  if (owner) role = 'editor';
  else if (row && !row.removed_at) role = row.role === 'editor' ? (isStaging(env) ? 'editor' : 'viewer') : row.role === 'contributor' ? 'contributor' : 'viewer';
  if (!role) return null;
  if (row && (!row.last_seen_at || Date.now() - Date.parse(row.last_seen_at) > 10 * 60_000 || (!row.name && who.name))) {
    await quietly('member seen', () => env.DB.prepare('UPDATE members SET last_seen_at = ?, name = COALESCE(name, ?) WHERE email = ?').bind(nowIso(), who.name || null, email).run());
  }
  return {
    email, name: (row && row.name) || who.name || null, role, editor: role === 'editor',
    lane: role === 'contributor' ? (row && row.lane) || null : null, kind: isStaffEmail(email, env) ? 'staff' : 'guest', via: who.via,
    device_id: who.device_id || null,
  };
}
