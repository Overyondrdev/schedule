// The detail panel for anything on the schedule: an asset (owner, effort, priority, dependencies, requested vs
// planned, each round with its delivered date and file or link, both feedback windows, notes, history and comments),
// a row scheduled by hand, a key date, a Website V2 phase or an open item.
// Editor: edit with a live ripple preview, record deliveries and feedback, confirm designers' proposals.
// Contributor (own lane): propose "delivered" and attach a file or link. Everyone: comments and questions.
import { renderThreads } from './comments.js';
import {
  $, $$, ago, api, behind, canContribute, changed, commentCount, confirmDialog, fail, fmt, fmtDay, html, icon, isEditor, KIND, loadSchedule,
  nameOf, personName, raw, render, ROUND, showRequested, shownPlan, state, STATUS, taskById, toast, todayIso, wd,
} from './core.js';
import { movedText, preview, rippleMarkup } from './ripple.js';
import { movePicker, reviewRequest } from './drag.js';
import { itemStates } from './core.js';
import { halfLabel } from './moves.js';

let current = null; // { d: dialog, type, id }

function drawer(title, labelId = 'dt-title') {
  if (current && current.d.open) current.d.close();
  const d = document.createElement('dialog');
  d.className = 'drawer';
  d.setAttribute('aria-labelledby', labelId);
  document.body.append(d);
  d.addEventListener('close', () => { d.remove(); if (current && current.d === d) current = null; if (location.hash.startsWith('#item=')) history.replaceState(null, '', location.pathname); });
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  d.showModal();
  return d;
}

const tabsMarkup = (active, counts) => html`<div class="tabs" role="tablist" aria-label="Item">
${[['details', 'Details'], ['comments', `Comments${counts ? ` (${counts})` : ''}`], ['history', 'History']].map(([k, label]) => html`<button type="button" role="tab" id="tab-${k}" aria-controls="panel" aria-selected="${k === active}" tabindex="${k === active ? 0 : -1}" data-tab="${k}">${label}</button>`)}</div>`;

function wireTabs(d, show) {
  const tabs = $$('[role=tab]', d);
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => show(t.dataset.tab));
    t.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      n.focus(); show(n.dataset.tab);
    });
  });
}

