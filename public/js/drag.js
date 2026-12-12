// Moving items on the timeline (owner, 12 Dec 2026). Four ways in, one way out:
//   - drag a bar, or the item's name, with a mouse or pen, straight away (sideways: the start moves in half-days; up
//     or down: the queue order). A click without movement still opens the item;
//   - on a touch screen, press and hold a bar, then drag;
//   - the keyboard: focus a bar or the item's name, press M, then the arrow keys (half a day; Shift: a week; up/down: the queue), Enter;
//   - "Move…" in the item's detail panel (phones, or anyone who prefers buttons).
// Every move then shows its ripple (which final dates move, and by how much) and is saved or cancelled. Moving an item
// that is in progress needs a second confirmation; for anyone but the Editor it becomes a move request. The rules are
// in ./moves.js, shared with the Worker, which enforces them. In what-if mode a move is added to the what-if instead.
import { computePlan, diffPlans } from './engine.js';
import {
  $, api, baseModel, changed, dialog, fail, html, icon, isEditor, itemStates, loadSchedule, moveCtx, nameOf, personName, render, showRequested, state, taskById, toast,
} from './core.js';
import { impactOf, shortDate, wdays } from './impact.js';
import { applyPatches, halfDaysText, halfLabel, movePermission, resolveMove } from './moves.js';
import { movedText } from './ripple.js';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const isLane = (key) => !!(state.data && state.data.people.some((p) => p.id === key));

// ---------------------------------------------------------------- preview of a move (the engine in the browser)
function previewOf(resolved) {
  const ctx = moveCtx();
  const plan = computePlan(applyPatches({ ...baseModel(), tasks: ctx.tasks }, resolved.patches));
  const moves = diffPlans(ctx.plan, plan, state.cal).filter((m) => m.field === 'final' || m.field === 'range_end');
  return { plan, moves };
}
/** Where the item's work actually starts in a plan ({ date, half }), or null. */
function landing(plan, id) {
  const segs = ((plan.tasks[id] || {}).segments || []).filter((s) => s.type !== 'rng');
  if (!segs.length) return null;
  const first = segs.slice().sort((a, b) => (a.date === b.date ? a.off - b.off : a.date < b.date ? -1 : 1))[0];
  return { date: first.date, half: first.off ? 1 : 0 };
}
const sameHalf = (a, b) => a && b && a.date === b.date && a.half === b.half;

// ---------------------------------------------------------------- the impact summary (./impact.js)
/** What this move does to the whole schedule, from the plans before and after it. */
function impactFor(resolved, plan) {
  const ctx = moveCtx();
  return impactOf({
    task: resolved.task, before: ctx.plan, after: plan, cal: state.cal, tasks: ctx.tasks, people: state.data.people,
    milestones: state.data.milestones, holidays: state.data.settings.holidays || [], states: itemStates(),
    dropped: resolved.dropped || null, landed: resolved.dropped ? landing(plan, resolved.task.id) : null,
    showCapacity: isEditor(), showRequested: showRequested(), label: resolved.label,
  });
}
const itemLine = (c) => html`<li><span class="imp-name">${c.name}</span>${c.in_progress ? html` <span class="pill info sm">In progress</span>` : ''} <span class="imp-d">${c.days == null ? 'can’t be scheduled' : `${wdays(c.days)} ${c.days > 0 ? 'later' : 'sooner'} · ${shortDate(c.to)}`}</span></li>`;
const MAX = 3;
const capped = (items) => html`${items.slice(0, MAX).map(itemLine)}${items.length > MAX ? html`<li class="muted">and ${items.length - MAX} more (see all date changes)</li>` : ''}`;
/** The calm summary: headline, why, what you gain, what it affects, the net line, and every date change folded away. */
export function impactMarkup(imp, { compact = false } = {}) {
  const all = imp.lanes.reduce((n, l) => n + l.items.length, 0);
  return html`<div class="impact${compact ? ' compact' : ''}">
${imp.label && !compact ? html`<p class="imp-did">${imp.label}</p>` : ''}
<p class="imp-head tone-${imp.headline.tone}">${imp.headline.text}</p>
${imp.why ? html`<p class="imp-why">${imp.why}</p>` : ''}
${imp.onlyThis ? html`<p class="imp-only">${imp.nothing ? 'No final date changes.' : 'Only this item moves. Nothing else changes.'}</p>` : ''}
${imp.gains.length || imp.affects.length ? html`<div class="imp-cols">
${imp.gains.length ? html`<section class="imp-box gain" aria-labelledby="imp-g"><h3 class="imp-h" id="imp-g">What you gain</h3><ul class="imp-list">${imp.gains.map((g) => html`<li>${g.text}${g.items ? html`<ul class="imp-sub">${capped(g.items)}</ul>` : ''}</li>`)}</ul></section>` : ''}
${imp.affects.length ? html`<section class="imp-box affect" aria-labelledby="imp-a"><h3 class="imp-h" id="imp-a">What it affects</h3><ul class="imp-list">${imp.affects.map((a) => html`<li>${a.text}${a.groups ? html`${a.groups.map((g) => html`<div class="imp-lane">${g.name}</div><ul class="imp-sub">${capped(g.items)}</ul>`)}` : ''}</li>`)}</ul></section>` : ''}
</div>` : ''}
<p class="imp-net">${imp.net}</p>
${all ? html`<details class="imp-all"><summary>See all date changes (${all})</summary>
${imp.lanes.map((l) => html`<h4 class="imp-lane">${l.name}</h4><ul class="imp-sub">${l.items.map((c) => html`<li><span class="imp-name">${c.name}</span>${c.in_progress ? html` <span class="pill info sm">In progress</span>` : ''} <span class="imp-d">${shortDate(c.from)} → ${c.to ? shortDate(c.to) : 'can’t be scheduled'}${c.days != null ? html` <span class="delta ${c.days > 0 ? 'later' : 'earlier'}">${c.days > 0 ? '+' : '−'}${wdays(c.days)}</span>` : ''}</span></li>`)}</ul>`)}</details>` : ''}
</div>`;
}

