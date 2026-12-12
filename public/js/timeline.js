// The timeline: a Gantt chart drawn like the reference page (percentage positions on a Mon–Fri grid; weekends take no
// space, office closures are hatched). Every date comes from the data and the engine's plan.
import { addDays, computePlan, gridIndex, mondayOf, v2Reviews } from './engine.js';
import { behind, baseModel, commentCount, fmt, fmtDay, html, isEditor, itemStates, nameOf, offRuns, personName, raw, shownPlan, state, wd } from './core.js';
import { applyPatches, resolveMove } from './moves.js';

const ORIGIN = '2026-11-30';
export const ZOOM = { compact: 16, standard: 24, wide: 36 };

function bounds(plan, data) {
  let last = '2027-04-02';
  for (const p of Object.values(plan.tasks)) {
    for (const k of ['final', 'range_end', 'end']) if (p[k] && p[k] > last) last = p[k];
  }
  for (const m of data.milestones) if ((m.end || m.date) > last) last = m.end || m.date;
  const weeks = Math.max(19, Math.ceil((gridIndex(last, ORIGIN) + 6) / 5));
  return { weeks, slots: weeks * 5 };
}

/** Rows of a section, in the order the lanes are worked: onboarding, then the queue by priority, then the rest. */
export function rowsOf(section, data) {
  const list = data.tasks.filter((t) => t.section === section.key);
  const rank = (t) => (t.kind === 'onboarding' ? 0 : t.kind === 'asset' ? 1 : 2);
  return list.sort((a, b) => rank(a) - rank(b) || (rank(a) === 1 ? (a.priority || 0) - (b.priority || 0) : (a.sort || 0) - (b.sort || 0)));
}

/** The words after a bar: "Final Mon, Jan 4", "Final Mar 4 – Mar 9", or the row's own label. */
export function dueLabel(task, p) {
  if (task.label && task.kind !== 'asset') return task.label;
  if (!p) return '';
  if (p.status === 'unscheduled') return 'Can’t be scheduled yet';
  if (p.status === 'done') return `Delivered ${fmt(p.final)}`;
  if (p.range_end) return `Final ${fmt(p.final)} – ${fmt(p.range_end)}`;
  if (p.final) return `Final ${fmtDay(p.final)}`;
  return '';
}

const SEG_NAME = { r1: 'Round 1', r2: 'Round 2', fin: 'Final', done: 'Already delivered', ext: 'Waiting on someone outside the team', win: 'Target window', buf: 'Buffer', onb: 'Onboarding', rng: 'May run this long', bg: 'Part-time, ongoing', fb: 'Feedback day' };

function bar(cls, start, len, slots, title, extra = '') {
  const pc = (v) => `${((v / slots) * 100).toFixed(3)}%`;
  return html`<span class="bar ${cls}${extra}" data-l="${pc(start)}" data-w="calc(${pc(len)} - 2px)" title="${title}"></span>`;
}

/** Pending move requests as ghost bars: where each item would go if the owner approves (recalculated now). */
function requestGhosts() {
  const out = new Map();
  for (const r of (state.data && state.data.move_requests) || []) {
    try {
      const res = resolveMove(r.move, { tasks: state.data.tasks, plan: state.plan, cal: state.cal, actuals: state.data.actuals });
      const plan = computePlan(applyPatches(baseModel(), res.patches));
      const p = plan.tasks[r.task_id];
      const now = state.plan.tasks[r.task_id] || {};
      const key = (x) => `${x.date}|${x.off}|${x.len}`;
      const had = new Set([...(now.segments || []).map(key), ...(now.feedback || []).map((d) => key({ date: d, off: 0, len: 1 }))]);
      // Only what would change: the bars and feedback days that aren't where they are now.
      if (p) out.set(r.task_id, { req: r, segments: [...(p.segments || []).filter((x) => x.type !== 'rng'), ...(p.feedback || []).map((d) => ({ date: d, off: 0, len: 1 }))].filter((x) => !had.has(key(x))) });
    } catch { /* the queue changed since; the owner sees it in Questions */ }
  }
  return out;
}

const MOVABLE = new Set(['asset', 'manual', 'window', 'external']);