async function historyInto(el, type, id) {
  render(el, html`<p class="muted">Loading history…</p>`);
  try {
    const { items } = await api(`history?target_type=${type}&target_id=${encodeURIComponent(id)}&limit=50`);
    render(el, items.length ? html`<ol class="hist">${items.map(historyItem)}</ol>` : html`<p class="muted">No changes yet.</p>`);
  } catch (e) { render(el, html`<p class="err-text">${e.message}</p>`); }
}
export function historyItem(h) {
  const finals = (h.moves || []).filter((m) => m.field === 'final');
  return html`<li class="h-item" id="h-${h.id}"><div class="h-meta"><b>${nameOf(h.actor)}</b> <span class="muted">${new Date(h.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span></div>
<p>${h.summary}</p>
${(h.changes || []).length && (h.changes || []).length <= 6 ? html`<ul class="h-changes">${h.changes.map((c) => html`<li>${c.field}: <s>${show(c.from)}</s> → ${show(c.to)}</li>`)}</ul>` : ''}
${finals.length ? html`<details class="h-moves"><summary>${finals.length} final ${finals.length === 1 ? 'date' : 'dates'} moved</summary><ul>${finals.map((m) => html`<li>${(taskById(m.id) || { name: m.id }).name}: ${fmt(m.from)} → ${m.to ? fmt(m.to) : '—'}${m.days != null ? html` <span class="delta ${m.days > 0 ? 'later' : 'earlier'}">${m.days > 0 ? '+' : '−'}${wd(m.days)}</span>` : ''}</li>`)}</ul></details>` : ''}</li>`;
}
function show(v) {
  if (v == null || v === '') return '—';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return fmt(v);
  if (Array.isArray(v)) return v.map((x) => (x && x.task ? `${(taskById(x.task) || { name: x.task }).name} (${x.type === 'after_final' ? 'after final' : 'after round 2 starts'})` : show(x))).join(', ') || '—';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// ---------------------------------------------------------------- assets and rows
export function openTask(id, { tab = 'details', part = null, adjust = null, about = null } = {}) {
  const task = taskById(id);
  if (!task) { toast('That item isn’t on the schedule any more.', { error: true }); return; }
  const d = drawer(task.name);
  current = { d, type: 'task', id };
  history.replaceState(null, '', `${location.pathname}#item=${encodeURIComponent(id)}`);
  const draw = (active) => {
    const t = taskById(id) || task;
    const cc = commentCount('task', id);
    render(d, html`<div class="dt-head">
<div><p class="eb">${KIND[t.kind] || t.kind} · ${personName(t.owner)}</p><h2 id="dt-title" tabindex="-1">${t.name}</h2>${statusPill(t)}</div>
<button type="button" class="btn icon" data-close aria-label="Close">${icon('x')}</button></div>
${tabsMarkup(active, cc.total)}<div id="panel" role="tabpanel" aria-labelledby="tab-${active}" class="dt-body"></div>`);
    $('[data-close]', d).addEventListener('click', () => d.close());
    wireTabs(d, (k) => draw(k));
    const panel = $('#panel', d);
    if (active === 'details') detailsInto(panel, t);
    else if (active === 'comments') renderThreads(panel, { type: 'task', id }, { part, onAdjust: (cid, c) => { draw('details'); editTask(panel, taskById(id), { resolve: cid, about: c }); } });
    else historyInto(panel, 'task', id);
    $('#dt-title', d).focus();
  };
  draw(adjust ? 'details' : tab);
  if (adjust) editTask($('#panel', d), task, { resolve: adjust, about });
  return d;
}

function statusPill(t) {
  const p = shownPlan().tasks[t.id];
  if (!p) return '';
  const tone = p.status === 'done' ? 'ok' : p.status === 'in_progress' ? 'info' : '';
  const slip = behind(t.id);
  return html`<p class="pills"><span class="pill ${tone}">${STATUS[p.status] || p.status}${p.current_phase ? ` · ${ROUND[p.current_phase]}` : ''}</span>
${slip ? html`<span class="pill">${wd(slip)} behind baseline (${fmt(state.data.settings.baseline.finals[t.id])})</span>` : ''}</p>`;
}

function detailsInto(panel, t) {
  const p = shownPlan().tasks[t.id] || {};
  const acts = state.data.actuals.filter((a) => a.task_id === t.id);
  const files = state.data.files.filter((f) => f.task_id === t.id);
  const dep = (t.depends_on || []).map((x) => html`<li><button type="button" class="link" data-goto="${x.task}">${(taskById(x.task) || { name: x.task }).name}</button> <span class="muted">${x.type === 'after_final' ? 'after its final' : 'once it reaches Round 2'}</span></li>`);
  const dependants = state.data.tasks.filter((o) => (o.depends_on || []).some((x) => x.task === t.id));
  const asset = t.kind === 'asset';
  const facts = [
    ['Owner', personName(t.owner)],
    asset ? ['Priority', t.priority != null ? `#${t.priority} in ${personName(t.owner)}’s queue` : '—'] : null,
    asset && t.effort ? ['Effort', `Round 1 ${t.effort.round1} · Round 2 ${t.effort.round2} · Final ${t.effort.final} designer-days`] : null,
    asset ? ['Earliest start', t.earliest_start ? fmtDay(t.earliest_start) : 'As soon as the queue allows'] : null,
    showRequested() ? ['Requested', t.requested_date ? fmtDay(t.requested_date) : '—'] : null,
    ['Planned final', p.final ? `${fmtDay(p.final)}${p.range_end ? ` (may run to ${fmtDay(p.range_end)})` : ''}` : p.end ? `Ends ${fmtDay(p.end)}` : '—'],
    showRequested() && t.requested_date && p.variance != null ? ['Requested vs planned', p.variance > 0 ? `${wd(p.variance)} after` : p.variance < 0 ? `${wd(p.variance)} before` : 'On the day'] : null,
    state.data.settings.baseline && state.data.settings.baseline.finals[t.id] ? ['Baseline final', fmtDay(state.data.settings.baseline.finals[t.id])] : null,
    t.review_every_days ? ['Review cadence', `Every ${t.review_every_days} working days`] : null,
    t.final_link ? ['Final file', raw(html`<a href="${t.final_link}" target="_blank" rel="noopener noreferrer">${shortLink(t.final_link)}</a>`)] : null,
  ].filter(Boolean);
  render(panel, html`
${t.note ? html`<p class="note-text">${t.note}</p>` : ''}
<dl class="facts">${facts.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>
${dep.length ? html`<h3 class="h3">Depends on</h3><ul class="plain">${dep}</ul>` : ''}
${dependants.length ? html`<h3 class="h3">Waiting on this</h3><ul class="plain">${dependants.map((o) => html`<li><button type="button" class="link" data-goto="${o.id}">${o.name}</button></li>`)}</ul>` : ''}
${asset ? pathMarkup(t, p, acts, files) : manualMarkup(t, p, acts, files)}
${moveLine(t)}
<div class="dt-actions">${isEditor() ? html`<button type="button" class="btn primary" data-edit>${icon('edit')} Edit</button>` : ''}
${canMove(t) ? html`<button type="button" class="btn" data-move>${icon('sliders')} Move…</button>` : ''}
<button type="button" class="btn" data-comment>${icon('chat')} Comment or ask</button></div>`);
  panel.onclick = (e) => onDetailClick(e, panel, t);
}
/** Can this item be moved at all (by someone)? Delivered items and onboarding can't; the Worker decides the rest. */
function canMove(t) {
  if (!['asset', 'manual', 'window', 'external'].includes(t.kind)) return false;
  return itemStates()[t.id] !== 'done';
}
/** Where it stands for moving, and any move request waiting for the owner. */
function moveLine(t) {
  const st = itemStates()[t.id];
  const reqs = (state.data.move_requests || []).filter((r) => r.task_id === t.id);
  const resume = t.resume_from ? html`<p class="small muted">Its remaining work starts no earlier than ${halfLabel({ date: t.resume_from, half: t.resume_half })} (moved on the timeline).</p>` : '';
  const half = t.earliest_start && t.earliest_start_half ? html`<p class="small muted">Its earliest start is the afternoon of ${fmtDay(t.earliest_start)}.</p>` : '';
  return html`${half}${resume}${st === 'in_progress' && canMove(t) ? html`<p class="small muted">In progress: ${isEditor() ? 'moving it asks you to confirm twice.' : 'a move goes to the owner for approval.'}</p>` : ''}
${reqs.map((r) => html`<div class="mv-req"><p><b>Move requested</b> by ${nameOf(r.by_email)}: ${r.summary}. Waits for the owner.</p>
<div class="row">${isEditor() ? html`<button type="button" class="btn sm primary" data-review="${r.id}">Review</button>` : ''}${r.by_email === state.me.email ? html`<button type="button" class="btn sm" data-withdraw-move="${r.id}">Withdraw</button>` : ''}</div></div>`)}`;
}
const shortLink = (u) => { try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + (x.pathname.length > 1 ? '/…' : ''); } catch { return u; } };

