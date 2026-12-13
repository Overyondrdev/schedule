// The Yondr home's hub (overyondrdev.com, overyondr-website-v1 handbook 02 "Hub API"): what the Brand Schedule tells
// the Dev Portal about one person. Members only: anyone else gets { role: null } and nothing about the schedule.
//
//   GET /api/hub/summary   { portal, role, unread, counts, needs_you: [item] (≤ 10), key_dates: [date] (≤ 6) }
//   GET /api/hub/search?q= { results: [{ type, id, title, subtitle, url }] (≤ 8) }
//   date = { id, title, date, end?, soft, url }   item = { id, kind, title, url, stage, label, at, from?, action? }
//
// key_dates: the schedule's milestones from today on (the next 120 days). needs_you: unread inbox items (questions,
// move requests, mentions) for this member.
//
// Reachable ONLY through the named entrypoint `Hub` (src/index.js exports it): Cloudflare routes the public hostname to
// the default export, so only a Worker with a service binding { entrypoint: "Hub" } can call it; the public /api/hub/*
// answers 404. The Dev Portal forwards the person's own yondr_session and nothing else (never a guest device), so this
// answers as that member with the schedule's own access check (accessFor). Read only: nothing is marked read.
import { accessFor, identify } from './auth.js';
import { ensureSchema } from './schema.js';

export const HUB_PREFIX = '/api/hub/';
/** The URL without trailing slashes (a loop, not a regex: no slow backtracking on odd input). */
const noSlash = (u) => { let s = String(u); while (s.endsWith('/')) s = s.slice(0, -1); return s; };
const MAX = 10;
const base = (env) => noSlash(env.APP_URL || 'https://schedule.overyondrdev.com');
const today = () => new Date().toISOString().slice(0, 10);
const plus = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const NONE = { portal: 'schedule', role: null, unread: 0, counts: {}, needs_you: [], key_dates: [] };
const KIND_WORDS = { question: 'A question for you', move_request: 'A move to decide', mention: 'You were mentioned', comment: 'New comment', device: 'New device' };

export async function hubSummary(env, user) {
  if (!user) return NONE;
  const from = today();
  const [{ results: dates }, { results: inbox }] = await env.DB.batch([
    env.DB.prepare(`SELECT id, name, date, end, soft FROM milestones WHERE archived_at IS NULL AND COALESCE(end, date) >= ? AND date <= ? ORDER BY date, sort LIMIT 6`).bind(from, plus(from, 120)),
    env.DB.prepare('SELECT id, kind, text, target_type, target_id, actor, created_at FROM inbox WHERE email = ? AND read_at IS NULL ORDER BY id DESC LIMIT 20').bind(user.email),
  ]);
  const needs = inbox.filter((n) => n.kind !== 'device').map((n) => ({
    id: `inbox-${n.id}`, kind: n.kind, title: String(n.text || '').slice(0, 120), url: `${base(env)}/inbox`, stage: 'off', label: `Brand Schedule · ${KIND_WORDS[n.kind] || 'Update'}`,
    action: 'Open', at: n.created_at, from: n.actor || null,
  }));
  return {
    portal: 'schedule', role: user.role, unread: inbox.length,
    counts: { needs_you: needs.length, key_dates: dates.length },
    needs_you: needs.slice(0, MAX),
    key_dates: dates.map((d) => ({ id: d.id, title: d.name, date: d.date, end: d.end || null, soft: !!d.soft, url: `${base(env)}/` })),
  };
}

/** Milestones and items of the schedule whose name matches. Members only (others get none). ≤ 8. */
export async function hubSearch(env, user, q) {
  const text = String(q || '').trim().slice(0, 100);
  if (!user || text.length < 2) return { results: [] };
  const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const [{ results: ms }, { results: tasks }] = await env.DB.batch([
    env.DB.prepare(`SELECT id, name, date FROM milestones WHERE archived_at IS NULL AND name LIKE ? ESCAPE '\\' ORDER BY date LIMIT 8`).bind(like),
    env.DB.prepare(`SELECT id, name FROM tasks WHERE archived_at IS NULL AND name LIKE ? ESCAPE '\\' ORDER BY id LIMIT 8`).bind(like),
  ]);
  const out = [
    ...ms.map((m) => ({ type: 'key_date', id: m.id, title: m.name, url: `${base(env)}/`, subtitle: `Brand Schedule · key date ${m.date}` })),
    ...tasks.map((t) => ({ type: 'schedule_item', id: t.id, title: t.name, url: `${base(env)}/`, subtitle: 'Brand Schedule · item' })),
  ];
  return { results: out.slice(0, 8) };
}

const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'x-content-type-options': 'nosniff', 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' } });

/** The `Hub` entrypoint: Yondr sign-in from the forwarded cookie (staff only, never a guest), GET on two paths, else 404. */
export async function hubFetch(request, env) {
  const url = new URL(request.url);
  if (request.method !== 'GET' || !['/api/hub/summary', '/api/hub/search'].includes(url.pathname)) return answer({ error: 'Not found.' }, 404);
  try {
    const who = await identify(request, env).catch(() => null);
    if (!who || who.via === 'guest') return answer({ error: 'Please sign in with your Yondr Google account.' }, 401);
    await ensureSchema(env.DB);
    const user = await accessFor(env, who);
    if (url.pathname === '/api/hub/summary') return answer(await hubSummary(env, user));
    return answer(await hubSearch(env, user, url.searchParams.get('q') || ''));
  } catch (e) {
    console.error('hub failed', url.pathname, e && e.stack);
    return answer({ error: 'Something went wrong.' }, 500);
  }
}

export const Hub = { fetch: (request, env) => hubFetch(request, env) };