function taskRow(task, plan, before, slots, ghosts, states) {
  const p = plan.tasks[task.id];
  let bars = '';
  let start = 1e9;
  let end = 0;
  const add = (iso, off, len, type) => {
    const x = gridIndex(iso, ORIGIN) + off;
    start = Math.min(start, x); end = Math.max(end, x + len);
    bars += bar(type, x, len, slots, `${SEG_NAME[type] || type} · ${fmtDay(iso)}${len !== 1 ? ` · ${len} ${len === 1 ? 'day' : 'days'}` : ''}`);
  };
  for (const s of task.done_segments || []) add(s.date, s.off, s.len, 'done');
  for (const s of (p && p.segments) || []) add(s.date, s.off, s.len, s.type);
  for (const d of (p && p.feedback) || []) add(d, 0, 1, 'fb');
  const ghost = ghosts && ghosts.get(task.id);
  if (ghost) {
    for (const g of ghost.segments) {
      const x = gridIndex(g.date, ORIGIN) + g.off;
      end = Math.max(end, x + g.len); // the label goes after the ghost
      bars += bar('ghost', x, g.len, slots, `Move requested by ${nameOf(ghost.req.by_email)}: ${ghost.req.summary}. Waits for the owner.`);
    }
  }
  const label = dueLabel(task, p);
  const pc = (v) => `${((v / slots) * 100).toFixed(3)}%`;
  let due = '';
  if (label && end > 0) {
    due = end > slots - 11 ? html`<span class="due" data-r="calc(100% - ${pc(start)})">${label}</span>` : html`<span class="due" data-l="${pc(end)}">${label}</span>`;
  }
  const b = before && before.tasks[task.id];
  const moved = b && p && b.final !== p.final;
  const delta = moved && b.final && p.final ? state.cal.at(p.final) - state.cal.at(b.final) : null;
  const cc = commentCount('task', task.id);
  const proposals = state.data.actuals.filter((a) => a.task_id === task.id && a.status === 'proposed').length;
  const slip = behind(task.id, plan);
  const st = states ? states[task.id] : null;
  const movable = MOVABLE.has(task.kind) && st && st !== 'done' && ((p && (p.segments || []).length) || task.kind === 'asset');
  return html`<div class="gr${moved ? ' moved' : ''}" data-task="${task.id}" data-lane="${task.section}" data-kind="${task.kind}" data-state="${st || ''}">
<div class="gl${movable ? ' gl-move' : ''}">${movable ? raw('<span class="grip-h" aria-hidden="true"><svg class="i" width="18" height="18" viewBox="0 0 24 24"><use href="#i-grip"/></svg></span>') : ''}<button type="button" class="gl-btn" data-open="${task.id}"${movable ? raw(' aria-describedby="move-hint"') : ''}>${task.name}${moved && delta != null ? html` <span class="delta ${delta > 0 ? 'later' : 'earlier'}">${delta > 0 ? '+' : '−'}${wd(delta)}</span>` : ''}</button>
<small>${task.note}${slip ? html` <span class="chip quiet" title="Planned final ${fmt(p.final)}; the baseline said ${fmt(state.data.settings.baseline.finals[task.id])}">${wd(slip)} behind baseline</span>` : ''}${p && p.status === 'unscheduled' ? html` <span class="chip quiet">Not scheduled yet</span>` : ''}${ghost ? html` <span class="chip quiet req" title="${ghost.req.summary}">Move requested</span>` : ''}</small>
${cc.open || proposals ? html`<span class="gl-badges">${cc.open ? html`<span class="badge" title="${cc.open} open ${cc.open === 1 ? 'question' : 'questions'}">${raw('<svg class="i" width="12" height="12" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chat"/></svg>')}${cc.open}</span>` : ''}${proposals && isEditor() ? html`<span class="badge" title="Delivery to confirm">To confirm</span>` : ''}</span>` : ''}</div>
<div class="gt" data-open="${task.id}"${movable ? raw(` data-movable="1" tabindex="0" role="button" aria-roledescription="movable item" aria-describedby="move-hint" aria-label="${html`${task.name}`}${st === 'in_progress' ? ', in progress' : ''}"`) : ''}>${raw(bars)}${due}</div></div>`;
}

