// The app's views besides the timeline: Today, Requested vs planned, Website V2, Questions (the owner's inbox),
// History, Members and Settings. And the lane reorder with its ripple preview.
import {
  $, $$, ago, api, avatar, changed, confirmDialog, dialog, fail, fmt, fmtDay, fmtLong, html, icon, isEditor, loadSchedule, nameOf,
  offRuns, parseDateList, personName, raw, render, ROUND, shownPlan, state, STATUS, taskById, toast, wd,
} from './core.js';
import { reviewRequest } from './drag.js';
import { historyItem, openTask, openV2 } from './detail.js';
import { movedText, preview, rippleMarkup } from './ripple.js';
import { legend, linkFrames, v2Markup } from './timeline.js';

const pageHead = (eyebrow, title, intro) => html`<header class="page-head"><p class="eb">${eyebrow}</p><h1 id="page-title" tabindex="-1">${title}</h1>${intro ? html`<p class="lede">${intro}</p>` : ''}</header>`;

// ---------------------------------------------------------------- Today
// Per person: what they work on in the morning and the afternoon (the engine's half-day allocation), what is due or
// delivered that day, and which assets are in feedback (calendar time, no designer time). Waiting on others is
// secondary. Weekends and office closures say so.
const SEG_PHASE = { r1: 'Round 1', r2: 'Round 2', fin: 'Final', onb: 'Onboarding', buf: 'Buffer day' };
export function todayView(main, date = state.today) {
  const plan = shownPlan();
  const data = state.data;
  const cal = state.cal;
  const working = cal.isWorking(date);
  const holiday = (data.settings.holidays || []).includes(date);
  const wd0 = new Date(`${date}T12:00:00Z`).getUTCDay();
  const day = cal.at(date);
  // Which segments cover a half-day (slot) of this date: segments run on working days from their start.
  const covers = (seg, half) => {
    const start = cal.at(seg.date) * 2 + Math.round(seg.off * 2);
    const slot = day * 2 + half;
    return working && slot >= start && slot < start + Math.round(seg.len * 2);
  };
  const lanes = data.people.map((p) => ({ id: p.id, name: p.name, role: p.role_label, start: p.start, estimate: p.start_is_estimate, away: (p.time_off || []).includes(date) }));
  const card = (lane) => {
    // In the timeline's group order (sections by sort), then each task's own order.
    const rank = new Map(data.sections.map((x, i) => [x.key, i]));
    const mine = data.tasks.map((t, i) => [t, i]).filter(([t]) => t.owner === lane.id).sort((a, b) => ((rank.get(a[0].section) ?? 1e6) - (rank.get(b[0].section) ?? 1e6)) || a[1] - b[1]).map(([t]) => t);
    const halves = [[], []];
    const due = []; const delivered = []; const feedback = []; const waiting = [];
    for (const t of mine) {
      const p = plan.tasks[t.id];
      if (!p) continue;
      for (const seg of p.segments || []) {
        for (const h of [0, 1]) if (SEG_PHASE[seg.type] && covers(seg, h)) halves[h].push(html`<button type="button" class="link" data-open="${t.id}">${t.name}</button><span class="muted">, ${SEG_PHASE[seg.type]}</span>`);
        if (seg.type === 'ext' && (covers(seg, 0) || covers(seg, 1))) waiting.push(t);
      }
      if (t.kind === 'asset' && p.status !== 'done') {
        for (const r of ['round1', 'round2']) if (p.rounds[r].delivered === date) due.push({ t, what: `${ROUND[r]} goes to feedback` });
        if (p.final === date) due.push({ t, what: 'Final delivered' });
      } else if (t.kind !== 'window' && p.final === date) due.push({ t, what: 'Final' });
      (p.feedback || []).forEach((f, i) => { if (f === date) feedback.push({ t, what: `feedback ${i + 1}` }); });
      for (const a of data.actuals.filter((x) => x.task_id === t.id && x.date === date && x.status === 'confirmed' && x.event === 'delivered')) delivered.push({ t, what: `${ROUND[a.phase]} delivered` });
    }
    const same = halves[0].length && halves[0].map(String).join() === halves[1].map(String).join();
    const list = (items) => html`${items.map((x, i) => html`${i ? html`<br>` : ''}${x}`)}`;
    const item = (x) => html`<li><button type="button" class="link" data-open="${x.t.id}">${x.t.name}</button> <span class="muted">${x.what}</span></li>`;
    return html`<section class="card today-card" aria-labelledby="tc-${lane.id}"><h2 class="h2" id="tc-${lane.id}">${lane.name}</h2><p class="muted small">${lane.role}</p>
${!working ? html`<p class="muted">${holiday ? 'Office closed.' : 'Not a working day.'}</p>` : lane.away ? html`<p class="muted">Away (time off).</p>` : lane.start && date < lane.start ? html`<p class="muted">Not started yet: starts ${fmtDay(lane.start)}${lane.estimate ? ' (estimate)' : ''}.</p>` : html`
<dl class="halves">${same ? html`<div><dt>All day</dt><dd>${list(halves[0])}</dd></div>`
    : html`<div><dt>Morning</dt><dd>${halves[0].length ? list(halves[0]) : html`<span class="muted">Nothing scheduled</span>`}</dd></div><div><dt>Afternoon</dt><dd>${halves[1].length ? list(halves[1]) : html`<span class="muted">Nothing scheduled</span>`}</dd></div>`}</dl>
${delivered.length || due.length ? html`<h3 class="h3">Due or delivered today</h3><ul class="plain">${[...delivered, ...due].map(item)}</ul>` : ''}
${feedback.length ? html`<h3 class="h3">In feedback (no designer time)</h3><ul class="plain">${feedback.map(item)}</ul>` : ''}
${waiting.length ? html`<p class="muted small secondary">Waiting on others: ${waiting.map((t, i) => html`${i ? ', ' : ''}<button type="button" class="link sm" data-open="${t.id}">${t.name}</button>`)}</p>` : ''}`}</section>`;
  };
  const ext = data.tasks.filter((t) => t.kind === 'external' && t.owner === 'external' && (plan.tasks[t.id] && (plan.tasks[t.id].segments || []).some((g) => covers(g, 0) || covers(g, 1))));
  const prevDay = cal.days[cal.at(date, { before: true }) - (cal.isWorking(date) ? 1 : 0)];
  const nextDay = cal.days[cal.at(date) + (cal.isWorking(date) ? 1 : 0)];
  render(main, html`${pageHead('Today', fmtLong(date), working ? 'What each person works on, by half-day, as planned.' : holiday ? 'Office closed.' : 'Not a working day.')}
<div class="toolbar" role="group" aria-label="Day"><button type="button" class="btn sm icon" data-go="${prevDay}" aria-label="Previous working day">${icon('left')}</button>
<label class="sr-only" for="today-date">Date</label><input class="input" type="date" id="today-date" value="${date}">
<button type="button" class="btn sm icon" data-go="${nextDay}" aria-label="Next working day">${icon('right')}</button>
${date !== state.today ? html`<button type="button" class="link" data-go="${state.today}">Back to today</button>` : ''}</div>
<div class="cards">${lanes.map(card)}</div>
${working && ext.length ? html`<p class="muted small secondary">Waiting on others (printers, translation): ${ext.map((t, i) => html`${i ? ', ' : ''}<button type="button" class="link sm" data-open="${t.id}">${t.name}</button>`)}</p>` : ''}`);
  const go = (d) => { history.replaceState(null, '', d === state.today ? '/today' : `/today?date=${d}`); todayView(main, d); };
  $('#today-date', main).addEventListener('change', (e) => go(e.target.value || state.today));
  main.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.open) openTask(b.dataset.open);
    if (b.dataset.go) go(b.dataset.go);
  };
}