function tryResolve(op) {
  try { return { resolved: resolveMove(op, moveCtx()) }; } catch (e) { return { error: e.message }; }
}

// ---------------------------------------------------------------- the dialog: preview, then the second confirmation
/** Show the move's preview, then save it, ask again (in progress), or send it as a request. */
export async function moveFlow(op, { notice = '' } = {}) {
  const { resolved, error } = tryResolve(op);
  if (error) { toast(error, { error: true }); return; }
  const task = resolved.task;
  const states = itemStates();
  const perm = state.scenario ? { action: 'apply', in_progress: false } : movePermission(state.me, resolved, states);
  if (perm.deny) { toast(perm.deny, { error: true }); return; }
  const { plan } = previewOf(resolved);

  if (state.scenario) {
    state.scenario.ops.push({ type: 'patches', patches: resolved.patches, label: `${task.name}: ${resolved.label}` });
    changed('scenario');
    toast('Added to the what-if. Nothing is saved.');
    return;
  }

  const imp = impactFor(resolved, plan);
  const whoNote = perm.action === 'apply'
    ? (isEditor() ? 'It’s saved right away and recorded in History.' : 'It’s saved right away, recorded in History under your name, and the owner is told.')
    : perm.action === 'confirm' ? 'This item is in progress, so you’ll confirm once more.' : 'This item is in progress, so the owner approves this move. Nothing changes until then.';

  let step = 1;
  let busy = false;
  const d = dialog({ title: `Move ${quoted(task.name)}`, wide: true, labelId: 'mv-title', body: html`<div class="mv-body"></div>` });
  d.classList.add('move-dlg');
  const body = $('.mv-body', d);
  const draw = () => {
    if (step === 1) {
      render(body, html`${notice ? html`<p class="mv-notice" role="status">${icon('alert', 16)} ${notice}</p>` : ''}
${perm.in_progress ? html`<p class="pills"><span class="pill info">In progress</span></p>` : ''}
${impactMarkup(imp)}
<p class="muted small">${whoNote}</p>
<div class="dlg-foot"><button type="button" class="btn" data-mv-cancel>Cancel</button><button type="button" class="btn primary" data-mv-next autofocus>${perm.action === 'apply' ? 'Save and recalculate' : 'Continue'}</button></div>`);
    } else {
      render(body, html`<div class="mv-confirm" role="alertdialog" aria-labelledby="mv-q" aria-describedby="mv-impact">
<p class="mv-q" id="mv-q">${icon('alert', 18)} <b>${perm.action === 'confirm' ? 'This item is in progress. Move it anyway?' : 'This item is in progress. Send this move to the owner?'}</b></p>
<div id="mv-impact">${impactMarkup(imp, { compact: true })}</div>
${perm.action === 'propose' ? html`<p class="muted small">The owner sees this summary, recalculated when they decide, and approves or declines. You’ll get a note either way. Until then it shows as a dashed ghost on the timeline.</p>` : html`<p class="muted small">It’s recorded in History as a move of an item in progress.</p>`}
<div class="dlg-foot"><button type="button" class="btn" data-mv-back>Back</button><button type="button" class="btn ${perm.action === 'confirm' ? 'danger' : 'primary'}" data-mv-go>${perm.action === 'confirm' ? 'Move it anyway' : 'Send for approval'}</button></div></div>`);
    }
    const f = $('[data-mv-go], [data-mv-next]', body);
    if (f) f.focus();
  };
  draw();
  const submit = async () => {
    if (busy) return;
    busy = true;
    $$btn(body).forEach((b) => { b.disabled = true; });
    try {
      const res = await api('moves', { method: 'POST', body: { move: op, revision: state.data.settings.revision, confirm_in_progress: perm.in_progress } });
      d.close();
      toast(res.proposed ? 'Sent to the owner. It shows as a ghost until they decide.' : movedText(res.moves));
      await loadSchedule();
    } catch (err) {
      if (err.status === 409 && err.data && (err.data.stale || err.data.needs_confirm)) {
        d.close();
        await loadSchedule();
        moveFlow(op, { notice: err.data.stale ? 'The schedule changed since you looked. This is the new preview.' : 'This item is in progress now. Here is the preview again.' });
        return;
      }
      fail(err);
      busy = false;
      $$btn(body).forEach((b) => { b.disabled = false; });
    }
  };
  body.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-mv-cancel')) d.close();
    else if (b.hasAttribute('data-mv-back')) { step = 1; draw(); }
    else if (b.hasAttribute('data-mv-next')) { if (perm.action === 'apply') submit(); else { step = 2; draw(); } }
    else if (b.hasAttribute('data-mv-go')) submit();
  });
}
const $$btn = (el) => [...el.querySelectorAll('button')];
/** “Name”, unless the name already carries its own quotes. */
export const quoted = (name) => (/["“”]/.test(name) ? name : `“${name}”`);

// ---------------------------------------------------------------- the owner reviews a move request
/** Approve (recalculated now) or decline with a note. */
export function reviewRequest(req, { onDone } = {}) {
  const t = taskById(req.task_id);
  const d = dialog({ title: `Move request: ${quoted(t ? t.name : req.task_id)}`, wide: true, labelId: 'rv-title', body: html`<div class="mv-body"></div>` });
  d.classList.add('move-dlg');
  const body = $('.mv-body', d);
  const draw = (notice = '') => {
    const { resolved, error } = tryResolve(req.move);
    const prev = resolved ? previewOf(resolved) : null;
    render(body, html`${notice ? html`<p class="mv-notice" role="status">${icon('alert', 16)} ${notice}</p>` : ''}
<p><b>${nameOf(req.by_email)}</b> asks to move this item, which is in progress: ${req.summary}.</p>
${error ? html`<p class="err-text">${error} You can decline it.</p>` : html`<p class="imp-did">If you approve (recalculated now):</p>${impactMarkup(impactFor(resolved, prev.plan), { compact: true })}`}
<label class="lbl" for="rv-note">Note for ${nameOf(req.by_email)} <span class="muted">(optional, if you decline)</span></label>
<input class="input" id="rv-note" maxlength="300">
<div class="dlg-foot"><button type="button" class="btn" data-rv-decline>Decline</button>${error ? '' : html`<button type="button" class="btn primary" data-rv-approve autofocus>Approve and recalculate</button>`}</div>`);
  };
  draw();
  body.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.hasAttribute('data-rv-approve')) {
        const res = await api(`moves/${req.id}/approve`, { method: 'POST', body: { revision: state.data.settings.revision } });
        d.close(); toast(movedText(res.moves)); await loadSchedule(); if (onDone) onDone();
      } else if (b.hasAttribute('data-rv-decline')) {
        await api(`moves/${req.id}/decline`, { method: 'POST', body: { note: $('#rv-note', body).value } });
        d.close(); toast(`Declined. ${nameOf(req.by_email)} is told.`); await loadSchedule(); if (onDone) onDone();
      }
    } catch (err) {
      if (err.status === 409 && err.data && err.data.stale) { await loadSchedule(); draw('The schedule changed since you looked. This is the new preview.'); return; }
      fail(err);
    }
  });
}