/** Key dates row and the overlay (today, milestones, office closed, flagged days). */
function keyDates(data, slots, today, px = 24) {
  const pc = (v) => `${((v / slots) * 100).toFixed(3)}%`;
  const items = [];
  items.push({ date: today, name: 'Today', soft: false, off: 0.5, kind: 'today' });
  for (const m of data.milestones) items.push({ date: m.date, end: m.end, name: m.end ? `${m.name} ${fmt(m.date)}–${fmt(m.end).replace(/^[A-Za-z]+ /, '')}` : m.name, soft: m.soft, off: m.end ? 0 : 0.5, id: m.id });
  // Office closures: runs of holidays shown as one "Office closed" label.
  const hol = [...(data.settings.holidays || [])].sort();
  const runs = [];
  for (const h of hol) {
    const last = runs[runs.length - 1];
    if (last && gridIndex(h, ORIGIN) - gridIndex(last.to, ORIGIN) <= 1) last.to = h; else runs.push({ from: h, to: h });
  }
  for (const r of runs) items.push({ date: r.from, name: 'Office closed', soft: true, off: 0, kind: 'closed' });
  items.sort((a, b) => (a.date < b.date ? -1 : 1));
  let pills = '';
  // Labels go on the first of three lines where they don't touch the one before (widths estimated from the text).
  const ends = [-1e9, -1e9, -1e9];
  let lines = 1;
  items.forEach((it) => {
    const x = gridIndex(it.date, ORIGIN) + (it.off || 0);
    const left = x * px;
    const width = it.name.length * 6.4 + 20;
    let line = ends.findIndex((e) => e + 6 <= left);
    if (line < 0) line = ends.indexOf(Math.min(...ends));
    ends[line] = left + width;
    lines = Math.max(lines, line + 1);
    const tag = it.id ? 'button' : 'span';
    pills += `<${tag} ${tag === 'button' ? `type="button" data-milestone="${it.id}"` : ''} class="evl${it.soft ? ' soft' : ''}${it.kind === 'today' ? ' today' : ''} line${line}" data-l="calc(${pc(x)} - 2px)" title="${fmtDay(it.date)}">${html`${it.name}`}</${tag}>`;
  });
  let over = '';
  for (const r of runs) {
    const a = gridIndex(r.from, ORIGIN); const b = gridIndex(r.to, ORIGIN) + 1;
    over += `<span class="hol" data-l="${pc(a)}" data-w="${pc(b - a)}" title="Office closed ${fmt(r.from)} – ${fmt(r.to)}"></span>`;
  }
  over += `<span class="vl soft today" data-l="${pc(gridIndex(today, ORIGIN) + 0.5)}" title="Today"></span>`;
  for (const m of data.milestones) {
    if (m.end) over += `<span class="bandev" data-l="${pc(gridIndex(m.date, ORIGIN))}" data-w="${pc(gridIndex(m.end, ORIGIN) - gridIndex(m.date, ORIGIN) + 1)}"></span>`;
    else over += `<span class="vl${m.soft ? ' soft' : ''}" data-l="${pc(gridIndex(m.date, ORIGIN) + (m.soft ? 0 : 0.5))}"></span>`;
  }
  for (const f of data.settings.flagged || []) {
    over += `<span class="vl flagd" data-l="${pc(gridIndex(f.date, ORIGIN) + 0.5)}" title="${html`${f.name}`} (${fmt(f.date)}) counts as a working day"></span>`;
  }
  return { pills, over, lines };
}

export function ganttMarkup({ zoom = 'standard', before = null } = {}) {
  const data = state.data;
  const plan = shownPlan();
  const { weeks, slots } = bounds(plan, data);
  const px = ZOOM[zoom] || ZOOM.standard;
  const labelW = window.matchMedia('(max-width: 640px)').matches ? 150 : 280;
  let head = '';
  for (let w = 0; w < weeks; w++) {
    const d = addDays(ORIGIN, w * 7);
    head += `<span class="wk" data-l="${((w * 5) / slots * 100).toFixed(3)}%">${fmt(d)}</span>`;
  }
  const today = state.today;
  const kd = keyDates(data, slots, today, px);
  const over = (plan.warnings || []).filter((x) => x.type === 'overbooked');
  let rows = '';
  const ghosts = requestGhosts();
  const states = itemStates();
  for (const s of data.sections) {
    const list = rowsOf(s, data);
    if (!list.length) continue;
    const lane = data.people.find((p) => p.id === s.key);
    const ob = over.filter((o) => o.person === s.key);
    const queue = lane && list.some((t) => t.kind === 'asset');
    const away = lane ? offRuns(lane.time_off, state.cal).filter((r) => r.to >= today) : [];
    rows += html`<div class="gr ph"><div class="gl"><span class="ph-title">${s.title}</span>
${away.map((r) => html`<span class="chip quiet away" title="No work is planned for ${lane.name} on these days">Away ${r.from === r.to ? fmt(r.from) : `${fmt(r.from)}–${fmt(r.to)}`}</span>`)}
${isEditor() ? ob.map((o) => html`<button type="button" class="chip quiet cap" data-capacity="${s.key}" title="${o.demand} days of work planned for ${o.available} working days. Click for the weeks.">Over capacity ${fmt(o.from)}–${fmt(o.to)}</button>`) : ''}
${queue && isEditor() ? html`<details class="lane-menu"><summary aria-label="More for ${s.title}">${raw('<svg class="i" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-sliders"/></svg>')}</summary><div class="lane-menu-pop"><button type="button" class="link sm" data-reorder="${s.key}">Reorder the queue with buttons…</button></div></details>` : ''}</div><div class="gt"></div></div>`;
    for (const t of list) rows += taskRow(t, plan, before, slots, ghosts, states);
  }
  const ov = `<div class="ov" aria-hidden="true">${kd.over}</div>`;
  return frame({
    label: 'Timeline, scrolls sideways', minw: `${labelW + weeks * 5 * px}px`,
    head: `<div class="gr ghead"><div class="gl">Asset</div><div class="gt">${head}</div></div>
<div class="gr evrow lines${kd.lines}"><div class="gl">Key dates</div><div class="gt">${kd.pills}</div></div>${ov}`,
    body: `${rows}${ov}`, slots,
  });
}