// ---------------------------------------------------------------- Requested vs planned
export function tableView(main, { all = false, sort = 'variance' } = {}) {
  const plan = shownPlan();
  const rows = state.data.tasks.map((t) => ({ t, p: plan.tasks[t.id] || {} })).filter((x) => all || x.t.requested_date);
  const key = { variance: (x) => -(x.p.variance ?? -999), name: (x) => x.t.name.toLowerCase(), final: (x) => x.p.final || 'z', owner: (x) => personName(x.t.owner) };
  rows.sort((a, b) => (key[sort](a) < key[sort](b) ? -1 : key[sort](a) > key[sort](b) ? 1 : 0));
  render(main, html`${pageHead('Requested vs planned', 'Requested vs planned', 'Only you see this page. Variance is in working days between the date asked for and the planned final.')}
<div class="toolbar"><label class="check"><input type="checkbox" id="tv-all" ${all ? 'checked' : ''}> Show items without a requested date</label>
<label class="lbl inline" for="tv-sort">Sort by</label><select class="input" id="tv-sort">${[['variance', 'Most late first'], ['final', 'Planned final'], ['owner', 'Owner'], ['name', 'Name']].map(([k, l]) => html`<option value="${k}" ${k === sort ? 'selected' : ''}>${l}</option>`)}</select></div>
<div class="table-wrap" tabindex="0" role="region" aria-label="Requested vs planned"><table class="tbl">
<thead><tr><th scope="col">Item</th><th scope="col">Owner</th><th scope="col">Requested</th><th scope="col">Planned final</th><th scope="col" class="num">Variance</th><th scope="col">Status</th></tr></thead>
<tbody>${rows.map(({ t, p }) => html`<tr><th scope="row"><button type="button" class="link" data-open="${t.id}">${t.name}</button></th><td>${personName(t.owner)}</td>
<td>${t.requested_date ? fmtDay(t.requested_date) : '—'}</td><td>${p.final ? fmtDay(p.final) : p.end ? fmtDay(p.end) : '—'}${p.range_end ? html`<span class="muted"> to ${fmt(p.range_end)}</span>` : ''}</td>
<td class="num">${p.variance == null ? '—' : p.variance > 0 ? `+${p.variance}` : p.variance < 0 ? `−${Math.abs(p.variance)}` : '0'}</td>
<td>${STATUS[p.status] || '—'}</td></tr>`)}</tbody></table></div>`);
  $('#tv-all', main).addEventListener('change', (e) => tableView(main, { all: e.target.checked, sort }));
  $('#tv-sort', main).addEventListener('change', (e) => tableView(main, { all, sort: e.target.value }));
  main.onclick = (e) => { const b = e.target.closest('[data-open]'); if (b) openTask(b.dataset.open); };
}

// ---------------------------------------------------------------- Website V2
export function v2View(main) {
  const launch = state.data.v2.find((p) => p.date && !p.start);
  const first = state.data.v2.find((p) => p.start);
  render(main, html`${pageHead('Website V2 · proposed', launch ? `A full redesign, live ${fmtDay(launch.date)}` : 'Website V2', first && launch ? `From the brief on ${fmtDay(first.start)} to launch on ${fmtDay(launch.date)}. Every phase ends with two one-day review rounds.` : '')}
<ul class="other v2-key" aria-label="Key"><li><i class="sw s-vp"></i>VP of Brand</li><li><i class="sw s-r1"></i>Partner work</li><li><i class="sw s-r2"></i>In-house content</li><li><i class="sw s-ext"></i>Waiting on partners</li><li><i class="sw s-fb"></i>Review day, 1 day each</li><li><i class="sw s-rng"></i>May run this long</li></ul>
${v2Markup()}`);
  linkFrames(main);
  main.onclick = (e) => { const b = e.target.closest('[data-open-v2]'); if (b) openV2(b.dataset.openV2); };
}

