// Small shared helpers.
export const nowIso = () => new Date().toISOString();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
/** Short random id (no ambiguous characters). */
export function newId(len = 12) {
  const b = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(b, (x) => ALPHABET[x % ALPHABET.length]).join('');
}
/** A long random token (URL-safe base64, 32 bytes) for invite links and guest devices. */
export function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export async function sha256Hex(data) {
  const buf = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), (b) => b.toString(16).padStart(2, '0')).join('');
}
export function parseJson(s, fallback) {
  try { const v = JSON.parse(s); return v == null ? fallback : v; } catch { return fallback; }
}
export const str = (v, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
export const emailList = (v) => String(v || '').split(',').map((e) => e.trim().toLowerCase()).filter((e) => EMAIL_RE.test(e));
export const domains = (env) => String((env && env.ALLOWED_EMAIL_DOMAINS) || 'overyondr.com').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
/** Is this address on Yondr's own Google Workspace (signs in with Google), or a guest (signs in with an invite link)? */
export const isStaffEmail = (email, env) => domains(env).includes(String(email).split('@')[1] || '');

/** Essential reads are tried again briefly (passing D1 hiccups); HttpErrors are answers and pass through at once. */
export async function retry(fn, { tries = 3, base = 100, wait = sleep, label = 'read' } = {}) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      if ((e && e.name === 'HttpError') || i >= tries) throw e;
      console.warn(`${label} failed (try ${i} of ${tries}); retrying`, String((e && e.message) || e));
      await wait(base * i * i);
    }
  }
}
/** What follows a saved change (inbox, last-seen) never fails the request. */
export async function quietly(label, fn, fallback = undefined) {
  try { return await fn(); } catch (e) { console.error(`${label} failed; carrying on`, String((e && e.message) || e)); return fallback; }
}