// ---------------------------------------------------------------- "Move…" from the detail panel (buttons only)
export function movePicker(id) {
  const t = taskById(id);
  if (!t) return;
  const asset = t.kind === 'asset';
  const laneIds = () => state.data.tasks.filter((x) => x.owner === t.owner && x.kind === 'asset').sort((a, b) => (a.priority || 0) - (b.priority || 0)).map((x) => x.id);
  let by = 0;
  let order = asset && isLane(t.owner) ? laneIds() : null;
  const startOrder = order ? order.join() : '';
  const d = dialog({ title: `Move ${quoted(t.name)}`, labelId: 'mp-title', body: html`<div class="mp-body"></div>` });
  d.classList.add('move-dlg');
  const body = $('.mp-body', d);
  const op = () => (by ? { type: 'shift', task: id, by } : order && order.join() !== startOrder ? { type: 'order', task: id, owner: t.owner, order } : null);
  const draw = (focus) => {
    const o = op();
    const r = o ? tryResolve(o) : null;
    const prev = r && r.resolved ? previewOf(r.resolved) : null;
    const land = prev && r.resolved.dropped ? landing(prev.plan, id) : null;
    const pos = order ? order.indexOf(id) : -1;
    render(body, html`<p class="muted">${asset ? 'Move its start in half-days, or change its place in the queue. Dependencies and the queue still apply.' : 'Move its bars in half-days.'}</p>
<div class="mp-row" role="group" aria-label="Start"><span class="mp-k">Start</span>
<button type="button" class="btn sm" data-by="-10" aria-label="A week earlier">−1 wk</button><button type="button" class="btn sm" data-by="-1" aria-label="Half a day earlier">${icon('left', 16)} ½ day</button>
<output class="mp-v" aria-live="polite">${by ? `${by > 0 ? 'Later' : 'Earlier'} by ${halfDaysText(by)}` : 'Not moved'}</output>
<button type="button" class="btn sm" data-by="1" aria-label="Half a day later">½ day ${icon('right', 16)}</button><button type="button" class="btn sm" data-by="10" aria-label="A week later">+1 wk</button></div>
${order ? html`<div class="mp-row" role="group" aria-label="Place in the queue"><span class="mp-k">Queue</span>
<button type="button" class="btn sm" data-pos="-1" aria-label="Up in the queue" ${pos <= 0 ? 'disabled' : ''}>${icon('up', 16)} Up</button>
<output class="mp-v" aria-live="polite">#${pos + 1} of ${order.length} in ${personName(t.owner)}’s queue</output>
<button type="button" class="btn sm" data-pos="1" aria-label="Down in the queue" ${pos >= order.length - 1 ? 'disabled' : ''}>Down ${icon('down', 16)}</button></div>` : ''}
${r && r.error ? html`<p class="err-text">${r.error}</p>` : ''}
${prev ? html`${land ? html`<p class="mv-land">Work would start <b>${halfLabel(land)}</b>.</p>` : ''}${impactMarkup(impactFor(r.resolved, prev.plan), { compact: true })}` : ''}
<div class="dlg-foot"><button type="button" class="btn" data-mp-cancel>Cancel</button><button type="button" class="btn primary" data-mp-next ${o && r && r.resolved ? '' : 'disabled'}>Continue</button></div>`);
    if (focus) { const f = $(focus, body); if (f && !f.disabled) f.focus(); }
  };
  draw('[data-by="1"]');
  body.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.by) { by += Number(b.dataset.by); if (order) order = startOrder.split(','); draw(`[data-by="${b.dataset.by}"]`); }
    else if (b.dataset.pos) {
      by = 0;
      const i = order.indexOf(id); const j = i + Number(b.dataset.pos);
      if (j >= 0 && j < order.length) { order = [...order]; [order[i], order[j]] = [order[j], order[i]]; }
      draw(`[data-pos="${b.dataset.pos}"]`);
    } else if (b.hasAttribute('data-mp-cancel')) d.close();
    else if (b.hasAttribute('data-mp-next')) { const o = op(); d.close(); if (o) moveFlow(o); }
  });
}

