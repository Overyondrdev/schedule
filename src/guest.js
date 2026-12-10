// Guest sign-in: for people on the schedule without a Yondr Google account (the external designer).
//
// Why not Google: the Yondr sign-in's Google client is an Internal app (overyondr-website-v1 docs/PLATFORM.md), so a
// personal Google account can't sign in there at all, and yondr-auth accepts only verified @overyondr.com Workspace
// accounts. Nothing about that changes: this file is the whole guest path, and only this Worker knows it.
//
// The owner's decision (11 Dec 2026, accepting the risk: "this is not that secret of a page"): a guest signs in by
// entering their email address on /signin. No email check. If the address is a guest member (a non-Yondr address on
// the schedule's own member list), this browser is signed in; otherwise a polite "doesn't have access" page. Yondr
// addresses can never use the email box: they always sign in with Google. Attempts are rate-limited per network
// address. TRADE-OFF: anyone who knows a guest's email can view and comment as them (never edit: guests are viewers or
// contributors). Every guest sign-in is in History (access) and noted in the Editor's Inbox; the Editor can sign a
// device out or remove the guest.
//
// Optional (owner setting `guest_email_confirmation`, off by default): instead, email a one-time link (valid
// EMAIL_LINK_MINUTES) and sign in only from it. Needs an email transport (./mail.js); the answer is then the same
// "check your email" whatever was typed.
//
// Device session: the cookie `__Host-yondr_schedule_guest` (HttpOnly, Secure, SameSite=Lax, Path=/, no Domain: this
// host only, so no other overyondrdev.com site ever receives it) holds a 256-bit token; only its hash is stored
// (guest_sessions). It is ROLLING: every visit renews it, and it ends only after IDLE_DAYS without a visit, or when the
// Editor signs the device out in Members (or removes the person). Every request also checks the person is still an
// active guest member. The Yondr session (yondr_session) is never involved.
import { syncAccessList } from './auth.js';
import { isAllowedOrigin } from './http.js';
import { mailTransport, sendMail } from './mail.js';
import { esc, page } from './pages.js';
import { EMAIL_RE, isStaffEmail, newId, newToken, nowIso, quietly, sha256Hex } from './util.js';