// ---------------------------------------------------------------- Questions: the owner's inbox
export async function questionsView(main) {
  render(main, html`${pageHead('Questions', 'Open questions', 'Move requests waiting for the owner, and every unresolved comment and question on the schedule. Answer, adjust the item, or resolve.')}<p class="muted">Loading…</p>`);
  let q; let inbox;
  try { [q, inbox] = await Promise.all([api('questions'), api('inbox'), loadSchedule()]); } catch (e) { fail(e); return; }
  const targetLabel = (c) => ({ task: '', milestone: 'Key date · ', v2: 'Website V2 · ' })[c.target_type] || '';
  const unread = inbox.items.filter((n) => !n.read_at);
  render(main, html`${pageHead('Questions', 'Open questions', 'Move requests waiting for the owner, and every unresolved comment and question on the schedule. Answer, adjust the item, or resolve.')}
${movesSection()}
<section aria-labelledby="q-threads"><h2 class="h2" id="q-threads">Unresolved comments <span class="count">${q.threads.length}</span></h2>
${q.threads.length ? html`<ul class="threads">${q.threads.map((c) => html`<li class="q-card">${avatar(c.author)}<div class="q-main">
<p class="q-meta"><b>${nameOf(c.author)}</b> on <button type="button" class="link" data-q="${c.id}" data-type="${c.target_type}" data-id="${c.target_id}" data-part="${c.part || ''}">${targetLabel(c)}${c.target_name || 'an item'}${c.part ? ` · ${({ round1: 'Round 1', feedback1: 'Feedback 1', round2: 'Round 2', feedback2: 'Feedback 2', final: 'Final' })[c.part]}` : ''}</button> <span class="muted">${ago(c.created_at)}${c.replies ? ` · ${c.replies} ${c.replies === 1 ? 'reply' : 'replies'}` : ''}</span></p>
<p class="q-body">${c.body}</p>
<div class="row">${isEditor() && c.target_type === 'task' ? html`<button type="button" class="btn sm primary" data-adjust="${c.id}" data-id="${c.target_id}">Adjust this item</button>` : ''}
<button type="button" class="btn sm" data-q="${c.id}" data-type="${c.target_type}" data-id="${c.target_id}" data-part="${c.part || ''}">Reply</button>
${c.can_resolve ? html`<button type="button" class="btn sm" data-resolve="${c.id}">Resolve</button>` : ''}</div></div></li>`)}</ul>` : html`<div class="empty"><h3>No open questions</h3><p>Questions people ask on the schedule show up here.</p></div>`}</section>
<section aria-labelledby="q-inbox"><h2 class="h2" id="q-inbox">For you <span class="count">${unread.length}</span></h2>
${unread.length ? html`<button type="button" class="link sm" data-read-all>Mark all as read</button>` : ''}
${inbox.items.length ? html`<ul class="inbox">${inbox.items.slice(0, 40).map((n) => html`<li class="${n.read_at ? 'read' : 'unread'}"><span class="dot" aria-hidden="true"></span><div><p>${n.text}</p><p class="muted small">${ago(n.created_at)}${n.target_type === 'task' ? html` · <button type="button" class="link sm" data-n-open="${n.target_id}" data-n="${n.id}" data-kind="${n.kind}">Open</button>` : ''}</p></div></li>`)}</ul>` : html`<p class="muted">Nothing yet. Mentions, replies and updates for you land here.</p>`}</section>`);
  main.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.review) { const req = (state.data.move_requests || []).find((x) => x.id === b.dataset.review); if (req) reviewRequest(req, { onDone: () => questionsView(main) }); else toast('That request was already decided.'); }
      else if (b.dataset.withdrawMove) { await api(`moves/${b.dataset.withdrawMove}/withdraw`, { method: 'POST', body: {} }); toast('Withdrawn.'); await loadSchedule(); questionsView(main); }
      else if (b.dataset.adjust) openTask(b.dataset.id, { adjust: b.dataset.adjust, about: q.threads.find((c) => c.id === b.dataset.adjust) });
      else if (b.dataset.q) {
        if (b.dataset.type === 'task') openTask(b.dataset.id, { tab: 'comments', part: b.dataset.part || null });
        else if (b.dataset.type === 'v2') openV2(b.dataset.id);
        else { const { openMilestone } = await import('./detail.js'); openMilestone(b.dataset.id); }
      } else if (b.dataset.resolve) { await api(`comments/${b.dataset.resolve}/resolve`, { method: 'POST', body: {} }); toast('Resolved.'); questionsView(main); }
      else if (b.hasAttribute('data-read-all')) { await api('inbox/read', { method: 'POST', body: {} }); state.me.unread = 0; changed('inbox'); questionsView(main); }
      else if (b.dataset.nOpen) { await api('inbox/read', { method: 'POST', body: { ids: [Number(b.dataset.n)] } }); openTask(b.dataset.nOpen, { tab: /^move|moved/.test(b.dataset.kind || '') ? 'details' : 'comments' }); }
    } catch (err) { fail(err); }
  };
  if (unread.length) { state.me.unread = unread.length; changed('inbox'); }
  if (location.hash === '#moves') { const el = $('#moves', main); if (el) el.scrollIntoView({ block: 'start' }); }
}