function actualLine(a, files) {
  const f = a.file_id && files.find((x) => x.id === a.file_id);
  const label = a.event === 'delivered' ? 'Delivered' : a.event === 'feedback_received' ? 'Feedback received' : a.event === 'feedback_late' ? 'Feedback late, expected' : 'Attached';
  return html`<li class="act ${a.status}">${a.status === 'proposed' ? html`<span class="pill warn">To confirm</span>` : ''}
<span>${label} ${a.event !== 'attachment' ? fmtDay(a.date) : ''} · ${nameOf(a.by_email)}</span>
${a.link ? html` · <a href="${a.link}" target="_blank" rel="noopener noreferrer">${shortLink(a.link)}</a>` : ''}
${f ? html` · <a href="/files/${f.id}" download>${f.name}</a>` : ''}${a.note ? html`<span class="muted"> · ${a.note}</span>` : ''}
${a.status === 'proposed' && isEditor() ? html`<span class="row"><button type="button" class="btn sm primary" data-confirm="${a.id}">Confirm</button><button type="button" class="btn sm" data-decline="${a.id}">Not yet</button></span>` : ''}
${a.status === 'confirmed' && isEditor() && a.event !== 'attachment' ? html`<button type="button" class="link sm" data-withdraw="${a.id}">Undo</button>` : ''}</li>`;
}

function pathMarkup(t, p, acts, files) {
  const steps = [
    ['round1', 'Round 1', p.rounds && p.rounds.round1.delivered, 'Planned delivery'],
    ['feedback1', 'Feedback 1', (p.feedback || [])[0], 'Feedback day'],
    ['round2', 'Round 2', p.rounds && p.rounds.round2.delivered, 'Planned delivery'],
    ['feedback2', 'Feedback 2', (p.feedback || [])[1], 'Feedback day'],
    ['final', 'Final', p.final, 'Planned final'],
  ];
  const phaseOf = (k) => (k.startsWith('feedback') ? `round${k.slice(-1)}` : k);
  const delivered = (ph) => acts.some((a) => a.phase === ph && a.event === 'delivered' && a.status === 'confirmed');
  const done = (k) => {
    if (k === 'final') return delivered('final');
    if (k.startsWith('round')) return delivered(k) || (t.in_progress && ['round1', 'round2', 'final'].indexOf(t.in_progress.current_phase) > ['round1', 'round2'].indexOf(k));
    const r = phaseOf(k);
    return acts.some((a) => a.phase === r && a.event === 'feedback_received' && a.status === 'confirmed') || (p.feedback || [])[Number(k.slice(-1)) - 1] < state.today && done(r);
  };
  const mine = canContribute(t);
  return html`<h3 class="h3">Path</h3><ol class="path">${steps.map(([k, label, date, what]) => {
    const ph = phaseOf(k);
    const here = acts.filter((a) => a.phase === ph && (k.startsWith('feedback') ? a.event.startsWith('feedback') : !a.event.startsWith('feedback')));
    const isDone = done(k);
    const late = k.startsWith('feedback') && (p.late_feedback || [])[Number(k.slice(-1)) - 1];
    return html`<li class="step-${k.startsWith('feedback') ? 'fb' : k} ${isDone ? 'is-done' : ''}">
<div class="p-dot" aria-hidden="true"></div><div class="p-main">
<div class="p-head"><b>${label}</b> <span class="muted">${date ? `${isDone ? '' : `${what} `}${fmtDay(date)}` : '—'}</span>${late ? html` <span class="pill">Came back later than planned</span>` : ''}${isDone ? html` <span class="pill ok">${k.startsWith('feedback') ? 'Back' : 'Delivered'}</span>` : ''}</div>
${here.length ? html`<ul class="acts">${here.map((a) => actualLine(a, files))}</ul>` : ''}
<div class="p-acts">
${!k.startsWith('feedback') && !isDone && isEditor() ? html`<button type="button" class="btn sm" data-deliver="${k}">Mark delivered</button>` : ''}
${!k.startsWith('feedback') && !isDone && mine ? html`<button type="button" class="btn sm" data-propose="${k}">I delivered this</button>` : ''}
${!k.startsWith('feedback') && (isEditor() || mine) ? html`<button type="button" class="link sm" data-attach="${k}">Add a file or link</button>` : ''}
${k.startsWith('feedback') && isEditor() && delivered(ph) && !acts.some((a) => a.phase === ph && a.event === 'feedback_received' && a.status === 'confirmed') ? html`<button type="button" class="btn sm" data-feedback="${ph}">Feedback received</button><button type="button" class="link sm" data-late="${ph}">Feedback is late</button>` : ''}
<button type="button" class="link sm" data-comment-part="${k}">Comment</button></div></div></li>`;
  })}</ol>`;
}

