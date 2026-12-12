// The Yondr Brand Schedule app: one page, plain ES modules. Routes:
//   /           Timeline (the Gantt chart, warnings, what-if)      /today      Today, per person
//   /table      Requested vs planned                               /v2         Website V2 plan
//   /questions  Open questions and the inbox                       /history    Every change
//   /members    Who has access (Editor)                            /settings   Calendar, people, key dates (Editor)
import { computePlan } from './js/engine.js';
import { $, $$, api, changed, confirmDialog, dialog, fail, fmt, fmtDay, html, icon, isEditor, loadSchedule, nameOf, onChange, personName, raw, render, scenarioModel, showRequested, shownPlan, state, taskById, todayIso, toast, wd } from './js/core.js';
import { openMilestone, openTask, openV2 } from './js/detail.js';
import { ganttMarkup, legend, linkFrames, ZOOM } from './js/timeline.js';
import { installMoves, reviewRequest } from './js/drag.js';
import { historyView, membersView, questionsView, reorderDialog, settingsView, tableView, todayView, v2View } from './js/views.js';

const main = $('#main');
const pref = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };
let zoom = pref('zoom', window.matchMedia('(max-width: 640px)').matches ? 'compact' : 'standard');

// ---------------------------------------------------------------- theme (system / light / dark)
function applyTheme(t) {
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  const b = $('#theme-btn');
  if (b) { b.setAttribute('aria-label', `Theme: ${t === 'light' ? 'light' : t === 'dark' ? 'dark' : 'same as your device'}`); render(b, icon(t === 'dark' ? 'moon' : t === 'light' ? 'sun' : 'contrast')); }
}
applyTheme(pref('theme', 'system'));
$('#theme-btn').addEventListener('click', () => {
  const next = { system: 'light', light: 'dark', dark: 'system' }[pref('theme', 'system')];
  setPref('theme', next); applyTheme(next);
  toast(`Theme: ${next === 'system' ? 'same as your device' : next}.`);
});

// ---------------------------------------------------------------- routing
const ROUTES = {
  '/': ['Timeline', timelineView], '/today': ['Today', (m) => { const d = new URLSearchParams(location.search).get('date'); todayView(m, /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : state.today); }], '/table': ['Requested vs planned', (m) => tableView(m)],
  '/v2': ['Website V2', v2View], '/questions': ['Questions', questionsView], '/history': ['History', historyView],
  '/members': ['Members', membersView], '/settings': ['Settings', settingsView],
};
function route() {
  let path = location.pathname.replace(/\/+$/, '') || '/';
  if ((path === '/members' || path === '/settings') && !isEditor()) path = '/';
  if (path === '/table' && !showRequested()) path = '/';
  const [title, view] = ROUTES[path] || ROUTES['/'];
  document.title = `${title} · Brand Schedule`;
  $$('.nav a').forEach((a) => { if (a.getAttribute('href') === path) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  main.onclick = null;
  view(main);
  const t = $('#page-title', main);
  if (t && route.moved) t.focus({ preventScroll: true });
  route.moved = true;
  const item = location.hash.match(/^#item=(.+)$/);
  if (item && taskById(decodeURIComponent(item[1]))) openTask(decodeURIComponent(item[1]));
}
export function go(path) { history.pushState(null, '', path); window.scrollTo(0, 0); route(); }
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-nav], .nav a');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || a.target === '_blank') return;
  const url = new URL(a.href);
  if (url.origin !== location.origin) return;
  e.preventDefault();
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  history.pushState(null, '', url.pathname + url.hash);
  window.scrollTo(0, 0);
  route();
});
window.addEventListener('popstate', route);