/** Move requests (owner, 12 Dec 2026): the owner decides; whoever asked can withdraw. */
function movesSection() {
  const reqs = (state.data.move_requests || []).filter((r) => isEditor() || r.by_email === state.me.email);
  if (!reqs.length && !isEditor()) return '';
  return html`<section aria-labelledby="q-moves" id="moves"><h2 class="h2" id="q-moves">Move requests <span class="count">${reqs.length}</span></h2>
${reqs.length ? html`<ul class="threads">${reqs.map((r) => html`<li class="q-card mv-card">${avatar(r.by_email)}<div class="q-main">
<p class="q-meta"><b>${nameOf(r.by_email)}</b> asks to move <button type="button" class="link" data-n-open="${r.task_id}" data-kind="move">${(taskById(r.task_id) || { name: r.task_id }).name}</button> <span class="muted">${ago(r.at)} · in progress</span></p>
<p class="q-body">${r.summary}. ${r.preview.filter((m) => m.field === 'final').length} final ${r.preview.filter((m) => m.field === 'final').length === 1 ? 'date' : 'dates'} would have moved when asked.</p>
<div class="row">${isEditor() ? html`<button type="button" class="btn sm primary" data-review="${r.id}">Review: approve or decline</button>` : ''}${r.by_email === state.me.email ? html`<button type="button" class="btn sm" data-withdraw-move="${r.id}">Withdraw</button>` : ''}</div></div></li>`)}</ul>`
    : html`<p class="muted">None. When someone moves an item that is in progress, the request waits here for you.</p>`}</section>`;
}

// ---------------------------------------------------------------- History
export async function historyView(main) {
  render(main, html`${pageHead('History', 'Every change', 'Who changed what, when, and which dates it moved.')}<p class="muted">Loading…</p>`);
  try {
    const { items } = await api('history?limit=200');
    render(main, html`${pageHead('History', 'Every change', 'Who changed what, when, and which dates it moved.')}
${items.length ? html`<ol class="hist big">${items.map((h) => html`${historyItem(h)}`)}</ol>` : html`<div class="empty"><h3>No changes yet</h3></div>`}`);
    $$('.h-item', main).forEach((li) => {
      const h = items.find((x) => `h-${x.id}` === li.id);
      if (h && h.target_type === 'task' && taskById(h.target_id)) {
        const p = li.querySelector('p');
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'link sm'; b.textContent = 'Open item'; b.dataset.open = h.target_id;
        p.append(' ', b);
      }
    });
    main.onclick = (e) => { const b = e.target.closest('[data-open]'); if (b) openTask(b.dataset.open); };
    if (location.hash.startsWith('#h-')) { const el = $(location.hash, main); if (el) { el.classList.add('target'); el.scrollIntoView({ block: 'center' }); } }
  } catch (e) { fail(e); }
}