// ---------------------------------------------------------------- dragging and the keyboard on the timeline
let drag = null;
let pending = null;
let suppressClick = false;
const blockTouch = (e) => { if (drag) e.preventDefault(); };

function live(text) {
  const el = $('#move-live');
  if (el) el.textContent = text;
}

function begin(gt, mode, x = 0, y = 0, fromLabel = false) {
  const row = gt.closest('.gr');
  const id = row.dataset.task;
  const t = taskById(id);
  if (!t) return;
  const gantt = gt.closest('.gantt');
  const slots = Number(gantt.dataset.slots) || 100;
  const sc = gt.closest('.gscroll');
  drag = {
    id, t, gt, row, mode, x, y, scroll: sc.scrollLeft, sc, axis: null, by: 0, order: null, lane: row.dataset.lane,
    halfPx: gt.getBoundingClientRect().width / slots / 2, slots, target: null, lastBy: null, fromLabel,
  };
  row.classList.add('drag-src');
  document.body.classList.add('is-moving');
  // The ghost: a copy of the item's bars that follows the pointer (positions through the CSSOM; CSP).
  const ghost = document.createElement('span');
  ghost.className = 'drag-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  for (const b of gt.querySelectorAll('.bar:not(.ghost):not(.land)')) {
    const s = document.createElement('span');
    s.className = b.className;
    s.style.left = b.style.left; s.style.width = b.style.width;
    ghost.append(s);
  }
  gt.append(ghost);
  const tip = document.createElement('span');
  tip.className = 'drag-tip';
  tip.setAttribute('aria-hidden', 'true');
  gt.append(tip);
  drag.ghost = ghost; drag.tip = tip;
  if (mode !== 'keys') document.addEventListener('touchmove', blockTouch, { passive: false });
  document.addEventListener('keydown', onDocKey, true);
  update();
}