function manualMarkup(t, p, acts, files) {
  const segs = (p.segments || []).map((s) => html`<li>${({ r1: 'Round 1', r2: 'Round 2', fin: 'Final', ext: 'Waiting', win: 'Window', buf: 'Buffer', onb: 'Onboarding', done: 'Done' })[s.type] || s.type} · ${fmtDay(s.date)}${s.off ? ' (afternoon)' : ''} · ${s.len} ${s.len === 1 ? 'day' : 'days'}</li>`);
  return html`<h3 class="h3">${t.kind === 'window' ? 'Window' : 'Bars'}</h3><ul class="plain small">${segs}</ul>
${(p.feedback || []).length ? html`<p class="small"><b>Feedback days:</b> ${(p.feedback || []).map(fmtDay).join(', ')}</p>` : ''}
${acts.length ? html`<ul class="acts">${acts.map((a) => actualLine(a, files))}</ul>` : ''}
<div class="p-acts">${isEditor() && !acts.some((a) => a.phase === 'final' && a.event === 'delivered' && a.status === 'confirmed') ? html`<button type="button" class="btn sm" data-deliver="final">Mark delivered</button>` : ''}
${isEditor() || canContribute(t) ? html`<button type="button" class="link sm" data-attach="final">Add a file or link</button>` : ''}</div>`;
}

async function onDetailClick(e, panel, t) {
  const b = e.target.closest('button');
  if (!b) return;
  const d = panel.closest('dialog');
  try {
    if (b.dataset.goto) { d.close(); openTask(b.dataset.goto); return; }
    if (b.hasAttribute('data-edit')) return editTask(panel, t);
    if (b.hasAttribute('data-move')) { d.close(); movePicker(t.id); return; }
    if (b.dataset.review) { const req = (state.data.move_requests || []).find((x) => x.id === b.dataset.review); if (req) { d.close(); reviewRequest(req); } return; }
    if (b.dataset.withdrawMove) {
      if (!(await confirmDialog({ title: 'Withdraw this move request?', text: 'The owner won’t be asked any more. Nothing on the schedule changes.', ok: 'Withdraw' }))) return;
      await api(`moves/${b.dataset.withdrawMove}/withdraw`, { method: 'POST', body: {} });
      toast('Withdrawn.'); await loadSchedule(); detailsInto(panel, taskById(t.id)); return;
    }
    if (b.hasAttribute('data-comment')) return $('[data-tab=comments]', d).click();
    if (b.dataset.commentPart) { d.close(); openTask(t.id, { tab: 'comments', part: b.dataset.commentPart }); return; }
    if (b.dataset.deliver || b.dataset.propose) return actualForm(panel, t, { phase: b.dataset.deliver || b.dataset.propose, event: 'delivered', propose: !!b.dataset.propose });
    if (b.dataset.attach) return actualForm(panel, t, { phase: b.dataset.attach, event: 'attachment' });
    if (b.dataset.feedback) return actualForm(panel, t, { phase: b.dataset.feedback, event: 'feedback_received' });
    if (b.dataset.late) return actualForm(panel, t, { phase: b.dataset.late, event: 'feedback_late' });
    if (b.dataset.confirm || b.dataset.decline || b.dataset.withdraw) {
      const id = b.dataset.confirm || b.dataset.decline || b.dataset.withdraw;
      const action = b.dataset.confirm ? 'confirm' : b.dataset.decline ? 'decline' : 'withdraw';
      if (action === 'withdraw' && !(await confirmDialog({ title: 'Undo this update?', text: 'The plan goes back to what it was without it. It stays in History.', ok: 'Undo update' }))) return;
      const res = await api(`actuals/${id}/${action}`, { method: 'POST', body: {} });
      toast(action === 'decline' ? 'Sent back to the designer.' : movedText(res.moves));
      await loadSchedule();
      detailsInto(panel, taskById(t.id));
    }
  } catch (err) { fail(err); }
}