// ---------------------------------------------------------------- timeline page
// Quiet notes only (owner, 11 Dec 2026): no banners about capacity or lateness. Capacity is a small chip on the lane
// (Editors only); "behind" is only ever measured against the baseline the owner saved.
function notes(plan) {
  const data = state.data;
  const unsched = plan.warnings.filter((w) => w.type === 'unscheduled');
  const proposals = data.actuals.filter((a) => a.status === 'proposed');
  return html`
${proposals.length && isEditor() ? html`<p class="note-line">${icon('check', 16)}<span><b>${proposals.length} ${proposals.length === 1 ? 'delivery' : 'deliveries'} to confirm:</b> ${proposals.map((p, i) => html`${i ? ', ' : ''}<button type="button" class="link" data-open="${p.task_id}">${(taskById(p.task_id) || {}).name}</button>`)}</span></p>` : ''}
${unsched.length ? html`<p class="note-line">${icon('alert', 16)}<span>${unsched.length} ${unsched.length === 1 ? 'asset isn’t' : 'assets aren’t'} scheduled yet (a dependency is never met): ${unsched.map((u) => (taskById(u.task) || {}).name).join(', ')}.</span></p>` : ''}`;
}

/** Move requests waiting for the owner (owner: review; others: a quiet line). Also shown as ghost bars. */
function moveRequestsNote() {
  const reqs = state.data.move_requests || [];
  if (!reqs.length) return '';
  return html`<p class="note-line">${icon('sliders', 16)}<span><b>${reqs.length} ${reqs.length === 1 ? 'move request' : 'move requests'} ${isEditor() ? 'to decide' : 'waiting for the owner'}:</b> ${reqs.map((r, i) => html`${i ? ', ' : ''}${isEditor() ? html`<button type="button" class="link" data-review="${r.id}">${(taskById(r.task_id) || {}).name}</button>` : html`<button type="button" class="link" data-open="${r.task_id}">${(taskById(r.task_id) || {}).name}</button>`}`)}. The dashed outline shows where ${reqs.length === 1 ? 'it' : 'each'} would go.</span></p>`;
}

function capacityDialog(person) {
  const o = state.plan.warnings.filter((w) => w.type === 'overbooked' && w.person === person);
  dialog({ title: `${personName(person)}: capacity`, body: html`${o.map((w) => html`<p><b>${fmt(w.from)} – ${fmt(w.to)}:</b> ${w.demand} days of work planned for ${w.available} working days.</p>
<table class="tbl"><thead><tr><th scope="col">Week of</th><th scope="col" class="num">Planned</th><th scope="col" class="num">Available</th></tr></thead>
<tbody>${w.weeks.map((x) => html`<tr><th scope="row">${fmt(x.week)}</th><td class="num">${x.demand}</td><td class="num">${x.available}</td></tr>`)}</tbody></table>`)}
<p class="muted small">Only you see this. It counts the days of work on ${personName(person)}’s rows against their working days.</p>` });
}

function scenarioBar() {
  const s = state.scenario;
  if (!s) return '';
  const base = state.plan;
  const moved = Object.keys(s.plan.tasks).filter((id) => base.tasks[id] && base.tasks[id].final !== s.plan.tasks[id].final);
  return html`<div class="scenario" role="region" aria-label="What-if">
<div><b>What-if.</b> Nothing here is saved. ${s.ops.length ? html`${s.ops.length} ${s.ops.length === 1 ? 'change' : 'changes'} · ${moved.length} final ${moved.length === 1 ? 'date moves' : 'dates move'} (marked on the timeline).` : 'Open any item and edit it, or reorder a queue, to see what would move.'}</div>
<ul class="plain small">${s.ops.map((o, i) => html`<li>${o.label || o.type} <button type="button" class="link sm" data-undo-op="${i}">Remove</button></li>`)}</ul>
<div class="row"><button type="button" class="btn sm" data-end-scenario>End what-if</button></div></div>`;
}