function cleanup() {
  if (!drag) return;
  drag.row.classList.remove('drag-src');
  drag.ghost.remove(); drag.tip.remove();
  drag.gt.querySelectorAll('.bar.land').forEach((b) => b.remove());
  clearReflow();
  document.querySelectorAll('.gr.drop-before, .gr.drop-after, .gr.drop-no').forEach((r) => r.classList.remove('drop-before', 'drop-after', 'drop-no'));
  document.body.classList.remove('is-moving');
  document.removeEventListener('touchmove', blockTouch);
  document.removeEventListener('keydown', onDocKey, true);
  drag = null;
}
function cancel() {
  if (!drag) return;
  const gt = drag.gt;
  const keys = drag.mode === 'keys';
  cleanup();
  live('Move cancelled.');
  if (keys) gt.focus();
}
function finish() {
  if (!drag) return;
  const { id, by, order, target, t, gt, mode } = drag;
  const owner = target && target.lane;
  cleanup();
  if (mode === 'keys') gt.focus();
  if (by) { moveFlow({ type: 'shift', task: id, by }); return; }
  if (order && target && !target.blocked) {
    const was = state.data.tasks.filter((x) => x.owner === t.owner && x.kind === 'asset').sort((a, b) => (a.priority || 0) - (b.priority || 0)).map((x) => x.id).join();
    if (owner !== t.owner || order.join() !== was) { moveFlow({ type: 'order', task: id, owner, order }); return; }
  }
  if (target && target.blocked) toast('Only the schedule owner moves an item to another person’s queue.', { error: true });
}

/** Lane rows (assets) in the timeline's order, which is the queue's. */
const laneRows = (lane) => [...document.querySelectorAll(`.gscroll .gr[data-lane="${CSS.escape(lane)}"][data-kind="asset"]`)];