/** Mark delivered / feedback received / late / attach, with a file or a link. */
function actualForm(panel, t, { phase, event, propose = false }) {
  const finalPhase = phase === 'final';
  const title = event === 'delivered' ? (propose ? `Tell the owner ${ROUND[phase]} is delivered` : `${ROUND[phase]} delivered`) : event === 'feedback_received' ? `${ROUND[phase]} feedback received`
    : event === 'feedback_late' ? `${ROUND[phase]} feedback is late` : `Add a file or link to ${ROUND[phase]}`;
  const box = document.createElement('form');
  box.className = 'mini-form';
  box.noValidate = true;
  render(box, html`<h3 class="h3">${title}</h3>
${event !== 'attachment' ? html`<label class="lbl" for="af-date">${event === 'feedback_late' ? 'Now expected on' : 'Date'}</label><input class="input" type="date" id="af-date" name="date" value="${todayIso()}" required>` : ''}
${event === 'delivered' || event === 'attachment' ? html`<label class="lbl" for="af-link">Link <span class="muted">(Drive, Dropbox, Figma${finalPhase ? ', Highspot or the printer’s proof' : ''})</span></label>
<input class="input" type="url" id="af-link" name="link" placeholder="https://…">
<label class="lbl" for="af-file">Or a file <span class="muted">(up to 50 MB)</span></label><input class="input" type="file" id="af-file" name="file">` : ''}
<label class="lbl" for="af-note">Note <span class="muted">(optional)</span></label><input class="input" id="af-note" name="note" maxlength="600">
${propose ? html`<p class="muted small">The owner confirms it with one click; the schedule updates then.</p>` : event === 'feedback_late' ? html`<p class="muted small">Work on this asset resumes the working day after that date; everything after it moves by the same amount.</p>` : event !== 'attachment' ? html`<p class="muted small">The schedule recalculates from this date when you save.</p>` : ''}
<div class="row end"><button type="button" class="btn" data-cancel>Cancel</button><button type="submit" class="btn primary">${propose ? 'Send to the owner' : 'Save'}</button></div>`);
  const old = $('.mini-form', panel);
  if (old) old.remove();
  panel.prepend(box);
  $('input', box).focus();
  box.querySelector('[data-cancel]').addEventListener('click', () => box.remove());
  box.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(box);
    const btn = box.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      let file_id = null;
      const file = fd.get('file');
      if (file && file.size) {
        if (file.size > 50 * 1024 * 1024) throw new Error('Files can be up to 50 MB. Add a link instead.');
        btn.textContent = 'Uploading…';
        const up = await api(`tasks/${encodeURIComponent(t.id)}/files?name=${encodeURIComponent(file.name)}`, { method: 'POST', raw: file, headers: { 'content-type': file.type || 'application/octet-stream' } });
        file_id = up.id;
      }
      if (event === 'attachment' && !fd.get('link') && !file_id) throw new Error('Add a link or choose a file.');
      const res = await api(`tasks/${encodeURIComponent(t.id)}/actuals`, { method: 'POST', body: { phase, event, date: fd.get('date') || todayIso(), link: fd.get('link') || null, file_id, note: fd.get('note') || null } });
      toast(res.status === 'proposed' ? 'Sent. The owner will confirm it.' : event === 'attachment' ? 'Added.' : movedText(res.moves));
      await loadSchedule();
      detailsInto(panel, taskById(t.id));
    } catch (err) { fail(err); btn.disabled = false; btn.textContent = propose ? 'Send to the owner' : 'Save'; }
  });
}

// ---------------------------------------------------------------- edit with the ripple preview (Editor)
const val = (form, name) => { const el = form.elements[name]; return el ? el.value.trim() : undefined; };
const numOrNull = (v) => (v === '' || v == null ? null : Number(v));

function readPatch(form, t) {
  const patch = {};
  const put = (k, v) => { if (JSON.stringify(v ?? null) !== JSON.stringify(t[k] ?? null)) patch[k] = v; };
  put('name', val(form, 'name'));
  put('note', val(form, 'note'));
  if (form.elements.owner) put('owner', val(form, 'owner'));
  if (form.elements.requested_date) put('requested_date', val(form, 'requested_date') || null);
  if (t.kind === 'asset') {
    const eff = { round1: numOrNull(val(form, 'e1')) ?? 0, round2: numOrNull(val(form, 'e2')) ?? 0, final: numOrNull(val(form, 'ef')) ?? 0 };
    if (JSON.stringify(eff) !== JSON.stringify(t.effort)) patch.effort = eff;
    put('priority', numOrNull(val(form, 'priority')));
    put('earliest_start', val(form, 'earliest_start') || null);
    if ('earliest_start' in patch && patch.earliest_start === t.earliest_start) delete patch.earliest_start;
    if ('earliest_start' in patch) patch.earliest_start_half = 0;
    if (form.elements.resume_from) { put('resume_from', val(form, 'resume_from') || null); if ('resume_from' in patch) patch.resume_half = 0; }
    put('high_end_extra_days', numOrNull(val(form, 'extra')));
    const deps = $$('.dep-row', form).map((r) => ({ task: r.querySelector('select[name=dep_task]').value, type: r.querySelector('select[name=dep_type]').value })).filter((x) => x.task);
    if (JSON.stringify(deps) !== JSON.stringify(t.depends_on || [])) patch.depends_on = deps;
    put('final_link', val(form, 'final_link') || null);
  } else if (t.kind === 'onboarding') {
    const fixed = { start: val(form, 'fixed_start'), days: Number(val(form, 'fixed_days')) || 0 };
    if (JSON.stringify(fixed) !== JSON.stringify(t.fixed)) { patch.fixed_start = fixed.start; patch.fixed_days = fixed.days; }
  } else {
    put('label', val(form, 'label') || null);
    put('final', val(form, 'final') || null);
    const segs = $$('.seg-row', form).map((r) => ({ date: r.querySelector('[name=s_date]').value, off: Number(r.querySelector('[name=s_off]').value), len: Number(r.querySelector('[name=s_len]').value), type: r.querySelector('[name=s_type]').value })).filter((s) => s.date && s.len);
    if (JSON.stringify(segs) !== JSON.stringify(t.segments || [])) patch.segments = segs;
    const fb = val(form, 'feedback_days').split(/[\s,]+/).filter(Boolean).sort();
    if (JSON.stringify(fb) !== JSON.stringify(t.feedback_days || [])) patch.feedback_days = fb;
    put('review_every_days', numOrNull(val(form, 'review_every_days')));
  }
  return patch;
}
/** The engine's view of a patch (what the preview applies). */
function enginePatch(patch) {
  const p = { ...patch };
  if ('fixed_start' in p || 'fixed_days' in p) { p.fixed = { start: p.fixed_start, days: p.fixed_days }; delete p.fixed_start; delete p.fixed_days; }
  return p;
}

