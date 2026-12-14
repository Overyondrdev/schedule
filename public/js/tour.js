// The Brand Schedule's tour on the platform's one tour (public/yondr-tour.js and yondr-tour.css: unchanged copies of
// overyondr-website-v1 scripts/shared, CI compares; handbook 13 "Tours"). The Schedule doesn't use the UI kit, but the
// tour files are self-contained (they fall back to their own brand values), so they are vendored byte for byte rather
// than adapted: one tour, fixed in one place.
// Four one-line steps on the real timeline (owner, 12 Dec 2026: "limit the amount of text on screen always"), shown
// once per person on their first visit, tracked by login (/api/tour), and again from the "?" in the header. Skip, Done
// or Escape close it. A new feature: a step with since: TOUR_VERSION + 1, then bump TOUR_VERSION (people who saw the
// tour get a mini tour of the new steps, once); major: false keeps it out of the full tour (put its text in Help).
import { isEditor, state } from './core.js';

const TOUR_VERSION = 1;
const ROW = '.gscroll .gr[data-kind="asset"]';
const LIVE = `.gscroll .gr[data-state="in_progress"] .gt[data-movable] > .bar, .gscroll .gr[data-state="in_progress"] .gt > .bar, ${ROW} .gt[data-movable] > .bar`;
const STEPS = [
  { id: 'when', target: `${ROW}[data-state="not_started"] .gt[data-movable] > .bar, ${ROW} .gt[data-movable] > .bar`, title: 'Change when', body: 'Drag a bar sideways to change when.', since: 1 },
  { id: 'order', target: `${ROW}[data-state="not_started"] .gl-btn, ${ROW} .gl-btn`, title: 'Change the order', body: 'Drag a name up or down to change the order. Dates reflow.', since: 1 },
  { id: 'details', target: `${ROW} .gl-btn`, title: 'Open the details', body: 'Click any item to open details and comment.', since: 1 },
  { id: 'live-editor', target: LIVE, roles: ['editor'], title: 'Careful with live work', body: 'Items in progress ask you to confirm twice.', since: 1 },
  { id: 'live-viewer', target: LIVE, roles: ['viewer'], title: 'Moves become requests', body: 'Items in progress need the owner’s OK: your move becomes a request.', since: 1 },
];

let tour = null;
function make() {
  if (tour || !globalThis.YondrTour || !state.me) return tour;
  tour = globalThis.YondrTour.create({
    id: 'schedule', version: TOUR_VERSION, steps: STEPS, user: state.me.email, roles: [isEditor() ? 'editor' : 'viewer'],
    api: '/api/tour', headers: { 'x-yondr-schedule': '1' },
  });
  return tour;
}
/** The "?" in the header: the full tour (the timeline must be on screen). */
export function startTour() { if (make()) tour.start(); }
export function closeTour() { if (tour) tour.close(); }
/** First visit: the tour, once (the timeline calls this when it is drawn). */
export function maybeTour() {
  if (!make() || tour.isOpen()) return;
  requestAnimationFrame(() => { if (!document.querySelector('dialog[open]')) tour.auto(); });
}