function update() {
  const dr = drag;
  if (!dr) return;
  const pos = (v) => `${(v / dr.slots) * 100}%`;
  if (dr.axis !== 'y') {
    dr.ghost.style.transform = `translateX(${dr.by * dr.halfPx}px)`;
    if (dr.by !== dr.lastBy) {
      dr.lastBy = dr.by;
      dr.gt.querySelectorAll('.bar.land').forEach((b) => b.remove());
      let text = dr.t.kind === 'asset' ? 'Drag sideways to move its start, or up and down to change its place in the queue.' : 'Drag sideways to move its bars.';
      if (dr.mode === 'keys') text = dr.t.kind === 'asset' ? 'Moving: left and right arrows move the start half a day (Shift: a week), up and down change the queue. Enter to preview, Escape to cancel.' : 'Moving: left and right arrows move the bars half a day (Shift: a week). Enter to preview, Escape to cancel.';
      if (dr.by) {
        const r = tryResolve({ type: 'shift', task: dr.id, by: dr.by });
        if (r.error) text = r.error;
        else {
          const { plan } = previewOf(r.resolved);
          if (r.resolved.dropped) {
            const land = landing(plan, dr.id);
            text = `${r.resolved.label}${land && !sameHalf(land, r.resolved.dropped) ? ` · lands ${halfLabel(land)}` : ''}`;
            // Where it will really land (dashed outline), when that isn't where the ghost is.
            if (!land || !sameHalf(land, r.resolved.dropped)) for (const s of ((plan.tasks[dr.id] || {}).segments || []).filter((x) => x.type !== 'rng')) {
              const el = document.createElement('span');
              el.className = 'bar land';
              el.setAttribute('aria-hidden', 'true');
              const gx = gridX(s.date) + s.off;
              el.style.left = pos(gx); el.style.width = `calc(${pos(s.len)} - 2px)`;
              dr.gt.append(el);
            }
          } else text = r.resolved.label;
        }
      }
      dr.tip.textContent = text;
      live(text);
      const first = dr.ghost.firstElementChild;
      const left = first ? first.offsetLeft + dr.by * dr.halfPx : 0;
      dr.tip.style.left = `${Math.max(0, left)}px`;
    }
    return;
  }
  // Vertical: the place in a queue.
  document.querySelectorAll('.gr.drop-before, .gr.drop-after, .gr.drop-no').forEach((r) => r.classList.remove('drop-before', 'drop-after', 'drop-no'));
  dr.ghost.style.transform = '';
  const tg = dr.target;
  let text = 'Drop it on another row of a person’s queue.';
  if (tg && tg.row) {
    tg.row.classList.add(tg.blocked ? 'drop-no' : tg.after ? 'drop-after' : 'drop-before');
    text = tg.blocked ? 'Only the schedule owner moves an item to another person’s queue.'
      : `#${dr.order.indexOf(dr.id) + 1} in ${personName(tg.lane)}’s queue${tg.lane !== dr.t.owner ? ' (moves it to them)' : ''}`;
  }
  reflow(tg && !tg.blocked ? dr.order : null, tg && tg.lane);
  if (tg && !tg.blocked && dr.reflowed) text += dr.reflowed.moved ? ` · ${dr.reflowed.moved} final ${dr.reflowed.moved === 1 ? 'date moves' : 'dates move'}` : ' · no dates move';
  dr.tip.textContent = text;
  live(text);
}

/**
 * While dragging up or down: the whole plan recalculated for this order (the engine runs here, in milliseconds),
 * drawn as dashed outlines where every affected bar would go, in this lane and in lanes that depend on it. The bars
 * that would move fade. A vertical move never sets a date: only the order changes.
 */