export function editTask(panel, t, { resolve = null, about = null } = {}) {
  const people = state.data.people;
  const assets = state.data.tasks.filter((x) => x.kind === 'asset' && x.id !== t.id);
  const SEG_TYPES = [['r1', 'Round 1'], ['r2', 'Round 2'], ['fin', 'Final'], ['ext', 'Waiting on others'], ['win', 'Target window'], ['buf', 'Buffer'], ['onb', 'Onboarding'], ['done', 'Done']];
  const depRow = (dp = {}) => html`<div class="dep-row row"><select class="input" name="dep_task" aria-label="Depends on"><option value="">Choose an asset…</option>${assets.map((a) => html`<option value="${a.id}" ${a.id === dp.task ? 'selected' : ''}>${a.name}</option>`)}</select>
<select class="input" name="dep_type" aria-label="When"><option value="after_final" ${dp.type !== 'after_round2_started' ? 'selected' : ''}>after its final</option><option value="after_round2_started" ${dp.type === 'after_round2_started' ? 'selected' : ''}>once it reaches Round 2</option></select>
<button type="button" class="btn icon sm" data-del-row aria-label="Remove dependency">${icon('x')}</button></div>`;
  const segRow = (s = { date: todayIso(), off: 0, len: 1, type: 'r1' }) => html`<div class="seg-row row"><input class="input" type="date" name="s_date" value="${s.date}" aria-label="Starts">
<select class="input" name="s_off" aria-label="Morning or afternoon"><option value="0" ${!s.off ? 'selected' : ''}>Morning</option><option value="0.5" ${s.off ? 'selected' : ''}>Afternoon</option></select>
<input class="input num" type="number" name="s_len" min="0.5" step="0.5" value="${s.len}" aria-label="Days">
<select class="input" name="s_type" aria-label="Kind of bar">${SEG_TYPES.map(([k, l]) => html`<option value="${k}" ${k === s.type ? 'selected' : ''}>${l}</option>`)}</select>
<button type="button" class="btn icon sm" data-del-row aria-label="Remove bar">${icon('x')}</button></div>`;
  const form = document.createElement('form');
  form.className = 'edit-form';
  form.noValidate = true;
  const scen = !!state.scenario;
  render(form, html`<h3 class="h3">${scen ? 'Try a change (what-if)' : 'Edit'}</h3>
${about ? html`<blockquote class="about"><b>${nameOf(about.author)} asked:</b> ${about.body}</blockquote>` : ''}
<div class="grid2">
<div class="full"><label class="lbl" for="ef-name">Name</label><input class="input" id="ef-name" name="name" value="${t.name}" required maxlength="160"></div>
<div class="full"><label class="lbl" for="ef-note">Note</label><input class="input" id="ef-note" name="note" value="${t.note}" maxlength="600"></div>
${t.kind !== 'onboarding' ? html`<div><label class="lbl" for="ef-owner">Owner</label><select class="input" id="ef-owner" name="owner">${people.map((p) => html`<option value="${p.id}" ${p.id === t.owner ? 'selected' : ''}>${p.name}</option>`)}${t.kind === 'external' ? html`<option value="external" ${t.owner === 'external' ? 'selected' : ''}>Outside the team</option>` : ''}</select></div>` : ''}
${showRequested() ? html`<div><label class="lbl" for="ef-req">Requested by</label><input class="input" type="date" id="ef-req" name="requested_date" value="${t.requested_date || ''}"></div>` : ''}
${t.kind === 'asset' ? html`
<fieldset class="full effort"><legend class="lbl">Effort (designer-days, half-day steps)</legend><div class="row">
<label>Round 1 <input class="input num" type="number" name="e1" min="0" step="0.5" value="${t.effort ? t.effort.round1 : 1}"></label>
<label>Round 2 <input class="input num" type="number" name="e2" min="0" step="0.5" value="${t.effort ? t.effort.round2 : 0.5}"></label>
<label>Final <input class="input num" type="number" name="ef" min="0" step="0.5" value="${t.effort ? t.effort.final : 0.5}"></label></div></fieldset>
<div><label class="lbl" for="ef-pri">Priority in the queue</label><input class="input num" type="number" id="ef-pri" name="priority" min="1" step="1" value="${t.priority ?? ''}"></div>
<div><label class="lbl" for="ef-es">Earliest start${t.earliest_start_half ? ' (afternoon)' : ''}</label><input class="input" type="date" id="ef-es" name="earliest_start" value="${t.earliest_start || ''}"></div>
${t.resume_from ? html`<div><label class="lbl" for="ef-rf">Remaining work starts no earlier than</label><input class="input" type="date" id="ef-rf" name="resume_from" value="${t.resume_from}"></div>` : ''}
<div><label class="lbl" for="ef-x">May run longer by (days)</label><input class="input num" type="number" id="ef-x" name="extra" min="0" step="0.5" value="${t.high_end_extra_days ?? ''}"></div>
<div><label class="lbl" for="ef-fl">Final file link (Highspot, print)</label><input class="input" type="url" id="ef-fl" name="final_link" value="${t.final_link || ''}" placeholder="https://…"></div>
<fieldset class="full"><legend class="lbl">Depends on</legend><div class="deps">${(t.depends_on || []).map(depRow)}</div><button type="button" class="link sm" data-add-dep>Add a dependency</button></fieldset>`
    : t.kind === 'onboarding' ? html`<div><label class="lbl" for="ef-fs">Starts</label><input class="input" type="date" id="ef-fs" name="fixed_start" value="${t.fixed ? t.fixed.start : ''}"></div>
<div><label class="lbl" for="ef-fd">Working days</label><input class="input num" type="number" id="ef-fd" name="fixed_days" min="0.5" step="0.5" value="${t.fixed ? t.fixed.days : 5}"></div>`
    : html`<div><label class="lbl" for="ef-label">Label after the bar</label><input class="input" id="ef-label" name="label" value="${t.label || ''}" maxlength="120"></div>
<div><label class="lbl" for="ef-final">Final (if it has one)</label><input class="input" type="date" id="ef-final" name="final" value="${t.final || ''}"></div>
<fieldset class="full"><legend class="lbl">Bars</legend><div class="segs">${(t.segments || []).map(segRow)}</div><button type="button" class="link sm" data-add-seg>Add a bar</button></fieldset>
<div class="full"><label class="lbl" for="ef-fb">Feedback days <span class="muted">(dates, comma-separated)</span></label><input class="input" id="ef-fb" name="feedback_days" value="${(t.feedback_days || []).join(', ')}"></div>
<div><label class="lbl" for="ef-cad">Reviews every (working days)</label><input class="input num" type="number" id="ef-cad" name="review_every_days" min="1" step="1" value="${t.review_every_days ?? ''}"></div>
<div class="end-self">${t.review_every_days ? html`<button type="button" class="link sm" data-cadence>Fill feedback days from the cadence</button>` : ''}</div>`}
</div>
<div class="ripple-box" aria-live="polite"></div>
<div class="row end sticky-foot">
${t.kind !== 'asset' && t.kind !== 'onboarding' && !scen ? html`<button type="button" class="link sm" data-convert>Make it auto-scheduled</button>` : ''}
<button type="button" class="btn" data-cancel>Cancel</button>
<button type="submit" class="btn primary">${scen ? 'Add to what-if' : resolve ? 'Save and resolve' : 'Save and recalculate'}</button></div>`);
  const old = $('.edit-form', panel);
  if (old) old.remove();
  panel.prepend(form);
  form.elements.name.focus();
  const ripple = $('.ripple-box', form);
  let timer = null;
  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const patch = readPatch(form, t);
      if (!Object.keys(patch).length) { render(ripple, ''); return; }
      try {
        const ops = [...(state.scenario ? state.scenario.ops : []), { type: 'task', id: t.id, patch: enginePatch(patch) }];
        const { moves } = preview(ops, shownPlan());
        render(ripple, rippleMarkup(moves));
      } catch { render(ripple, html`<p class="muted">Can’t preview this yet.</p>`); }
    }, 150);
  };
  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  form.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-cancel')) { form.remove(); return; }
    if (b.hasAttribute('data-del-row')) { b.parentElement.remove(); refresh(); }
    if (b.hasAttribute('data-add-dep')) { const holder = $('.deps', form); holder.insertAdjacentHTML('beforeend', String(depRow())); refresh(); }
    if (b.hasAttribute('data-add-seg')) { const holder = $('.segs', form); holder.insertAdjacentHTML('beforeend', String(segRow())); refresh(); }
    if (b.hasAttribute('data-cadence')) {
      const n = Number(val(form, 'review_every_days')) || t.review_every_days;
      const segs = $$('.seg-row', form).map((r) => r.querySelector('[name=s_date]').value).filter(Boolean).sort();
      const from = segs[0] || todayIso();
      const to = val(form, 'final') || segs[segs.length - 1] || from;
      const list = [];
      for (let i = state.cal.at(from) + n; state.cal.days[i] && state.cal.days[i] <= to; i += n) list.push(state.cal.days[i]);
      form.elements.feedback_days.value = list.join(', ');
      refresh();
    }
    if (b.hasAttribute('data-convert')) convert(t, panel);
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const patch = readPatch(form, t);
    if (!Object.keys(patch).length) { toast('Nothing changed.'); return; }
    if (state.scenario) {
      state.scenario.ops.push({ type: 'task', id: t.id, patch: enginePatch(patch), label: `${t.name}: ${Object.keys(patch).join(', ')}` });
      changed('scenario');
      toast('Added to the what-if. Nothing is saved.');
      form.remove();
      return;
    }
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const res = await api(`tasks/${encodeURIComponent(t.id)}`, { method: 'PATCH', body: { ...patch, resolve_comment: resolve } });
      toast(`${movedText(res.moves)}${res.resolved ? ' The question is resolved.' : ''}`);
      await loadSchedule();
      form.remove();
      detailsInto(panel, taskById(t.id));
    } catch (err) { fail(err); btn.disabled = false; }
  });
}

