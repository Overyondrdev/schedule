// Shared browser helpers: the escaping html`` template, render(), the API client, app state, dates, toasts, dialogs
// and people's names. Plain ES modules, no framework.
import { buildCalendar, computePlan, gridIndex, parseIso } from './engine.js';
import { applyPatches, moveStates } from './moves.js';

// ---------- escaping templates (the only way markup is made) ----------
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(String(s));
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
function val(v) {
  if (v == null || v === false) return '';
  if (Array.isArray(v)) return v.map(val).join('');
  if (v instanceof Raw) return v.s;
  return esc(v);
}
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => { out += s + (i < vals.length ? val(vals[i]) : ''); });
  return new Raw(out);
}
/** The one place markup is set (scripts/check.mjs refuses innerHTML elsewhere). Positions come from data-* (CSP). */
export function render(el, content) {
  el.innerHTML = String(content);
  applyStyles(el);
  return el;
}
export function applyStyles(root) {
  root.querySelectorAll('[data-l],[data-w],[data-r],[data-minw]').forEach((el) => {
    const d = el.dataset;
    if (d.l) el.style.left = d.l;
    if (d.w) el.style.width = d.w;
    if (d.r) el.style.right = d.r;
    if (d.minw) el.style.minWidth = d.minw;
  });
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const icon = (name, size = 18) => raw(`<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${name}"/></svg>`);

// ---------- state ----------
export const state = {
  me: null, data: null, plan: null, cal: null,
  scenario: null, // what-if: { ops: [...], plan } while exploring (nothing is saved)
};
const listeners = new Set();
export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const changed = (what) => listeners.forEach((fn) => { try { fn(what); } catch (e) { console.error(e); } });
export const isEditor = () => !!(state.me && state.me.editor);

// Which page is on screen. route() starts a new one; a view or handler that awaited something checks it is still on
// its page before it draws, so a slow load never paints over the page the person has gone to since (e.g. History
// finishing its load after "?" opened the Timeline).
let pageNo = 0;
export const newPage = () => { pageNo += 1; };
/** A check, taken when a view starts drawing: true while that page is still the one on screen. */
export const onPage = () => { const n = pageNo; return () => n === pageNo; };

// ---------- API ----------
export class ApiError extends Error { constructor(status, message, data) { super(message); this.status = status; this.data = data; } }
export async function api(path, { method = 'GET', body, raw: rawBody, headers = {} } = {}) {
  const h = { ...headers };
  if (method !== 'GET' && method !== 'HEAD') h['x-yondr-schedule'] = '1';
  if (body !== undefined) h['content-type'] = 'application/json';
  let res;
  try {
    res = await fetch(`/api/${path}`, { method, headers: h, body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'You seem to be offline. Check your connection and try again.');
  }
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json().catch(() => null) : null;
  if (res.status === 401) { location.reload(); throw new ApiError(401, 'Please sign in again.'); }
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || 'That didn’t work. Please try again.', data);
  return data;
}

/** Load (or reload) the schedule and its plan. */
export async function loadSchedule() {
  const d = await api('schedule');
  state.data = d;
  state.plan = d.plan;
  state.cal = buildCalendar(d.settings.holidays || [], '2026-11-30', '2029-01-31');
  if (state.scenario) state.scenario.plan = computePlan(scenarioModel());
  changed('schedule');
  return d;
}

// ---------- what-if (client-side only) ----------
export function baseModel(data = state.data) {
  return { calendar: { holidays: data.settings.holidays, flagged: data.settings.flagged }, people: data.people, tasks: data.tasks, actuals: data.actuals.filter((a) => a.status === 'confirmed') };
}
/** Apply what-if ops to a copy of the model: { type: 'task', id, patch } | { type: 'order', owner, order } | { type: 'person', id, patch } | { type: 'patches', patches }. */
export function applyOps(model, ops) {
  const m = { ...model, people: model.people.map((p) => ({ ...p })), tasks: model.tasks.map((t) => ({ ...t })) };
  for (const op of ops) {
    if (op.type === 'task') {
      const t = m.tasks.find((x) => x.id === op.id);
      if (t) Object.assign(t, op.patch);
    } else if (op.type === 'order') {
      op.order.forEach((id, i) => { const t = m.tasks.find((x) => x.id === id); if (t) t.priority = i + 1; });
    } else if (op.type === 'person') {
      const p = m.people.find((x) => x.id === op.id);
      if (p) Object.assign(p, op.patch);
    } else if (op.type === 'holidays') {
      m.calendar = { ...m.calendar, holidays: op.holidays };
    } else if (op.type === 'patches') { // a move (public/js/moves.js)
      const next = applyPatches(m, op.patches);
      m.tasks = next.tasks;
    }
  }
  return m;
}
export const scenarioModel = () => applyOps(baseModel(), state.scenario ? state.scenario.ops : []);
/** The plan on screen: the what-if plan while exploring, otherwise the saved one. */
export const shownPlan = () => (state.scenario ? state.scenario.plan : state.plan);

// ---------- dates ----------
const TZ = 'America/Los_Angeles';
export function todayIso() {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return p;
}
const d12 = (iso) => new Date(`${iso}T12:00:00Z`);
export const fmt = (iso, opts = { month: 'short', day: 'numeric' }) => (iso ? d12(iso).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' }) : '—');
export const fmtDay = (iso) => fmt(iso, { weekday: 'short', month: 'short', day: 'numeric' });
/** A person's time off as runs of back-to-back working days: [{ from, to }] (a weekend or office closure doesn't break a run). */
export function offRuns(dates, cal) {
  const runs = [];
  for (const d of [...(dates || [])].sort()) {
    const last = runs[runs.length - 1];
    if (last && cal.isWorking(d) && cal.at(d) - cal.at(last.to) === 1) last.to = d; else runs.push({ from: d, to: d });
  }
  return runs;
}
/** "12-21, 2026-12-22" or ranges "2026-12-21 to 2026-12-23" / "2026-12-21..2026-12-23" → working days (sorted, unique). */
export function parseDateList(text, cal) {
  const out = new Set();
  const parts = String(text || '').split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);
  for (const part of parts) {
    const m = part.match(/^(\d{4}-\d{2}-\d{2})\s*(?:to|\.\.|–|—)\s*(\d{4}-\d{2}-\d{2})$/);
    if (m) { for (let i = cal.at(m[1]); i >= 0 && i < cal.days.length && cal.days[i] <= m[2]; i++) out.add(cal.days[i]); continue; }
    for (const d of part.split(/\s+/)) out.add(d);
  }
  return [...out].sort();
}
export const fmtLong = (iso) => fmt(iso, { weekday: 'long', month: 'long', day: 'numeric' });
export function ago(ts) {
  const s = (Date.now() - Date.parse(ts)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
export const days = (n) => `${n} ${Math.abs(n) === 1 ? 'day' : 'days'}`;
export const wd = (n) => `${Math.abs(n)} working ${Math.abs(n) === 1 ? 'day' : 'days'}`;
export { gridIndex, parseIso };

// ---------- people ----------
export function nameFromEmail(email) {
  return String(email || '').split('@')[0].split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') || 'Someone';
}
export function nameOf(email) {
  if (!email) return '';
  const m = state.me && state.me.members.find((x) => x.email === email);
  if (m && m.name) return m.name;
  if (state.me && state.me.email === email && state.me.name) return state.me.name;
  return nameFromEmail(email);
}
export const personName = (id) => (id === 'external' ? 'Waiting on others' : (state.data && state.data.people.find((p) => p.id === id)) ? state.data.people.find((p) => p.id === id).name : id);
export const initials = (email) => nameOf(email).split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase() || '?';
export function avatar(email, size = 'md') {
  let h = 0;
  for (const c of String(email)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return html`<span class="avatar ${size} t${h % 4}" aria-hidden="true">${initials(email)}</span>`;
}

// ---------- toasts ----------
export function toast(message, { error = false, action = null } = {}) {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast${error ? ' err' : ''}`;
  el.setAttribute('role', error ? 'alert' : 'status');
  render(el, html`<span>${message}</span>${action ? html`<button type="button" class="toast-act">${action.label}</button>` : ''}`);
  if (action) el.querySelector('button').addEventListener('click', () => { el.remove(); action.run(); });
  box.append(el);
  setTimeout(() => el.remove(), error ? 9000 : 5000);
}
export const fail = (e) => toast(e && e.message ? e.message : 'That didn’t work. Please try again.', { error: true });

// ---------- dialogs ----------
/** A modal <dialog> with a title, body markup and a close button. Returns the element; `onClose` runs once. */
export function dialog({ title, body, wide = false, onClose, labelId = 'dlg-title' }) {
  const d = document.createElement('dialog');
  d.className = `dlg${wide ? ' wide' : ''}`;
  d.setAttribute('aria-labelledby', labelId);
  render(d, html`<div class="dlg-head"><h2 id="${labelId}" tabindex="-1">${title}</h2>
<button type="button" class="btn icon" data-close aria-label="Close">${icon('x')}</button></div><div class="dlg-body">${body}</div>`);
  document.body.append(d);
  d.addEventListener('close', () => { d.remove(); if (onClose) onClose(); });
  d.querySelector('[data-close]').addEventListener('click', () => d.close());
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  d.showModal();
  const first = d.querySelector('[autofocus]') || d.querySelector(`#${labelId}`);
  if (first) first.focus();
  return d;
}
export function confirmDialog({ title, text, ok = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let answer = false;
    const d = dialog({ title, body: html`<p>${text}</p><div class="dlg-foot"><button type="button" class="btn" data-no>Cancel</button><button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-yes>${ok}</button></div>`, onClose: () => resolve(answer) });
    d.querySelector('[data-no]').addEventListener('click', () => d.close());
    d.querySelector('[data-yes]').addEventListener('click', () => { answer = true; d.close(); });
  });
}

// ---------- labels shared by every view ----------
export const ROUND = { round1: 'Round 1', round2: 'Round 2', final: 'Final' };
export const STATUS = { done: 'Delivered', in_progress: 'In progress', planned: 'Planned', unscheduled: 'Can’t be scheduled', manual: 'Scheduled by hand', window: 'Target window', waiting: 'Waiting on others' };
export const KIND = { asset: 'Auto-scheduled asset', manual: 'Scheduled by hand', window: 'Target window', external: 'Waiting on others', onboarding: 'Onboarding' };
export const taskById = (id) => state.data && state.data.tasks.find((t) => t.id === id);
export const canContribute = (task) => !!(state.me && state.me.role === 'contributor' && state.me.lane && task && task.owner === state.me.lane);
export const commentCount = (type, id) => {
  const c = state.data && state.data.comment_counts.find((x) => x.target_type === type && x.target_id === id);
  return c ? { total: c.n, open: c.open } : { total: 0, open: 0 };
};

// ---------- the baseline (the agreed plan) and what is hidden ----------
/** Working days a task's planned final is behind the baseline the owner saved (0 when on or ahead, or no baseline). */
export function behind(id, plan = shownPlan()) {
  const base = state.data && state.data.settings && state.data.settings.baseline;
  const p = plan && plan.tasks[id];
  if (!base || !base.finals || !base.finals[id] || !p || !p.final || p.status === 'done' && p.final <= base.finals[id]) return 0;
  return Math.max(0, state.cal.at(p.final) - state.cal.at(base.finals[id]));
}
/** "Requested vs planned" is hidden: the owner only, with the owner setting on (off by default). */
export const showRequested = () => isEditor() && !!(state.data && state.data.settings && state.data.settings.show_requested === true);

// ---------- moving items (public/js/moves.js; the Worker enforces the same rules) ----------
/** Today as the Worker sees it (US Pacific), for the in-progress rule. */
export const moveToday = () => (state.data && state.data.today) || state.today;
/** Everything a move is resolved against: the saved schedule (a what-if move is resolved against the what-if). */
export const moveCtx = () => (state.scenario
  ? { tasks: scenarioModel().tasks, plan: state.scenario.plan, cal: state.cal, actuals: state.data.actuals, today: moveToday() }
  : { tasks: state.data.tasks, plan: state.plan, cal: state.cal, actuals: state.data.actuals, today: moveToday() });
export const itemStates = () => moveStates(state.data.tasks, state.plan, state.data.actuals, moveToday());