/**
 * A timeline in its frame: the dates header (scale row, and key dates on the Timeline) sits apart from the rows so it
 * can stick under the app header while the page scrolls down (owner, 11 Dec 2026). Both parts have the same width and
 * the header follows the rows' sideways scroll (linkFrames), so the dates stay over their columns.
 */
function frame({ label, minw, head, body, slots = null }) {
  return html`<div class="gframe"><div class="ghwrap" data-layout-ignore><div class="gantt gh" data-minw="${minw}">${raw(head)}</div></div>
<div class="gscroll" tabindex="0" role="region" aria-label="${label}"><div class="gantt"${slots ? raw(` data-slots="${slots}"`) : ''} data-minw="${minw}">${raw(body)}</div></div></div>`;
}

/**
 * Keeps each frame's sticky header in step with its rows: sideways scroll both ways (the header scrolls too when a key
 * date gets keyboard focus), the "stuck" look, and the app header's height (--stick-top) and the dates header's
 * height (--ghead-h, for scroll-padding so focused rows never hide under it). Safe to call after every render.
 */
export function linkFrames(root = document) {
  installGlobals();
  for (const f of root.querySelectorAll('.gframe')) {
    if (f.dataset.linked) continue;
    f.dataset.linked = '1';
    const hw = f.querySelector('.ghwrap');
    const sc = f.querySelector('.gscroll');
    const follow = (from, to) => () => { if (Math.abs(to.scrollLeft - from.scrollLeft) > 0.5) to.scrollLeft = from.scrollLeft; };
    sc.addEventListener('scroll', follow(sc, hw), { passive: true });
    hw.addEventListener('scroll', follow(hw, sc), { passive: true });
    frameObserver.observe(hw);
  }
  stuck();
}

let frameObserver = null;
let installed = false;
function installGlobals() {
  if (installed) return;
  installed = true;
  const rootStyle = document.documentElement.style;
  const top = document.querySelector('.top');
  const measureTop = () => rootStyle.setProperty('--stick-top', `${top ? top.offsetHeight : 0}px`);
  frameObserver = new ResizeObserver((entries) => {
    for (const e of entries) {
      if (!e.target.classList.contains('ghwrap')) continue;
      if (e.target.isConnected) rootStyle.setProperty('--ghead-h', `${e.target.offsetHeight}px`); else frameObserver.unobserve(e.target);
    }
    measureTop();
  });
  if (top) frameObserver.observe(top);
  measureTop();
  window.addEventListener('scroll', stuck, { passive: true });
  window.addEventListener('resize', stuck, { passive: true });
}
function stuck() {
  const t = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--stick-top')) || 0;
  for (const f of document.querySelectorAll('.gframe')) f.classList.toggle('stuck', f.getBoundingClientRect().top < t - 0.5);
}

/** The legend (the same key as the reference page). */
export const legend = () => html`<div class="key">
<ol class="flow" aria-label="Path every asset follows">
<li class="step"><i class="sw s-r1"></i><b>Round 1</b> <span class="desc">first full design</span></li><li class="arw" aria-hidden="true">→</li>
<li class="step"><i class="sw s-fb"></i><b>Feedback</b> <span class="desc">1 day, then it returns</span></li><li class="arw" aria-hidden="true">→</li>
<li class="step"><i class="sw s-r2"></i><b>Round 2</b> <span class="desc">revisions</span></li><li class="arw" aria-hidden="true">→</li>
<li class="step"><i class="sw s-fb"></i><b>Feedback</b> <span class="desc">1 day, last changes</span></li><li class="arw" aria-hidden="true">→</li>
<li class="step"><i class="sw s-fin"></i><b>Final</b> <span class="desc">fixes, export, deliver</span></li></ol>
<ul class="other" aria-label="Other marks">
<li><i class="sw s-done"></i>Already delivered</li><li><i class="sw s-rng"></i>May run this long (high end of estimate)</li>
<li><i class="sw s-ext"></i>Waiting on someone outside the team</li><li><i class="sw s-onb"></i>Onboarding, no deliverable</li>
<li><i class="sw s-win"></i>Target window, no fixed schedule</li><li><i class="sw s-buf"></i>Buffer day</li>
<li><i class="sw s-ghost"></i>Move requested, waits for the owner</li></ul></div>`;