async function convert(t, panel) {
  if (!(await confirmDialog({ title: 'Make it auto-scheduled?', text: `“${t.name}” becomes an asset in ${personName(t.owner)}’s queue. Its effort comes from its bars, and the engine places it from now on.`, ok: 'Make it auto-scheduled' }))) return;
  try {
    const res = await api(`tasks/${encodeURIComponent(t.id)}`, { method: 'PATCH', body: { kind: 'asset' } });
    toast(movedText(res.moves));
    await loadSchedule();
    detailsInto(panel, taskById(t.id));
  } catch (e) { fail(e); }
}

// ---------------------------------------------------------------- key dates, V2 phases, open items
function simpleDrawer({ type, id, eyebrow, title, facts, editFields, save, note }) {
  const d = drawer(title);
  current = { d, type, id };
  const draw = (active) => {
    const cc = commentCount(type, id);
    render(d, html`<div class="dt-head"><div><p class="eb">${eyebrow}</p><h2 id="dt-title" tabindex="-1">${title}</h2></div>
<button type="button" class="btn icon" data-close aria-label="Close">${icon('x')}</button></div>${tabsMarkup(active, cc.total)}<div id="panel" role="tabpanel" class="dt-body"></div>`);
    $('[data-close]', d).addEventListener('click', () => d.close());
    wireTabs(d, draw);
    const panel = $('#panel', d);
    if (active === 'details') {
      render(panel, html`${note ? html`<p class="note-text">${note}</p>` : ''}<dl class="facts">${facts.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>
<div class="dt-actions">${isEditor() && editFields ? html`<button type="button" class="btn primary" data-edit>${icon('edit')} Edit</button>` : ''}<button type="button" class="btn" data-comment>${icon('chat')} Comment or ask</button></div>`);
      panel.onclick = (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.hasAttribute('data-comment')) draw('comments');
        if (b.hasAttribute('data-edit')) simpleEdit(panel, editFields, save, null);
      };
    } else if (active === 'comments') {
      renderThreads(panel, { type, id }, { parts: false, onAdjust: editFields ? (cid) => { draw('details'); simpleEdit($('#panel', d), editFields, save, cid); } : null });
    } else historyInto(panel, type, id);
    $('#dt-title', d).focus();
  };
  draw('details');
}
function simpleEdit(panel, fields, save, resolve) {
  const form = document.createElement('form');
  form.className = 'edit-form';
  form.noValidate = true;
  render(form, html`<h3 class="h3">Edit</h3><div class="grid2">${fields.map((f) => html`<div class="${f.full ? 'full' : ''}"><label class="lbl" for="sf-${f.name}">${f.label}</label>
${f.type === 'checkbox' ? html`<input type="checkbox" id="sf-${f.name}" name="${f.name}" ${f.value ? 'checked' : ''}>` : f.type === 'textarea' ? html`<textarea class="input" id="sf-${f.name}" name="${f.name}" rows="3">${f.value || ''}</textarea>`
    : html`<input class="input${f.type === 'number' ? ' num' : ''}" type="${f.type || 'text'}" id="sf-${f.name}" name="${f.name}" value="${f.value ?? ''}">`}</div>`)}</div>
<div class="row end"><button type="button" class="btn" data-cancel>Cancel</button><button type="submit" class="btn primary">${resolve ? 'Save and resolve' : 'Save'}</button></div>`);
  panel.prepend(form);
  form.querySelector('input,textarea').focus();
  form.querySelector('[data-cancel]').addEventListener('click', () => form.remove());
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {};
    for (const f of fields) body[f.name] = f.type === 'checkbox' ? form.elements[f.name].checked : form.elements[f.name].value.trim() || null;
    try { await save({ ...body, resolve_comment: resolve }); form.remove(); } catch (err) { fail(err); }
  });
}