function head() {
  const s = state.data.settings;
  const base = s.baseline;
  const hol = (s.holidays || []).slice().sort();
  return html`<header class="page-head"><p class="eb">${s.title}</p>
<h1 id="page-title" tabindex="-1">Timeline</h1>
<p class="lede">Every asset gets two rounds of feedback, one day each, then a final file.${hol.length ? ` Office closed ${fmt(hol[0])} – ${fmt(hol[hol.length - 1])}.` : ''}</p>
${base ? html`<p class="muted small">Baseline: the plan agreed on ${fmtDay(base.at.slice(0, 10))}${base.by && base.by.includes('@') ? ` (${nameOf(base.by)})` : ''}.</p>` : ''}</header>`;
}

function timelineView(m) {
  const plan = shownPlan();
  const before = state.scenario ? state.plan : null;
  render(m, html`<div class="band"><div class="wrap">${head()}
<div class="notes">${notes(plan)}</div>${scenarioBar()}
<div class="toolbar tl-tools" role="toolbar" aria-label="Timeline">
<div class="seg" role="group" aria-label="Zoom">${Object.keys(ZOOM).map((z) => html`<button type="button" class="seg-btn" aria-pressed="${z === zoom}" data-zoom="${z}">${z[0].toUpperCase() + z.slice(1)}</button>`)}</div>
<button type="button" class="btn sm" data-jump>${icon('today')} Today</button>
<button type="button" class="btn sm" data-scenario aria-pressed="${!!state.scenario}">${icon('sliders')} What-if</button>
<span class="spacer"></span>
${isEditor() && !state.scenario ? html`<button type="button" class="btn sm" data-baseline>${icon('flag')} Set as baseline</button>` : ''}
<button type="button" class="btn sm" data-print>${icon('print')} Print</button><a class="btn sm" href="/api/export.csv" download>${icon('download')} CSV</a></div>
${legend()}
${moveRequestsNote()}
<p class="move-help muted small" id="move-hint">${state.scenario ? 'Drag a bar to try a move in the what-if.' : 'Grab an item by its bar or its name and drag it: sideways to move it in half-days, up or down to change its place in the queue (on a phone: press and hold). A click still opens it. With the keyboard: focus a bar or a name, press M, then the arrow keys and Enter. You see what moves before anything is saved.'} ${isEditor() ? 'Items in progress ask you to confirm twice.' : 'Items in progress go to the owner for approval.'} Delivered items stay put.</p>
<p class="sr-only" id="move-live" aria-live="polite"></p>
${ganttMarkup({ zoom, before })}
<p class="note">Designers work on other assets during each feedback day, so feedback costs calendar time but not design time. Feedback that comes back after its day moves that asset’s dates by the same amount. After round 2, only fixes go into the final file, no new direction.${(state.data.settings.flagged || []).length ? ` ${state.data.settings.flagged.map((f) => `${f.name} (${fmt(f.date)})`).join(' and ')} ${state.data.settings.flagged.length === 1 ? 'counts' : 'count'} as working days.` : ''}</p>
</div></div>`);
  const sc = $('.gscroll', m);
  linkFrames(m);
  installMoves(m);
  const todayX = () => { const l = $('.vl.today', m); return l ? (parseFloat(l.style.left) / 100) * ($('.gantt .gt', m).offsetWidth) : 0; };
  requestAnimationFrame(() => { sc.scrollLeft = Math.max(0, todayX() - 3 * 5 * (ZOOM[zoom] || 24)); });
  m.onclick = async (e) => {
    const b = e.target.closest('[data-review],[data-open],[data-reorder],[data-milestone],[data-zoom],[data-jump],[data-scenario],[data-print],[data-end-scenario],[data-undo-op],[data-capacity],[data-baseline]');
    if (!b) return;
    if (b.dataset.review) { const req = (state.data.move_requests || []).find((x) => x.id === b.dataset.review); if (req) reviewRequest(req); }
    else if (b.dataset.open) openTask(b.dataset.open);
    else if (b.dataset.capacity) capacityDialog(b.dataset.capacity);
    else if (b.hasAttribute('data-baseline')) {
      if (!(await confirmDialog({ title: 'Set as baseline?', text: 'Today’s plan becomes the agreed plan. From now on, a final date that moves later shows as “behind baseline”.', ok: 'Set as baseline' }))) return;
      try { await api('baseline', { method: 'POST', body: {} }); toast('Baseline set. Nothing is behind it.'); await loadSchedule(); } catch (err) { fail(err); }
    }
    else if (b.dataset.reorder) reorderDialog(b.dataset.reorder);
    else if (b.dataset.milestone) openMilestone(b.dataset.milestone);
    else if (b.dataset.zoom) { zoom = b.dataset.zoom; setPref('zoom', zoom); timelineView(m); }
    else if (b.hasAttribute('data-jump')) sc.scrollTo({ left: Math.max(0, todayX() - 3 * 5 * (ZOOM[zoom] || 24)), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    else if (b.hasAttribute('data-scenario') || b.hasAttribute('data-end-scenario')) {
      if (state.scenario) { state.scenario = null; toast('What-if ended. Showing the saved plan.'); } else { state.scenario = { ops: [], plan: state.plan }; toast('What-if on: try changes; nothing is saved.'); }
      timelineView(m);
    } else if (b.dataset.undoOp) { state.scenario.ops.splice(Number(b.dataset.undoOp), 1); changed('scenario'); }
    else if (b.hasAttribute('data-print')) window.print();
  };
}

// ---------------------------------------------------------------- header: who, inbox, sign out
function header() {
  const me = state.me;
  $('#who-name').textContent = me.name || me.email;
  $('#who-role').textContent = me.editor ? 'Editor' : me.role === 'contributor' ? `Contributor · ${personName(me.lane)}` : 'Viewer';
  $$('[data-editor-only]').forEach((el) => { el.hidden = !me.editor; });
  $$('[data-requested-only]').forEach((el) => { el.hidden = !showRequested(); });
  const n = me.unread || 0;
  const badge = $('#inbox-count');
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.hidden = !n;
  $('#inbox-link').setAttribute('aria-label', n ? `Questions, ${n} unread` : 'Questions');
  const out = $('#signout');
  if (me.via === 'guest') {
    render(out, html`<form method="post" action="/signout"><button type="submit" class="btn sm">Sign out</button></form>`);
  } else {
    render(out, html`<a class="btn sm" href="https://auth.overyondrdev.com/logout?return=${encodeURIComponent(`${location.origin}/`)}">Sign out</a>`);
  }
}

onChange((what) => {
  if (what === 'inbox' || (what === 'schedule' && state.me)) header();
  if (what === 'scenario' && state.scenario) {
    state.scenario.plan = computePlan(scenarioModel());
    if ((location.pathname.replace(/\/+$/, '') || '/') === '/') timelineView(main);
  }
  if (what === 'schedule' && (location.pathname.replace(/\/+$/, '') || '/') === '/' && !document.querySelector('dialog[open] form')) timelineView(main);
});

// ---------------------------------------------------------------- boot
async function boot() {
  state.today = todayIso();
  try {
    [state.me] = await Promise.all([api('me'), loadSchedule()]);
  } catch (e) {
    render(main, html`<div class="wrap band"><div class="empty"><h1 id="page-title">The schedule didn’t load</h1><p>${e.message}</p><button type="button" class="btn primary" id="retry">Try again</button></div></div>`);
    $('#retry').addEventListener('click', () => location.reload());
    return;
  }
  header();
  document.body.classList.toggle('is-editor', isEditor());
  route();
  // Keep the badge and the data fresh while the page stays open (quietly; every 2 minutes, only when visible).
  setInterval(async () => {
    if (document.hidden || document.querySelector('dialog[open]')) return;
    try {
      const me = await api('me');
      const fresh = await api('schedule');
      if (fresh.settings.revision !== state.data.settings.revision || JSON.stringify(fresh.comment_counts) !== JSON.stringify(state.data.comment_counts)) await loadSchedule();
      if (me.unread !== state.me.unread) { state.me = me; header(); }
    } catch { /* offline for a moment */ }
  }, 120_000);
}
boot();

export { dialog, fail, openV2, raw, wd };