// ---------------------------------------------------------------- Members (Editor)
export async function membersView(main) {
  render(main, html`${pageHead('Members', 'Who can open the schedule', '')}<p class="muted">Loading…</p>`);
  let d;
  try { d = await api('members'); } catch (e) { fail(e); return; }
  const lanes = state.data.people;
  const transport = { resend: 'email through Resend', cloudflare: 'email through Cloudflare Email Routing, verified addresses only', outbox: 'staging keeps emails in the Outbox', off: 'not set up yet' }[d.email_transport];
  const role = (m) => (m.owner ? 'Editor (owner)' : m.role === 'contributor' ? `Contributor · ${personName(m.lane)}’s lane` : m.role === 'editor' ? 'Editor (staging)' : 'Viewer');
  render(main, html`${pageHead('Members', 'Who can open the schedule', 'Only these people can open it. Everyone can comment; contributors can also send deliveries on their own lane for you to confirm. Only you change the schedule.')}
<div class="table-wrap" tabindex="0" role="region" aria-label="Members"><table class="tbl members">
<thead><tr><th scope="col">Person</th><th scope="col">Access</th><th scope="col">Signs in with</th><th scope="col">Last seen</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
<tbody>${d.members.map((m) => html`<tr class="${m.removed_at ? 'removed' : ''}"><th scope="row">${avatar(m.email, 'sm')} <span><b>${m.name || nameOf(m.email)}</b><br><span class="muted small">${m.email}</span></span></th>
<td>${m.removed_at ? 'Removed' : role(m)}</td><td>${m.kind === 'guest' ? 'Their email address (guest)' : 'Yondr Google account'}</td><td>${m.last_seen_at ? ago(m.last_seen_at) : 'Never'}</td>
<td class="row end">${m.owner ? html`<span class="muted small">From OWNER_EMAILS</span>` : m.removed_at ? html`<button type="button" class="btn sm" data-restore="${m.email}">Restore</button>`
    : html`<button type="button" class="btn sm" data-edit-m="${m.email}">Change</button><button type="button" class="btn sm danger" data-remove="${m.email}">Remove</button>`}</td></tr>`)}</tbody></table></div>
<section aria-labelledby="m-add" class="card"><h2 class="h2" id="m-add">Give someone access</h2>
<form id="add-member" class="grid2" novalidate><div><label class="lbl" for="am-email">Email</label><input class="input" id="am-email" name="email" type="email" required data-people data-people-external autocomplete="off"></div>
<div><label class="lbl" for="am-name">Name</label><input class="input" id="am-name" name="name" maxlength="80"></div>
<div><label class="lbl" for="am-role">Access</label><select class="input" id="am-role" name="role"><option value="viewer">Viewer: sees everything, comments</option><option value="contributor">Contributor: also sends deliveries on their lane</option></select></div>
<div><label class="lbl" for="am-lane">Their lane</label><select class="input" id="am-lane" name="lane"><option value="">—</option>${lanes.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select></div>
<p class="full muted small">Yondr staff sign in with their Google account. People outside Yondr (a personal Gmail, say) are guests: they type their email address at ${location.origin}/signin.</p>
<div class="full row end"><button type="submit" class="btn primary">Give access</button></div></form></section>
<section aria-labelledby="m-email" class="card"><h2 class="h2" id="m-email">Guest sign-in</h2>
<p>Guests sign in at <b>${location.origin}/signin</b> by typing their email address${d.email_confirmation ? html`, then opening the link we email them (email: ${transport})` : ''}. Yondr addresses always use Google.</p>
${d.email_confirmation ? '' : html`<p class="alert warn">${icon('alert')}<span><b>Your choice:</b> there’s no email check, so anyone who knows a guest’s email address can view and comment as them (never edit). Each guest sign-in is in History and in your Inbox; sign out a device or remove the guest here.</span></p>`}
<p class="muted small">A guest’s browser stays signed in while they use it; it signs out after ${d.idle_days} days without a visit, or when you sign it out below.</p>
<label class="check"><input type="checkbox" id="m-confirm" ${d.email_confirmation ? 'checked' : ''}> Ask guests to confirm their email with a one-time link (needs email sending; ${transport})</label></section>
<section aria-labelledby="m-devices"><h2 class="h2" id="m-devices">Guest devices</h2>
${d.devices.length ? html`<ul class="plain devices">${d.devices.map((x) => html`<li class="${x.active ? '' : 'muted'}"><b>${nameOf(x.email)}</b> · ${x.device || 'a browser'} · signed in ${ago(x.created_at)}${x.last_seen_at ? `, last seen ${ago(x.last_seen_at)}` : ''}${x.active ? html` <button type="button" class="btn sm danger" data-revoke="${x.id}">Sign out this device</button>` : html` · ${x.revoked_at ? 'signed out' : 'expired'}`}</li>`)}</ul>` : html`<p class="muted">No guest has signed in yet.</p>`}
</section>`);
  $('#m-confirm', main).addEventListener('change', async (e) => {
    try {
      if (e.target.checked && d.email_transport === 'off' && !(await confirmDialog({ title: 'No email sending yet', text: 'Guests won’t receive a link until an email service is set up, so they can’t sign in. Turn it on anyway?', ok: 'Turn on' }))) { e.target.checked = false; return; }
      await api('settings', { method: 'PATCH', body: { guest_email_confirmation: e.target.checked } });
      toast(e.target.checked ? 'Guests now confirm their email.' : 'Guests sign in with their email address.'); membersView(main);
    } catch (err) { fail(err); }
  });
  const form = $('#add-member', main);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    try { const r = await api('members', { method: 'POST', body: fd }); toast(r.kind === 'guest' ? 'Added. Now make them a sign-in link.' : 'Added. They can sign in with Google now.'); await refreshMe(); membersView(main); } catch (err) { fail(err); }
  });
  main.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.remove) {
        if (!(await confirmDialog({ title: 'Remove access?', text: `${nameOf(b.dataset.remove)} won’t be able to open the schedule. Their comments stay.`, ok: 'Remove', danger: true }))) return;
        await api(`members/${encodeURIComponent(b.dataset.remove)}/remove`, { method: 'POST', body: {} }); toast('Removed.'); await refreshMe(); membersView(main);
      } else if (b.dataset.restore) {
        await api(`members/${encodeURIComponent(b.dataset.restore)}/restore`, { method: 'POST', body: {} }); toast('Restored.'); await refreshMe(); membersView(main);
      } else if (b.dataset.revoke) {
        await api(`devices/${b.dataset.revoke}/revoke`, { method: 'POST', body: {} }); toast('That device is signed out.'); membersView(main);
      } else if (b.dataset.editM) {
        const m = d.members.find((x) => x.email === b.dataset.editM);
        const dlg = dialog({ title: `Change ${m.name || nameOf(m.email)}’s access`, body: html`<form class="grid2" novalidate>
<div class="full"><label class="lbl" for="em-name">Name</label><input class="input" id="em-name" name="name" value="${m.name || ''}"></div>
<div><label class="lbl" for="em-role">Access</label><select class="input" id="em-role" name="role"><option value="viewer" ${m.role === 'viewer' ? 'selected' : ''}>Viewer</option><option value="contributor" ${m.role === 'contributor' ? 'selected' : ''}>Contributor</option></select></div>
<div><label class="lbl" for="em-lane">Lane</label><select class="input" id="em-lane" name="lane"><option value="">—</option>${lanes.map((p) => html`<option value="${p.id}" ${p.id === m.lane ? 'selected' : ''}>${p.name}</option>`)}</select></div>
<div class="full dlg-foot"><button type="submit" class="btn primary">Save</button></div></form>` });
        $('form', dlg).addEventListener('submit', async (ev) => {
          ev.preventDefault();
          try { await api(`members/${encodeURIComponent(m.email)}`, { method: 'PATCH', body: Object.fromEntries(new FormData(ev.target)) }); dlg.close(); toast('Saved.'); await refreshMe(); membersView(main); } catch (err) { fail(err); }
        });
      }
    } catch (err) { fail(err); }
  };
}
async function refreshMe() { try { state.me = await api('me'); } catch { /* keep the old list */ } }

