// A very brief tour (owner, 12 Dec 2026: "limit the amount of text on screen always"): four one-line steps that point
// at the real timeline, shown once per person (this browser) on their first visit after the update, and again from
// the "?" in the header. Dismiss with Skip, Done or Escape. No motion with prefers-reduced-motion; at 375 px the card
// sits at the bottom of the screen.
import { $, html, isEditor, render } from './core.js';

const KEY = 'schedule-tour-v1';
export const tourSeen = () => { try { return localStorage.getItem(KEY) === 'done'; } catch { return true; } };
const markSeen = () => { try { localStorage.setItem(KEY, 'done'); } catch { /* private mode: it shows again next time */ } };
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The steps, each with the element it points at (the first that is on the timeline). */
function steps() {
  const assetRow = document.querySelector('.gscroll .gr[data-kind="asset"][data-state="not_started"] .gt[data-movable]')?.closest('.gr')
    || document.querySelector('.gscroll .gr[data-kind="asset"] .gt[data-movable]')?.closest('.gr');
  const busy = document.querySelector('.gscroll .gr[data-state="in_progress"] .gt[data-movable]')?.closest('.gr') || assetRow;
  return [
    { target: assetRow && assetRow.querySelector('.gt > .bar'), text: 'Drag a bar sideways to change when.' },
    { target: assetRow && assetRow.querySelector('.gl-btn'), text: 'Drag a name up or down to change the order. Dates reflow.' },
    { target: assetRow && assetRow.querySelector('.gl-btn'), text: 'Click any item to open details and comment.' },
    { target: busy && busy.querySelector('.gt > .bar'), text: isEditor() ? 'Items in progress ask you to confirm twice.' : 'Items in progress need the owner’s OK: your move becomes a request.' },
  ];
}

let open = null;
export function closeTour() {
  if (!open) return;
  open.card.remove();
  document.querySelectorAll('.tour-target').forEach((e) => e.classList.remove('tour-target'));
  window.removeEventListener('resize', open.place);
  window.removeEventListener('scroll', open.place, true);
  document.removeEventListener('keydown', open.onKey, true);
  const back = open.back;
  open = null;
  markSeen();
  if (back && back.isConnected) back.focus();
}

/** Start the tour (the timeline must be on screen). */
export function startTour() {
  closeTour();
  const list = steps().filter((s) => s.target);
  if (!list.length) return;
  const card = document.createElement('div');
  card.className = 'tour';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-labelledby', 'tour-text');
  document.body.append(card);
  let i = 0;
  const back = document.activeElement;
  const place = () => {
    const t = list[i].target;
    if (!t || !t.isConnected) return;
    if (matchMedia('(max-width: 640px)').matches) { card.classList.add('bottom'); card.style.top = ''; card.style.left = ''; return; }
    card.classList.remove('bottom');
    const r = t.getBoundingClientRect();
    const w = card.offsetWidth;
    const h = card.offsetHeight;
    const below = r.bottom + 10 + h < window.innerHeight;
    card.style.top = `${Math.max(8, below ? r.bottom + 10 : r.top - h - 10)}px`;
    card.style.left = `${Math.min(Math.max(16, r.left), window.innerWidth - w - 16)}px`;
  };
  const show = () => {
    document.querySelectorAll('.tour-target').forEach((e) => e.classList.remove('tour-target'));
    const t = list[i].target;
    t.classList.add('tour-target');
    t.scrollIntoView({ block: 'center', inline: 'center', behavior: reduced() ? 'auto' : 'smooth' });
    const last = i === list.length - 1;
    render(card, html`<p class="tour-step">${i + 1} / ${list.length}</p><p class="tour-text" id="tour-text">${list[i].text}</p>
<div class="tour-foot"><button type="button" class="link sm" data-tour-skip>${last ? 'Close' : 'Skip'}</button><button type="button" class="btn sm primary" data-tour-next>${last ? 'Done' : 'Next'}</button></div>`);
    $('[data-tour-next]', card).focus({ preventScroll: true });
    place();
    setTimeout(place, reduced() ? 0 : 350); // after the smooth scroll
  };
  card.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-tour-skip')) closeTour();
    else if (b.hasAttribute('data-tour-next')) { if (i === list.length - 1) closeTour(); else { i += 1; show(); } }
  });
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeTour(); } };
  open = { card, place, onKey, back };
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place, true);
  document.addEventListener('keydown', onKey, true);
  show();
}

/** First visit after the update: the tour, once. */
export function maybeTour() {
  if (tourSeen() || open) return;
  requestAnimationFrame(() => { if (!tourSeen() && !document.querySelector('dialog[open]')) startTour(); });
}
