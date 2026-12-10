// Comments and questions on one item (or one round / feedback window of it): threads, replies, @mentions among the
// people with access, resolve / reopen. The Editor can "Adjust this item" from a thread: the edit form opens prefilled,
// shows the ripple, and saving resolves the thread with a link to the change in History.
import { $, $$, ago, api, avatar, changed, fail, html, isEditor, loadSchedule, nameOf, raw, render, state, toast } from './core.js';

export const PARTS = { '': 'The whole item', round1: 'Round 1', feedback1: 'Feedback 1', round2: 'Round 2', feedback2: 'Feedback 2', final: 'Final' };

function commentHtml(c, { root = false } = {}) {
  const text = c.removed_at ? '<p class="c-removed">Comment removed.</p>' : `<p class="c-body">${mentionsHtml(c)}</p>`;
  return html`<div class="c" id="c-${c.id}">${avatar(c.author, 'sm')}<div class="c-main">
<div class="c-meta"><b>${nameOf(c.author)}</b> <span class="muted">${ago(c.created_at)}${c.edited_at ? ' · edited' : ''}</span>${root && c.part ? html` <span class="chip">${PARTS[c.part]}</span>` : ''}</div>
${raw(text)}
${!c.removed_at && (c.mine || isEditor()) ? html`<div class="c-acts">${c.mine ? html`<button type="button" class="link sm" data-edit-c="${c.id}">Edit</button>` : ''}<button type="button" class="link sm" data-remove-c="${c.id}">Remove</button></div>` : ''}
</div></div>`;
}
function mentionsHtml(c) {
  let out = String(html`${c.body}`);
  for (const email of c.mentions || []) {
    const n = String(html`${nameOf(email)}`);
    out = out.split(`@${n}`).join(`<span class="mention">@${n}</span>`);
  }
  return out;
}

/** Draw the threads of one item into `el`. opts: { part, onAdjust(commentId) } */
export async function renderThreads(el, target, opts = {}) {
  render(el, html`<p class="muted">Loading comments…</p>`);
  let items;
  try { items = (await api(`comments?target_type=${encodeURIComponent(target.type)}&target_id=${encodeURIComponent(target.id)}`)).items; } catch (e) {
    render(el, html`<p class="err-text">${e.message}</p>`); return;
  }
  const roots = items.filter((c) => !c.parent_id);
  const replies = (id) => items.filter((c) => c.parent_id === id);
  const open = roots.filter((c) => !c.resolved_at);
  const done = roots.filter((c) => c.resolved_at);
  const thread = (c) => html`<article class="thread${c.resolved_at ? ' resolved' : ''}" data-thread="${c.id}" aria-label="Thread by ${nameOf(c.author)}">
${commentHtml(c, { root: true })}
${replies(c.id).map((r) => html`<div class="reply">${commentHtml(r)}</div>`)}
${c.resolved_at ? html`<p class="resolved-note">Resolved by ${nameOf(c.resolved_by)} ${ago(c.resolved_at)}${c.resolution_history_id ? html` · <a href="/history#h-${c.resolution_history_id}" data-nav>see the change</a>` : ''}</p>` : ''}
<div class="t-acts">
<button type="button" class="btn sm" data-reply="${c.id}">Reply</button>
${!c.resolved_at && isEditor() && opts.onAdjust ? html`<button type="button" class="btn sm primary" data-adjust="${c.id}">Adjust this item</button>` : ''}
${c.can_resolve ? html`<button type="button" class="btn sm" data-${c.resolved_at ? 'reopen' : 'resolve'}="${c.id}">${c.resolved_at ? 'Reopen' : 'Resolve'}</button>` : ''}
</div><div class="reply-box" hidden></div></article>`;
  render(el, html`
${open.length ? open.map(thread) : html`<p class="muted empty-line">No open questions here yet.</p>`}
${composer({ part: opts.part || '', parts: target.type === 'task' && opts.parts !== false })}
${done.length ? html`<details class="resolved-list"><summary>${done.length} resolved</summary>${done.map(thread)}</details>` : ''}`);
  wireComposer($('.composer', el), target, { onSaved: () => after() });
  async function after() { await renderThreads(el, target, opts); refreshCounts(); }

  el.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.reply) {
        const box = $(`[data-thread="${b.dataset.reply}"] .reply-box`, el);
        box.hidden = false;
        render(box, composer({ reply: true }));
        wireComposer($('.composer', box), target, { parent: b.dataset.reply, onSaved: () => after() });
        $('textarea', box).focus();
      } else if (b.dataset.resolve || b.dataset.reopen) {
        await api(`comments/${b.dataset.resolve || b.dataset.reopen}/${b.dataset.resolve ? 'resolve' : 'reopen'}`, { method: 'POST', body: {} });
        toast(b.dataset.resolve ? 'Resolved.' : 'Reopened.');
        await after();
      } else if (b.dataset.adjust) {
        opts.onAdjust(b.dataset.adjust, roots.find((c) => c.id === b.dataset.adjust));
      } else if (b.dataset.removeC) {
        await api(`comments/${b.dataset.removeC}/remove`, { method: 'POST', body: {} });
        await after();
      } else if (b.dataset.editC) {
        const c = items.find((x) => x.id === b.dataset.editC);
        const holder = $(`#c-${c.id} .c-body`, el);
        if (!holder) return;
        const ta = document.createElement('textarea');
        ta.className = 'input'; ta.value = c.body; ta.rows = 3; ta.setAttribute('aria-label', 'Edit comment');
        holder.replaceWith(ta);
        ta.focus();
        const save = document.createElement('button');
        save.type = 'button'; save.className = 'btn sm primary'; save.textContent = 'Save';
        ta.after(save);
        save.addEventListener('click', async () => {
          try { await api(`comments/${c.id}`, { method: 'PATCH', body: { body: ta.value } }); await after(); } catch (err) { fail(err); }
        });
      }
    } catch (err) { fail(err); }
  };
}