export const GUEST_COOKIE = '__Host-yondr_schedule_guest';
export const IDLE_DAYS = 90;
export const EMAIL_LINK_MINUTES = 15;
const RENEW_AFTER_MS = 10 * 60_000;
const LIMITS = { email: [3, 15 * 60_000], ip: [10, 15 * 60_000] }; // [requests, window]
export const NO_ACCESS = 'This email doesn’t have access. Ask Chad’s team to add you.';
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function readCookie(request, name) {
  const m = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${name.replace(/[-]/g, '\\-')}=([^;]+)`));
  return m ? m[1] : null;
}
export const hasGuestCookie = (request) => !!readCookie(request, GUEST_COOKIE);
export const guestCookie = (value, maxAge = IDLE_DAYS * 86400) => `${GUEST_COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
const idleUntil = () => new Date(Date.now() + IDLE_DAYS * 86400_000).toISOString();

/** A short device label from the browser's user agent ("Chrome on Mac"); no fingerprinting. */
export function deviceLabel(ua = '') {
  const b = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'A browser';
  const o = /iPhone|iPad/.test(ua) ? 'iPhone or iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'a device';
  return `${b} on ${o}`;
}

const activeGuest = async (env, email) => {
  if (!email || isStaffEmail(email, env)) return null;
  await syncAccessList(env); // the ACCESS_EMAILS people, even before anyone has signed in
  return env.DB.prepare('SELECT email, name FROM members WHERE email = ? AND removed_at IS NULL').bind(email).first();
};

/**
 * The signed-in guest for this request, or null. Renews the rolling session (at most every 10 minutes): the returned
 * `renew` is a Set-Cookie value the response should carry.
 */
export async function guestUser(request, env) {
  const token = readCookie(request, GUEST_COOKIE);
  if (!token || !TOKEN_RE.test(token)) return null;
  const row = await env.DB.prepare('SELECT id, email, last_seen_at, expires_at FROM guest_sessions WHERE hash = ? AND revoked_at IS NULL')
    .bind(await sha256Hex(token)).first();
  if (!row || row.expires_at <= nowIso()) return null;
  let renew = null;
  if (!row.last_seen_at || Date.now() - Date.parse(row.last_seen_at) > RENEW_AFTER_MS) {
    await quietly('guest renew', () => env.DB.prepare('UPDATE guest_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').bind(nowIso(), idleUntil(), row.id).run());
    renew = guestCookie(token);
  }
  return { email: row.email, name: null, via: 'guest', device_id: row.id, renew };
}

// ---------------------------------------------------------------- emailed one-time links (optional setting)
async function findLink(env, token) {
  if (!TOKEN_RE.test(token)) return null;
  return env.DB.prepare('SELECT * FROM signin_links WHERE hash = ?').bind(await sha256Hex(token)).first();
}
function linkProblem(link) {
  if (!link || link.revoked_at) return 'This link was replaced or switched off.';
  if (link.kind === 'email' && link.used_at) return 'It has already been used.';
  if (link.expires_at && link.expires_at <= nowIso()) return 'It has expired.';
  return null;
}
function deadLink(origin, why) {
  return page({
    title: 'Link not valid', heading: 'This sign-in link doesn’t work', status: 410,
    body: `<p>${esc(why)}</p><p class="pg-muted">You can get a fresh one in a moment:</p>${signInForm(origin, { confirm: true })}`,
  });
}
function mask(email) {
  const [u, d] = String(email).split('@');
  return `${u.slice(0, 2)}${'•'.repeat(Math.max(1, Math.min(6, u.length - 2)))}@${d}`;
}

/** GET /signin/<token> (emailed): a page with a button; opening it uses nothing. */
export async function linkPage(request, env, token) {
  const origin = new URL(request.url).origin;
  const link = await findLink(env, token);
  const problem = linkProblem(link) || (!(await activeGuest(env, link.email)) ? 'Access for this address has ended.' : null);
  if (problem) return deadLink(origin, problem);
  return page({
    title: 'Sign in', heading: 'Open the Brand Schedule',
    body: `<p>Continue as <b>${esc(mask(link.email))}</b>. This browser stays signed in while you use it (it signs out after ${IDLE_DAYS} days without a visit).</p>
<form method="post" action="/signin/${esc(token)}"><button class="pg-btn" type="submit">Continue to the schedule</button></form>`,
  });
}

/** POST /signin/<token>: start a device session, record it. */
export async function useLink(request, env, token, { notify, record } = {}) {
  const origin = new URL(request.url).origin;
  if (!isAllowedOrigin(request.headers.get('origin'), request, env)) {
    return page({ title: 'Blocked', heading: 'Please use the button on the sign-in page', status: 403, body: '<p>That request didn’t come from this site.</p>' });
  }
  const link = await findLink(env, token);
  const problem = linkProblem(link);
  if (problem) return deadLink(origin, problem);
  const member = await activeGuest(env, link.email);
  if (!member) return deadLink(origin, 'Access for this address has ended.');
  const now = nowIso();
  if (link.kind === 'email') {
    // Works once, even if two requests race: only the UPDATE that sets used_at wins.
    const used = await env.DB.prepare('UPDATE signin_links SET used_at = ?, last_used_at = ?, uses = uses + 1 WHERE hash = ? AND used_at IS NULL AND revoked_at IS NULL').bind(now, now, link.hash).run();
    if (!used.meta || !used.meta.changes) return deadLink(origin, 'It has already been used.');
  } else {
    await env.DB.prepare('UPDATE signin_links SET last_used_at = ?, uses = uses + 1 WHERE hash = ?').bind(now, link.hash).run();
  }
  return startSession(request, env, member, { via: 'email-link', ref: link.hash, how: 'an emailed sign-in link', notify, record });
}

/** Sign this browser in as a guest member: a rolling device session, logged in History and noted in the Inbox. */
async function startSession(request, env, member, { via, ref, how, notify, record, next = '/' }) {
  const device = newToken();
  const id = newId();
  const now = nowIso();
  const label = deviceLabel(request.headers.get('user-agent') || '');
  await env.DB.prepare('INSERT INTO guest_sessions (id, hash, email, invite_hash, device, via, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, await sha256Hex(device), member.email, ref, label, via, now, now, idleUntil()).run();
  if (record) await quietly('guest sign-in history', () => record({ email: member.email, summary: `${member.name || member.email} signed in with ${how} on ${label}` }));
  if (notify) await quietly('guest sign-in note', () => notify({ email: member.email, name: member.name, device: label, how, id }));
  return new Response(null, { status: 303, headers: { location: next, 'set-cookie': guestCookie(device), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}

// ---------------------------------------------------------------- the sign-in page
const safeNext = (v) => (typeof v === 'string' && /^\/(?!\/)[\w\-./%#=&?]*$/.test(v) && !v.startsWith('/signin') ? v : '/');
export function signInForm(origin, { value = '', next = '/', confirm = false } = {}) {
  return `<div class="pg-choice"><h2>Yondr staff</h2><a class="pg-btn" href="https://auth.overyondrdev.com/login?return=${encodeURIComponent(origin + safeNext(next))}">Sign in with Google</a></div>
<form method="post" action="/signin" class="pg-form pg-choice"><h2>Guest</h2><label for="em">Your email address</label>
<input id="em" name="email" type="email" autocomplete="email" required value="${esc(value)}"><input type="hidden" name="next" value="${esc(safeNext(next))}">
<button class="pg-btn alt" type="submit">${confirm ? 'Email me a sign-in link' : 'Continue'}</button></form>`;
}
export async function emailConfirmation(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'guest_email_confirmation'").first().catch(() => null);
  return !!row && row.value === 'true';
}
export async function signInPage(request, env) {
  const url = new URL(request.url);
  return page({ title: 'Sign in', heading: 'Sign in to the Brand Schedule', body: signInForm(url.origin, { next: url.searchParams.get('return') || '/', confirm: await emailConfirmation(env) }) });
}
function checkEmailPage() {
  return page({
    title: 'Check your email', heading: 'Check your email',
    body: `<p>If that address can use the Brand Schedule, a sign-in link is on its way. It works once, for ${EMAIL_LINK_MINUTES} minutes.</p>
<p class="pg-muted">Nothing after a few minutes? Check your spam folder, then try again, or ask the VP of Brand.</p><p><a href="/signin">Back</a></p>`,
  });
}

/** True when this key may make another request (and records it). Old rows are cleared as housekeeping. */
async function allowed(env, key, [max, windowMs]) {
  const hash = await sha256Hex(key);
  const since = new Date(Date.now() - windowMs).toISOString();
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM signin_requests WHERE key_hash = ? AND at > ?').bind(hash, since).first();
  if (row && row.n >= max) return false;
  await env.DB.prepare('INSERT INTO signin_requests (key_hash, at) VALUES (?, ?)').bind(hash, nowIso()).run();
  return true;
}

/**
 * POST /signin. Yondr addresses are sent to Google. A guest member is signed in on this browser (or, with the email
 * confirmation setting on, emailed a one-time link). Anyone else: the same polite "doesn't have access" page.
 * Rate-limited per network address (LIMITS.ip), so the list can't be guessed quickly.
 */
export async function requestSignIn(request, env, ctx, { record, notify } = {}) {
  if (!isAllowedOrigin(request.headers.get('origin'), request, env)) return new Response('Blocked', { status: 403 });
  const form = await request.formData().catch(() => null);
  const email = String((form && form.get('email')) || '').trim().toLowerCase().slice(0, 200);
  const next = safeNext(String((form && form.get('next')) || '/'));
  const origin = new URL(request.url).origin;
  const confirm = await emailConfirmation(env);
  const again = (heading, text, status) => page({ title: 'Sign in', heading, status, body: `<p>${text}</p>${signInForm(origin, { value: email, next, confirm })}` });
  if (!EMAIL_RE.test(email)) return again('Sign in to the Brand Schedule', 'Please enter a whole email address.', 400);
  if (isStaffEmail(email, env)) {
    return page({ title: 'Sign in', heading: 'Yondr accounts sign in with Google', body: `<p>Use your Yondr Google account; the email box is for guests.</p><a class="pg-btn" href="https://auth.overyondrdev.com/login?return=${encodeURIComponent(origin + next)}">Sign in with Google</a>` });
  }
  await env.DB.prepare('DELETE FROM signin_requests WHERE at < ?').bind(new Date(Date.now() - 86400_000).toISOString()).run();
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (!(await allowed(env, `ip:${ip}`, LIMITS.ip))) return again('Please wait a few minutes', 'Too many sign-in attempts from this network. Try again in 15 minutes.', 429);
  if (confirm) return emailLink(request, env, ctx, email, { record });
  const member = await activeGuest(env, email);
  if (!member) return again('Sign in to the Brand Schedule', NO_ACCESS, 403);
  return startSession(request, env, member, { via: 'email', ref: 'email', how: 'their email address', notify, record, next });
}

/** The optional email confirmation: always the same "check your email"; the link is sent in the background. */
async function emailLink(request, env, ctx, email, { record }) {
  const origin = new URL(request.url).origin;
  const work = (async () => {
    if (!(await allowed(env, `email:${email}`, LIMITS.email))) return;
    const member = await activeGuest(env, email);
    if (!member) return;
    const token = newToken();
    const now = nowIso();
    await env.DB.prepare("INSERT INTO signin_links (hash, email, kind, created_by, created_at, expires_at, uses) VALUES (?, ?, 'email', ?, ?, ?, 0)")
      .bind(await sha256Hex(token), email, email, now, new Date(Date.now() + EMAIL_LINK_MINUTES * 60_000).toISOString()).run();
    const link = `${origin}/signin/${token}`;
    const sent = await sendMail(env, {
      to: email, subject: 'Your sign-in link for the Yondr Brand Schedule', kind: 'signin',
      text: `Hello${member.name ? ` ${member.name.split(' ')[0]}` : ''},\n\nOpen this link to sign in to the Yondr Brand Schedule:\n\n${link}\n\nIt works once, for ${EMAIL_LINK_MINUTES} minutes. If you didn't ask for it, you can ignore this email.\n\nYondr Brand Schedule`,
      html: `<p>Hello${member.name ? ` ${esc(member.name.split(' ')[0])}` : ''},</p><p><a href="${esc(link)}">Sign in to the Yondr Brand Schedule</a></p><p>It works once, for ${EMAIL_LINK_MINUTES} minutes. If you didn’t ask for it, you can ignore this email.</p>`,
    });
    if (record) await quietly('history', () => record({ email, summary: sent.ok ? `Emailed a sign-in link to ${member.name || email} (${sent.transport})` : `Couldn’t email a sign-in link to ${member.name || email}: ${sent.error}` }));
  })().catch((e) => console.error('sign-in email failed', String((e && e.message) || e)));
  if (ctx && ctx.waitUntil) ctx.waitUntil(work); else await work;
  return checkEmailPage();
}

// ---------------------------------------------------------------- sign out
/** POST /signout: end this guest device's session (staff sign out at auth.overyondrdev.com). */
export async function signOutGuest(request, env) {
  if (!isAllowedOrigin(request.headers.get('origin'), request, env)) return new Response('Blocked', { status: 403 });
  const token = readCookie(request, GUEST_COOKIE);
  if (token && TOKEN_RE.test(token)) {
    await env.DB.prepare('UPDATE guest_sessions SET revoked_at = ?, revoked_by = email WHERE hash = ? AND revoked_at IS NULL').bind(nowIso(), await sha256Hex(token)).run();
  }
  return new Response(null, { status: 303, headers: { location: '/signed-out', 'set-cookie': guestCookie('', 0), 'cache-control': 'no-store' } });
}
export async function signedOutPage(request, env) {
  return page({ title: 'Signed out', heading: 'You’re signed out', body: `<p>You’ve been signed out of the Brand Schedule on this browser.</p>${signInForm(new URL(request.url).origin, { confirm: await emailConfirmation(env) })}` });
}
export async function guestEndedPage(request, env) {
  const url = new URL(request.url);
  return page({
    title: 'Sign in again', heading: 'Please sign in again', status: 401,
    body: `<p>Your sign-in on this browser has ended.</p>${signInForm(url.origin, { next: url.pathname, confirm: await emailConfirmation(env) })}`,
    headers: { 'set-cookie': guestCookie('', 0) },
  });
}
export { mailTransport };