function reflow(order, lane) {
  const dr = drag;
  const key = order ? `${lane}:${order.join()}` : '';
  if (dr.reflowKey === key) return;
  dr.reflowKey = key;
  clearReflow();
  dr.reflowed = null;
  if (!order) return;
  const r = tryResolve({ type: 'order', task: dr.id, owner: lane, order });
  if (!r.resolved) return;
  const { plan, moves } = previewOf(r.resolved);
  const base = moveCtx().plan;
  const sig = (p) => JSON.stringify(((p && p.segments) || []).map((x) => [x.date, x.off, x.len]).concat((p && p.feedback) || []));
  for (const [id, p] of Object.entries(plan.tasks)) {
    if (sig(p) === sig(base.tasks[id])) continue;
    const row = document.querySelector(`.gscroll .gr[data-task="${CSS.escape(id)}"]`);
    const gt = row && row.querySelector('.gt');
    if (!gt) continue;
    row.classList.add('reflow');
    const items = [...(p.segments || []).filter((x) => x.type !== 'rng'), ...(p.feedback || []).map((d) => ({ date: d, off: 0, len: 1 }))];
    for (const x of items) {
      const el = document.createElement('span');
      el.className = 'bar land reflow-bar';
      el.setAttribute('aria-hidden', 'true');
      el.style.left = `${((gridX(x.date) + x.off) / dr.slots) * 100}%`;
      el.style.width = `calc(${(x.len / dr.slots) * 100}% - 2px)`;
      gt.append(el);
    }
  }
  dr.reflowed = { moved: moves.filter((m) => m.field === 'final').length };
}
function clearReflow() {
  document.querySelectorAll('.bar.reflow-bar').forEach((b) => b.remove());
  document.querySelectorAll('.gr.reflow').forEach((r) => r.classList.remove('reflow'));
}
const gridX = (iso) => {
  const days = Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse('2026-11-30T00:00:00Z')) / 86400000);
  return Math.floor(days / 7) * 5 + Math.min((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7, 4);
};

/** The queue target under the pointer: { row, lane, after, blocked } and the new order. */
function targetAt(x, y) {
  const dr = drag;
  const el = document.elementFromPoint(x, y);
  const row = el && el.closest('.gscroll .gr[data-task]');
  if (!row || row.dataset.kind !== 'asset' || !isLane(row.dataset.lane)) { dr.target = null; dr.order = null; return; }
  const lane = row.dataset.lane;
  const r = row.getBoundingClientRect();
  const after = y > r.top + r.height / 2;
  const ids = laneRows(lane).map((x2) => x2.dataset.task).filter((id) => id !== dr.id);
  if (row.dataset.task === dr.id) { dr.target = { row, lane, after: false, blocked: false }; dr.order = [...laneRows(lane).map((x2) => x2.dataset.task)]; return; }
  const at = ids.indexOf(row.dataset.task) + (after ? 1 : 0);
  dr.order = [...ids.slice(0, at), dr.id, ...ids.slice(at)];
  dr.target = { row, lane, after, blocked: lane !== dr.t.owner && !isEditor() };
}

function onDocKey(e) {
  if (!drag) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); return; }
  if (drag.mode !== 'keys') return;
  const dr = drag;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    dr.axis = 'x'; dr.order = null; dr.target = null; dr.reflowKey = ''; clearReflow();
    document.querySelectorAll('.gr.drop-before, .gr.drop-after').forEach((r) => r.classList.remove('drop-before', 'drop-after'));
    dr.by += (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1);
    update();
  } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && dr.t.kind === 'asset' && isLane(dr.t.owner)) {
    e.preventDefault();
    const ids = dr.order || laneRows(dr.t.owner).map((r) => r.dataset.task);
    const i = ids.indexOf(dr.id);
    const j = i + (e.key === 'ArrowUp' ? -1 : 1);
    if (j < 0 || j >= ids.length) return;
    dr.axis = 'y'; dr.by = 0; dr.lastBy = null;
    dr.gt.querySelectorAll('.bar.land').forEach((b) => b.remove());
    const next = [...ids]; [next[i], next[j]] = [next[j], next[i]];
    dr.order = next;
    // The line goes above the row now after it (or below the last one).
    const rowOf = (tid) => document.querySelector(`.gscroll .gr[data-task="${CSS.escape(tid)}"]`);
    dr.target = next[j + 1] ? { row: rowOf(next[j + 1]), lane: dr.t.owner, after: false, blocked: false } : { row: rowOf(next[j - 1]), lane: dr.t.owner, after: true, blocked: false };
    update();
  } else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finish(); }
  else if (e.key === 'Tab') cancel();
}

/** The bars of the row a pointer or key event is on: grabbing a bar, or the row's label (the name), starts a move. */
function grabbed(target) {
  const label = target.closest('.gl.gl-move');
  if (label) {
    if (target.closest('.gl-badges, a, .chip')) return null; // badges and links keep their own clicks
    const gt = label.parentElement.querySelector('.gt[data-movable]');
    return gt ? { gt, label: true } : null;
  }
  const gt = target.closest('.gt[data-movable]');
  if (!gt || !target.closest('.bar') || target.closest('.bar.ghost')) return null;
  return { gt, label: false };
}

