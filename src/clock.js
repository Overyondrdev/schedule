// Today's date for the rules that depend on it (moving an item that is in progress, public/js/moves.js). The team works
// on US Pacific time, as the app's own "today" does (public/js/core.js). Tests pin it with setToday().
const TZ = 'America/Los_Angeles';
let pinned = null;
export function today() {
  if (pinned) return pinned;
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
/** Tests only: pin today (null to follow the clock again). */
export function setToday(iso) { pinned = iso || null; }