export function openMilestone(id) {
  const m = state.data.milestones.find((x) => x.id === id);
  if (!m) return;
  simpleDrawer({
    type: 'milestone', id, eyebrow: 'Key date', title: m.name,
    facts: [['Date', m.end ? `${fmtDay(m.date)} – ${fmtDay(m.end)}` : fmtDay(m.date)], ['Kind', m.soft ? 'An estimate (dashed line)' : 'A fixed date']],
    editFields: [{ name: 'name', label: 'Name', value: m.name, full: true }, { name: 'date', label: 'Date', type: 'date', value: m.date }, { name: 'end', label: 'Ends (optional)', type: 'date', value: m.end }, { name: 'soft', label: 'It’s an estimate', type: 'checkbox', value: m.soft }],
    save: async (b) => { await api(`milestones/${id}`, { method: 'PATCH', body: b }); toast('Saved.'); await loadSchedule(); current && current.d.close(); openMilestone(id); },
  });
}
export function openV2(id) {
  const p = state.data.v2.find((x) => x.id === id);
  if (!p) return;
  simpleDrawer({
    type: 'v2', id, eyebrow: 'Website V2 · proposed', title: p.phase, note: p.note,
    facts: [['Owner', p.owner === 'vp' ? personName('vp') : p.owner || '—'], ['Dates', p.date && !p.start ? fmtDay(p.date) : `${fmtDay(p.start)} – ${fmtDay(p.end)}`], ...(p.high_end ? [['May run to', fmtDay(p.high_end)]] : []), ['Review days', p.reviews ? 'Two one-day reviews before it ends' : '—']],
    editFields: [{ name: 'phase', label: 'Phase', value: p.phase, full: true }, { name: 'owner', label: 'Owner', value: p.owner }, { name: 'reviews', label: 'Review days', type: 'number', value: p.reviews },
      { name: 'start', label: 'Start', type: 'date', value: p.start }, { name: 'end', label: 'End', type: 'date', value: p.end }, { name: 'high_end', label: 'May run to', type: 'date', value: p.high_end },
      { name: 'date', label: 'Date (launch)', type: 'date', value: p.date }, { name: 'note', label: 'Note', value: p.note, full: true }],
    save: async (b) => { await api(`v2/${id}`, { method: 'PATCH', body: b }); toast('Saved.'); await loadSchedule(); current && current.d.close(); openV2(id); },
  });
}