// ---------------------------------------------------------------- Settings (Editor): calendar, people, key dates, import
export function settingsView(main) {
  const s = state.data.settings;
  render(main, html`${pageHead('Settings', 'Calendar, people and key dates', 'Changes here recalculate the schedule. Each is kept in History.')}
<section class="card" aria-labelledby="st-cal"><h2 class="h2" id="st-cal">Calendar</h2>
<form id="st-holidays" novalidate><label class="lbl" for="st-h">Office closed (holidays, comma-separated dates)</label><textarea class="input" id="st-h" name="holidays" rows="2">${(s.holidays || []).join(', ')}</textarea>
<label class="lbl" for="st-f">Working days to flag (date and name, one per line)</label><textarea class="input" id="st-f" name="flagged" rows="2">${(s.flagged || []).map((f) => `${f.date} ${f.name}`).join('\n')}</textarea>
<div class="ripple-box" aria-live="polite"></div><div class="row end"><button type="submit" class="btn primary">Save calendar</button></div></form></section>
<section class="card" aria-labelledby="st-people"><h2 class="h2" id="st-people">People and lanes</h2>
${state.data.people.map((p) => html`<form class="person-form grid3" data-person="${p.id}" novalidate>
<div><label class="lbl" for="pp-n-${p.id}">Name</label><input class="input" id="pp-n-${p.id}" name="name" value="${p.name}"></div>
<div><label class="lbl" for="pp-r-${p.id}">Role</label><input class="input" id="pp-r-${p.id}" name="role_label" value="${p.role_label}"></div>
<div><label class="lbl" for="pp-c-${p.id}">Capacity <span class="muted">(1 = full time)</span></label><input class="input num" type="number" step="0.1" min="0.1" max="1.5" id="pp-c-${p.id}" name="capacity" value="${p.capacity}"></div>
<div><label class="lbl" for="pp-s-${p.id}">Start date</label><input class="input" type="date" id="pp-s-${p.id}" name="start" value="${p.start || ''}"></div>
<div><label class="lbl" for="pp-p-${p.id}">Plans from</label><input class="input" type="date" id="pp-p-${p.id}" name="plan_from" value="${p.plan_from || ''}"></div>
<div class="end-self"><label class="check"><input type="checkbox" name="start_is_estimate" ${p.start_is_estimate ? 'checked' : ''}> Start is an estimate</label></div>
<div class="full"><label class="lbl" for="pp-o-${p.id}">Time off <span class="muted">(dates or ranges, comma-separated, e.g. 2026-12-21 to 2026-12-23)</span></label><textarea class="input" id="pp-o-${p.id}" name="time_off" rows="1">${offRuns(p.time_off, state.cal).map((r) => (r.from === r.to ? r.from : `${r.from} to ${r.to}`)).join(', ')}</textarea></div>
<p class="full muted small">${p.start ? 'Changing the start moves their onboarding and every earliest start in their lane by the same number of working days.' : 'Their queue is planned from “Plans from”.'} No work is planned on their time off (office holidays are in the Calendar).</p>
<div class="full ripple-box" aria-live="polite"></div><div class="full row end"><button type="submit" class="btn">Save ${p.name}</button></div></form>`)}</section>
<section class="card" aria-labelledby="st-groups"><h2 class="h2" id="st-groups">Timeline groups</h2><p class="muted small">The order of the groups on the Timeline, Today, CSV and print.</p>
<ol class="plain group-order">${state.data.sections.map((x, i, all) => html`<li data-section="${x.key}"><span>${x.title}</span> <button type="button" class="btn sm" data-sec-move="${x.key}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move ${x.title} up">${icon('up', 16)}</button> <button type="button" class="btn sm" data-sec-move="${x.key}" data-dir="1" ${i === all.length - 1 ? 'disabled' : ''} aria-label="Move ${x.title} down">${icon('down', 16)}</button></li>`)}</ol></section>
<section class="card" aria-labelledby="st-kd"><h2 class="h2" id="st-kd">Key dates</h2>
<ul class="plain">${state.data.milestones.map((m) => html`<li>${fmtDay(m.date)}${m.end ? `–${fmt(m.end)}` : ''} · <b>${m.name}</b>${m.soft ? ' (estimate)' : ''} <button type="button" class="link sm" data-ms-del="${m.id}">Remove</button></li>`)}</ul>
<form id="st-ms" class="grid3" novalidate><div><label class="lbl" for="ms-n">Name</label><input class="input" id="ms-n" name="name" required></div><div><label class="lbl" for="ms-d">Date</label><input class="input" type="date" id="ms-d" name="date" required></div>
<div><label class="lbl" for="ms-e">Ends (optional)</label><input class="input" type="date" id="ms-e" name="end"></div><div class="full row end"><label class="check"><input type="checkbox" name="soft"> An estimate</label><button type="submit" class="btn">Add key date</button></div></form></section>
<section class="card" aria-labelledby="st-new"><h2 class="h2" id="st-new">Add to the schedule</h2>
<form id="st-task" class="grid3" novalidate><div><label class="lbl" for="nt-n">Name</label><input class="input" id="nt-n" name="name" required></div>
<div><label class="lbl" for="nt-k">Kind</label><select class="input" id="nt-k" name="kind"><option value="asset">Asset (auto-scheduled)</option><option value="manual">Scheduled by hand</option><option value="window">Target window</option><option value="external">Waiting on others</option></select></div>
<div><label class="lbl" for="nt-s">Section</label><select class="input" id="nt-s" name="section">${state.data.sections.map((x) => html`<option value="${x.key}">${x.title}</option>`)}</select></div>
<div class="full row end"><button type="submit" class="btn">Add, then edit</button></div></form>
</section>
<section class="card" aria-labelledby="st-plan"><h2 class="h2" id="st-plan">Baseline and hidden views</h2>
<p>${state.data.settings.baseline ? html`Baseline: the plan agreed on <b>${fmtDay(state.data.settings.baseline.at.slice(0, 10))}</b>. A final date later than it shows as “behind baseline”.` : 'No baseline yet: nothing shows as behind.'}</p>
<div class="row"><button type="button" class="btn" data-set-baseline>Set today’s plan as the baseline</button></div>
<label class="check st-toggle"><input type="checkbox" id="st-requested" ${state.data.settings.show_requested === true ? 'checked' : ''}> Show Requested vs planned (only you see it)</label></section>
<section class="card" aria-labelledby="st-imp"><h2 class="h2" id="st-imp">Import a seed</h2><p class="muted small">A schedule seed file (JSON). Importing is safe to repeat: rows that already exist are left as they are.</p>
<form id="st-import" class="row" novalidate><input class="input" type="file" id="imp-f" name="file" accept="application/json,.json" aria-label="Seed file"><button type="submit" class="btn">Import</button></form></section>
<p><a class="btn" href="/api/export.csv" download>${icon('download')} Download CSV</a></p>`);

  const parseFlagged = (v) => v.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => ({ date: l.slice(0, 10), name: l.slice(11).trim() }));
  const hol = $('#st-holidays', main);
  hol.addEventListener('input', () => {
    try {
      const h = hol.elements.holidays.value.split(/[\s,]+/).filter(Boolean).sort();
      render($('.ripple-box', hol), rippleMarkup(preview([{ type: 'holidays', holidays: h }]).moves));
    } catch { /* not a full date yet */ }
  });
  hol.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('settings', { method: 'PATCH', body: { holidays: hol.elements.holidays.value.split(/[\s,]+/).filter(Boolean), flagged: parseFlagged(hol.elements.flagged.value) } });
      toast(movedText(res.moves)); await loadSchedule(); settingsView(main);
    } catch (err) { fail(err); }
  });
  $$('.person-form', main).forEach((f) => {
    const id = f.dataset.person;
    const body = () => ({ name: f.elements.name.value, role_label: f.elements.role_label.value, capacity: Number(f.elements.capacity.value), start: f.elements.start.value || null, plan_from: f.elements.plan_from.value || null, start_is_estimate: f.elements.start_is_estimate.checked, time_off: parseDateList(f.elements.time_off.value, state.cal) });
    f.addEventListener('input', () => {
      const p = state.data.people.find((x) => x.id === id);
      const b = body();
      const offSame = JSON.stringify(b.time_off) === JSON.stringify((p.time_off || []).slice().sort());
      if (b.start === p.start && b.plan_from === p.plan_from && offSame) { render($('.ripple-box', f), ''); return; }
      // The same lane move the Worker makes: onboarding and earliest starts shift with the start.
      const ops = [{ type: 'person', id, patch: { plan_from: b.plan_from, time_off: b.time_off.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) } }];
      if (p.start && b.start && b.start !== p.start) {
        const shift = state.cal.at(b.start) - state.cal.at(p.start);
        const move = (iso) => state.cal.days[state.cal.at(iso) + shift];
        for (const t of state.data.tasks.filter((x) => x.owner === id)) {
          if (t.kind === 'onboarding' && t.fixed) ops.push({ type: 'task', id: t.id, patch: { fixed: { ...t.fixed, start: move(t.fixed.start) } } });
          else if (t.kind === 'asset' && t.earliest_start) ops.push({ type: 'task', id: t.id, patch: { earliest_start: move(t.earliest_start) } });
        }
      }
      render($('.ripple-box', f), rippleMarkup(preview(ops).moves));
    });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { const res = await api(`people/${id}`, { method: 'PATCH', body: body() }); toast(movedText(res.moves)); await loadSchedule(); settingsView(main); } catch (err) { fail(err); }
    });
  });
  $('#st-ms', main).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try { await api('milestones', { method: 'POST', body: { name: f.elements.name.value, date: f.elements.date.value, end: f.elements.end.value || null, soft: f.elements.soft.checked } }); toast('Added.'); await loadSchedule(); settingsView(main); } catch (err) { fail(err); }
  });
  $('#st-task', main).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const sec = state.data.sections.find((x) => x.key === f.elements.section.value);
    const owner = state.data.people.some((p) => p.id === sec.key) ? sec.key : f.elements.kind.value === 'external' ? 'external' : (state.data.tasks.find((t) => t.section === sec.key) || { owner: state.data.people[0].id }).owner;
    const kind = f.elements.kind.value;
    const body = { name: f.elements.name.value, kind, section: sec.key, owner };
    if (kind !== 'asset') body.segments = [{ date: state.today, off: 0, len: 1, type: kind === 'window' ? 'win' : kind === 'external' ? 'ext' : 'r1' }];
    try { const r = await api('tasks', { method: 'POST', body }); await loadSchedule(); toast(movedText(r.moves)); openTask(r.id); } catch (err) { fail(err); }
  });
  $('#st-import', main).addEventListener('submit', async (e) => {
    e.preventDefault();
    const file = $('#imp-f', main).files[0];
    if (!file) { toast('Choose a seed file first.', { error: true }); return; }
    try {
      const r = await api('import', { method: 'POST', raw: await file.text(), headers: { 'content-type': 'application/json' } });
      toast(r.already ? 'That seed was already imported. Nothing changed.' : `Imported ${r.imported} rows.`); await loadSchedule(); settingsView(main);
    } catch (err) { fail(err); }
  });
  $('#st-requested', main).addEventListener('change', async (e) => {
    try { await api('settings', { method: 'PATCH', body: { show_requested: e.target.checked } }); toast(e.target.checked ? 'Requested vs planned is in your menu.' : 'Requested vs planned is hidden.'); await loadSchedule(); settingsView(main); } catch (err) { fail(err); }
  });
  main.onclick = async (e) => {
    if (e.target.closest('[data-set-baseline]')) {
      if (!(await confirmDialog({ title: 'Set as baseline?', text: 'Today’s plan becomes the agreed plan. From now on, a final date that moves later shows as “behind baseline”.', ok: 'Set as baseline' }))) return;
      try { await api('baseline', { method: 'POST', body: {} }); toast('Baseline set.'); await loadSchedule(); settingsView(main); } catch (err) { fail(err); }
      return;
    }
    const mv = e.target.closest('[data-sec-move]');
    if (mv) {
      const order = state.data.sections.map((x) => x.key);
      const i = order.indexOf(mv.dataset.secMove); const j = i + Number(mv.dataset.dir);
      if (i < 0 || j < 0 || j >= order.length) return;
      [order[i], order[j]] = [order[j], order[i]];
      try { await api('sections/order', { method: 'PUT', body: { order } }); toast('Group order saved.'); await loadSchedule(); settingsView(main); $(`[data-section="${order[j]}"] [data-dir="${mv.dataset.dir}"]`, main)?.focus(); } catch (err) { fail(err); }
      return;
    }
    const b = e.target.closest('[data-ms-del]');
    if (!b) return;
    try { await api(`milestones/${b.dataset.msDel}`, { method: 'PATCH', body: { archived: true } }); toast('Removed.'); await loadSchedule(); settingsView(main); } catch (err) { fail(err); }
  };
}