function onDown(e) {
  if (drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const g = grabbed(e.target);
  if (!g) return;
  const { gt } = g;
  pending = { gt, label: g.label, x: e.clientX, y: e.clientY, id: e.pointerId, touch: e.pointerType === 'touch', timer: null };
  if (pending.touch) {
    pending.timer = setTimeout(() => {
      if (!pending) return;
      begin(pending.gt, 'touch', pending.x, pending.y, pending.label);
      gt.closest('.gr').classList.add('held');
      if (navigator.vibrate) { try { navigator.vibrate(12); } catch { /* not allowed */ } }
    }, 450);
  }
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancelPointer);
}
function onMove(e) {
  if (!pending || e.pointerId !== pending.id) return;
  const dx0 = e.clientX - pending.x;
  const dy0 = e.clientY - pending.y;
  if (!drag) {
    if (pending.touch) { if (Math.hypot(dx0, dy0) > 8) stopPending(); return; } // a scroll, not a hold
    if (Math.hypot(dx0, dy0) < 5) return;
    begin(pending.gt, 'pointer', pending.x, pending.y, pending.label);
  }
  const dr = drag;
  if (!dr) return;
  e.preventDefault();
  // Keep near the edges in view.
  const r = dr.sc.getBoundingClientRect();
  if (e.clientX > r.right - 30) dr.sc.scrollLeft += 12; else if (e.clientX < r.left + Math.min(160, r.width / 3) && dr.sc.scrollLeft > 0 && dr.axis === 'x') dr.sc.scrollLeft -= 12;
  const dx = dx0 + (dr.sc.scrollLeft - dr.scroll);
  // The axis locks once: a mostly vertical drag only reorders (a sideways wobble never sets a start date). From the
  // name, it reorders unless clearly sideways.
  const canY = dr.t.kind === 'asset' && isLane(dr.t.owner);
  if (!dr.axis && Math.hypot(dx, dy0) >= 6) dr.axis = !canY ? 'x' : Math.abs(dx) > (dr.fromLabel ? 2 : 1) * Math.abs(dy0) ? 'x' : 'y';
  if (dr.axis === 'x') { dr.by = Math.round(dx / dr.halfPx); update(); }
  else if (dr.axis === 'y') { targetAt(e.clientX, e.clientY); update(); }
}
function stopPending() {
  if (pending && pending.timer) clearTimeout(pending.timer);
  if (pending) pending.gt.closest('.gr').classList.remove('held');
  pending = null;
  window.removeEventListener('pointermove', onMove);
  window.removeEventListener('pointerup', onUp);
  window.removeEventListener('pointercancel', onCancelPointer);
}
function onUp(e) {
  if (!pending || e.pointerId !== pending.id) return;
  const was = !!drag;
  stopPending();
  if (was) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 400); finish(); }
}
function onCancelPointer() { stopPending(); cancel(); }

function onKey(e) {
  if (drag || !e.target.closest) return;
  // M on a focused bar, or on the row's name, starts a keyboard move.
  const label = e.target.closest('.gl.gl-move .gl-btn');
  const gt = label ? label.closest('.gr').querySelector('.gt[data-movable]') : e.target.closest('.gt[data-movable]');
  if (!gt || (!label && e.target !== gt)) return;
  if (!label && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); gt.click(); }
  else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); begin(gt, 'keys'); }
}

/** Wire the timeline in `root` (safe to call after every render). */
export function installMoves(root) {
  const sc = root.querySelector('.gscroll');
  if (!sc || sc.dataset.moves) return;
  sc.dataset.moves = '1';
  sc.addEventListener('pointerdown', onDown);
  sc.addEventListener('keydown', onKey);
  sc.addEventListener('contextmenu', (e) => { if (e.target.closest('.gt[data-movable] .bar, .gl.gl-move')) e.preventDefault(); });
  sc.addEventListener('click', (e) => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); suppressClick = false; } }, true);
  if (reduced()) sc.classList.add('rm');
}
/** Start a keyboard move on an item (the timeline must be on screen). */
export function startKeyboardMove(id) {
  const gt = document.querySelector(`.gscroll .gr[data-task="${CSS.escape(id)}"] .gt[data-movable]`);
  if (!gt) return false;
  gt.focus();
  begin(gt, 'keys');
  return true;
}