// ---------------------------------------------------------------- website V2 (its own timeline)
export function v2Markup() {
  const data = state.data;
  const phases = data.v2;
  const first = phases.map((p) => p.start || p.date).filter(Boolean).sort()[0] || '2027-02-12';
  const origin = mondayOf(first);
  const last = phases.map((p) => p.high_end || p.end || p.date).filter(Boolean).sort().pop() || '2027-04-22';
  const weeks = Math.max(10, Math.ceil((gridIndex(last, origin) + 6) / 5));
  const slots = weeks * 5;
  const pc = (v) => `${((v / slots) * 100).toFixed(3)}%`;
  const ix = (iso) => gridIndex(iso, origin);
  let head = '';
  for (let w = 0; w < weeks; w++) head += `<span class="wk" data-l="${pc(w * 5)}">${fmt(addDays(origin, w * 7))}</span>`;
  const cls = (o) => (!o ? 'prt' : /^vp$/i.test(o) ? 'vp' : /external/i.test(o) ? 'ext' : /in-house/i.test(o) ? 'inh' : 'prt');
  const ownerLabel = (o) => (!o ? '' : /^vp$/i.test(o) ? personName('vp') : o[0].toUpperCase() + o.slice(1));
  let rows = '';
  for (const p of phases) {
    let s = '';
    let st = 1e9;
    let en = 0;
    if (p.date && !p.start) {
      const x = ix(p.date);
      st = x; en = x + 1;
      s += `<span class="v2-launch" data-l="${pc(x)}" title="Launch ${fmtDay(p.date)}"></span>`;
    } else if (p.start && p.end) {
      const x = ix(p.start); const l = ix(p.end) - x + 1;
      st = x; en = x + l;
      s += `<span class="bar ${cls(p.owner)}" data-l="${pc(x)}" data-w="calc(${pc(l)} - 2px)" title="${html`${p.phase}`} · ${fmt(p.start)} – ${fmt(p.end)}"></span>`;
      if (p.high_end) {
        const hx = ix(p.end) + 1; const hl = ix(p.high_end) - hx + 1;
        if (hl > 0) { s += `<span class="bar rng" data-l="${pc(hx)}" data-w="calc(${pc(hl)} - 2px)" title="May run to ${fmt(p.high_end)}"></span>`; en = hx + hl; }
      }
      const cal = state.cal;
      for (const r of v2Reviews(p, cal)) s += `<span class="bar fb" data-l="${pc(ix(r))}" data-w="calc(${pc(1)} - 1px)" title="Review day ${fmtDay(r)}"></span>`;
    }
    const dl = p.date && !p.start ? `Launch ${fmtDay(p.date)}` : p.high_end ? `${fmt(p.end)} – ${fmt(p.high_end)}` : p.end ? fmtDay(p.end) : '';
    s += en > slots - 14 ? html`<span class="due" data-r="calc(100% - ${pc(st)})">${dl}</span>` : html`<span class="due" data-l="${pc(en)}">${dl}</span>`;
    const cc = commentCount('v2', p.id);
    rows += html`<div class="gr" data-v2="${p.id}"><div class="gl"><button type="button" class="gl-btn" data-open-v2="${p.id}">${p.phase}</button><small>${[ownerLabel(p.owner), p.note].filter(Boolean).join(' · ')}</small>
${cc.open ? html`<span class="gl-badges"><span class="badge">${cc.open}</span></span>` : ''}</div><div class="gt" data-open-v2="${p.id}">${raw(s)}</div></div>`;
  }
  const labelW = window.matchMedia('(max-width: 640px)').matches ? 150 : 280;
  return frame({ label: 'Website V2 timeline, scrolls sideways', minw: `${labelW + slots * 22}px`, head: `<div class="gr ghead"><div class="gl">Phase</div><div class="gt">${head}</div></div>`, body: rows });
}