function composer({ part = '', parts = false, reply = false } = {}) {
  const id = `cmp-${Math.random().toString(36).slice(2, 8)}`;
  return html`<form class="composer" novalidate>
${parts ? html`<label class="lbl" for="${id}-part">About</label><select class="input" id="${id}-part" name="part">${Object.entries(PARTS).map(([k, v]) => html`<option value="${k}" ${k === part ? 'selected' : ''}>${v}</option>`)}</select>` : ''}
<label class="lbl" for="${id}">${reply ? 'Reply' : 'Comment or question'}</label>
<div class="mention-wrap"><textarea class="input" id="${id}" name="body" rows="${reply ? 2 : 3}" placeholder="${reply ? 'Write a reply…' : 'Ask a question or leave a note. Type @ to mention someone.'}" required></textarea>
<ul class="mention-list" role="listbox" hidden></ul></div>
<div class="row end"><button type="submit" class="btn primary sm">${reply ? 'Reply' : 'Post'}</button></div></form>`;
}

/** @mention autocomplete (keyboard: ↑/↓, Enter, Esc) and posting. */
function wireComposer(form, target, { parent = null, onSaved }) {
  const ta = $('textarea', form);
  const list = $('.mention-list', form);
  const picked = new Set();
  let matches = [];
  let active = 0;
  const people = () => (state.me.members || []).filter((m) => m.email !== state.me.email);
  const query = () => {
    const upto = ta.value.slice(0, ta.selectionStart);
    const m = upto.match(/(?:^|\s)@([\w.\- ]{0,30})$/);
    return m ? m[1].toLowerCase() : null;
  };
  const close = () => { list.hidden = true; ta.removeAttribute('aria-activedescendant'); };
  const pick = (m) => {
    const upto = ta.value.slice(0, ta.selectionStart);
    const rest = ta.value.slice(ta.selectionStart);
    const name = nameOf(m.email);
    ta.value = upto.replace(/@([\w.\- ]{0,30})$/, `@${name} `) + rest;
    picked.add(m.email);
    close(); ta.focus();
  };
  ta.setAttribute('aria-autocomplete', 'list');
  ta.addEventListener('input', () => {
    const q = query();
    if (q == null) return close();
    matches = people().filter((m) => nameOf(m.email).toLowerCase().includes(q.trim()) || m.email.includes(q.trim())).slice(0, 6);
    if (!matches.length) return close();
    active = 0;
    render(list, html`${matches.map((m, i) => html`<li role="option" id="mo-${i}" class="${i === 0 ? 'on' : ''}" data-i="${i}">${avatar(m.email, 'sm')} ${nameOf(m.email)}</li>`)}`);
    list.hidden = false;
    ta.setAttribute('aria-activedescendant', 'mo-0');
  });
  ta.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length;
      $$('li', list).forEach((li, i) => li.classList.toggle('on', i === active));
      ta.setAttribute('aria-activedescendant', `mo-${active}`);
    } else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(matches[active]); } else if (e.key === 'Escape') { e.stopPropagation(); close(); }
  });
  list.addEventListener('mousedown', (e) => { const li = e.target.closest('li'); if (li) { e.preventDefault(); pick(matches[Number(li.dataset.i)]); } });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text) { ta.focus(); return; }
    const mentions = [...picked].filter((em) => text.includes(`@${nameOf(em)}`));
    const sel = form.querySelector('select[name=part]');
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      await api('comments', { method: 'POST', body: { target_type: target.type, target_id: target.id, part: sel ? sel.value || null : null, parent_id: parent, body: text, mentions } });
      toast(parent ? 'Reply posted.' : 'Posted. Everyone on the schedule can see it.');
      onSaved();
    } catch (err) { fail(err); btn.disabled = false; }
  });
}

/** Comment counts on the timeline badges follow new comments. */
export async function refreshCounts() {
  try { await loadSchedule(); } catch { /* the next load catches up */ }
  changed('comments');
}