// ---------------------------------------------------------------- reorder a lane (drag, or the arrow buttons)
export function reorderDialog(personId) {
  const lane = state.data.tasks.filter((t) => t.owner === personId && t.kind === 'asset').sort((a, b) => (a.priority || 0) - (b.priority || 0));
  let order = lane.map((t) => t.id);
  const scen = !!state.scenario;
  const d = dialog({
    title: `Reorder ${personName(personId)}’s queue`, wide: true,
    body: html`<p class="muted">The top item gets each half-day first. Drag the rows, or use the arrow buttons. The ripple shows which dates move before you save.</p>
<ol class="reorder" aria-label="Queue, highest priority first"></ol><div class="ripple-box" aria-live="polite"></div>
<div class="dlg-foot"><button type="button" class="btn" data-reset>Reset</button><button type="button" class="btn primary" data-save>${scen ? 'Add to what-if' : 'Save new order'}</button></div>`,
  });
  const list = $('.reorder', d);
  const plan = shownPlan();
  const draw = (focusId) => {
    render(list, html`${order.map((id, i) => { const t = taskById(id); return html`<li draggable="true" data-id="${id}"><span class="grip" aria-hidden="true">${icon('grip')}</span><span class="r-pos">${i + 1}</span>
<span class="r-name">${t.name}<span class="muted small"> · final ${fmt((plan.tasks[id] || {}).final)}</span></span>
<button type="button" class="btn icon sm" data-up="${id}" aria-label="Move ${t.name} up" ${i === 0 ? 'disabled' : ''}>${icon('up')}</button>
<button type="button" class="btn icon sm" data-down="${id}" aria-label="Move ${t.name} down" ${i === order.length - 1 ? 'disabled' : ''}>${icon('down')}</button></li>`; })}`);
    const ops = [...(state.scenario ? state.scenario.ops : []), { type: 'order', owner: personId, order }];
    render($('.ripple-box', d), rippleMarkup(preview(ops, plan).moves));
    if (focusId) { const b = $(`[data-${focusId[0]}="${focusId[1]}"]`, list) || $(`[data-id="${focusId[1]}"] button:not([disabled])`, list); if (b) b.focus(); }
  };
  draw();
  const move = (id, by) => { const i = order.indexOf(id); const j = i + by; if (j < 0 || j >= order.length) return; order = [...order]; [order[i], order[j]] = [order[j], order[i]]; draw([by < 0 ? 'up' : 'down', id]); };
  list.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.up) move(b.dataset.up, -1); if (b.dataset.down) move(b.dataset.down, 1); });
  let dragging = null;
  list.addEventListener('dragstart', (e) => { const li = e.target.closest('li'); dragging = li && li.dataset.id; if (li) li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
  list.addEventListener('dragover', (e) => {
    e.preventDefault();
    const li = e.target.closest('li');
    if (!li || !dragging || li.dataset.id === dragging) return;
    const r = li.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    const rest = order.filter((x) => x !== dragging);
    const at = rest.indexOf(li.dataset.id) + (after ? 1 : 0);
    const next = [...rest.slice(0, at), dragging, ...rest.slice(at)];
    if (next.join() !== order.join()) { order = next; draw(); $(`[data-id="${dragging}"]`, list).classList.add('dragging'); }
  });
  list.addEventListener('dragend', () => { dragging = null; draw(); });
  $('[data-reset]', d).addEventListener('click', () => { order = lane.map((t) => t.id); draw(); });
  $('[data-save]', d).addEventListener('click', async () => {
    if (order.join() === lane.map((t) => t.id).join()) { d.close(); return; }
    if (state.scenario) { state.scenario.ops.push({ type: 'order', owner: personId, order, label: `Reordered ${personName(personId)}’s queue` }); changed('scenario'); d.close(); toast('Added to the what-if.'); return; }
    try { const res = await api(`lanes/${personId}/order`, { method: 'PUT', body: { order } }); d.close(); toast(movedText(res.moves)); await loadSchedule(); } catch (err) { fail(err); }
  });
}

export { legend, raw };
