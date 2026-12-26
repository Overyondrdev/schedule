# Yondr Brand Schedule

The brand-asset delivery schedule as a live tool, at **https://schedule.overyondrdev.com** (private to four people).
Every date comes from the data and a scheduling engine. When a round is delivered, feedback comes back late or a
priority changes, the plan recalculates, and the change is kept in History. The VP of Brand edits; everyone with access
can move items that aren't in progress on the timeline, and comment and ask questions on any item.

One Cloudflare Worker (`yondr-schedule`), D1 `yondr-schedule`, private R2 `yondr-schedule` (files attached to rounds),
the Yondr Google sign-in for staff and an email sign-in for guests. Staging twin: https://staging-schedule.overyondrdev.com.
Platform rules: the [overyondrdev.com Handbook](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/handbook/README.md).

## What it does

| Page | What |
| --- | --- |
| **Timeline** (`/`) | The Gantt chart: one lane per person (Tom, VP of Brand, Sr. Brand Designer), target windows, Website V1.5 and waiting on others. It has the HANDOFF key, a key-dates row (today, milestones, office closed) and labels that stay visible while you scroll sideways. The dates header (week scale and key dates) sticks under the app header while you scroll down and follows the bars sideways (owner, 11 Dec 2026; compact on phones; Website V2 too). Groups run in the order set in Settings → Timeline groups (Website V1.5 before the target windows, owner, 11 Dec 2026); Today and the CSV follow it. Zoom levels, jump to today, print, CSV. Items are dragged straight on the timeline ("Moving items"); the old "Reorder queue" dialog stays only as an accessible alternative for the Editor, under the lane's small menu. Quiet notes only: deliveries to confirm (Editor) and assets that can't be scheduled. **Capacity** is a small "Over capacity" chip on the lane, for the Editor only; click it to see the weeks. |
| **Detail panel** | Click any row: owner, effort, priority, dependencies (both ways), requested vs planned, the path (Round 1 → Feedback 1 → Round 2 → Feedback 2 → Final) with each round's delivered date and file or link, notes, comments and history. The Editor edits here, with a live **ripple** (which final dates move, and by how much) before saving. |
| **Today** (`/today`, `?date=`) | Per person, for any date: what they work on in the **morning and afternoon** (the engine's half-day allocation), what's due or delivered that day, and which assets are **in feedback** (no designer time). Waiting on others is secondary. Weekends and office closures say so. |
| **Requested vs planned** (`/table`) | **Hidden** (owner, 11 Dec 2026): only the owner sees it, and only with Settings → "Show Requested vs planned" on (off by default). Without it, nobody (owner included) receives requested dates or variances from the API. |
| **Website V2** (`/v2`) | The separate 10-week plan, with two review days on each phase and the high-end range on Build. |
| **Questions** (`/questions`) | The owner's inbox: every unresolved comment (with **Adjust this item**) and personal notifications (mentions, replies, proposals, new guest devices). No pre-filled "open items" (owner: "this is day 1 and everything is up for debate"). |
| **History** (`/history`) | Every change: who, what, when, and the dates it moved. Access changes (members, guest sign-ins, devices) are for the Editor only. |
| **Members**, **Settings** | Editor only: who has access and their role, guest devices; the calendar (holidays, flagged days), people and lanes (incl. each person's **time off**), the order of the timeline groups, key dates, new items, the baseline, "Show Requested vs planned", seed import, CSV. |

**Little text on screen, a brief tour instead** (owner, 12 Dec 2026: "limit the amount of text on screen always"):
pages carry only essential labels; the explanations live here. A four-step tour (`public/js/tour.js`) points at the
real timeline: drag a bar sideways to change when; drag a name up or down to change the order (dates reflow); click
an item to open details and comment; items in progress need the owner's OK (or, for the owner, a second
confirmation). It shows once per person (this browser, `localStorage`) on their first Timeline visit after the
update and again from the **?** in the header; Skip, Done or Escape closes it; no motion with reduced motion; at
375 px it sits at the bottom of the screen. The drag tip is minimal ("Wed, Jan 27", "#1 · 2 dates move").

**Moving items** (owner, 12 Dec 2026: "make the items on the schedule drag and droppable"; `public/js/moves.js` holds
the rules, shared by the Worker, which enforces them, and the browser):

- **How**: straight on the Timeline, no mode to switch on (owner, 12 Dec 2026: "the actual task on the main page"):
  grab an item by its **bar or its name** and drag it sideways to move it in half-day steps on the Mon–Fri grid, or up
  and down within a person's lane to change its place in the queue. A grip shows on hover and focus; a click without
  movement still opens the item. On a touch screen, press and hold a bar or a name (about half a second), then drag;
  a quick swipe still scrolls. With the keyboard, focus a bar or a name (Tab), press **M**, then ←/→ (half a day; Shift: a
  week), ↑/↓ (the queue), Enter to preview, Escape to cancel. Or **Move…** in the item's detail panel (buttons; the way
  on a phone). While dragging sideways, a ghost follows the pointer, a dashed outline shows where the engine will really
  put it, and a tip says the new date.
- **Up or down is only a priority change** (owner, 12 Dec 2026: "the entire 'when' shifts automatically based on the
  full timeline"). The axis locks after the first few pixels: a mostly vertical drag (from a name: anything but a
  clearly sideways one) only reorders, so a wobble never sets a start date. While it is dragged, the engine
  recalculates the whole plan for each position it passes: every bar that would move, in that lane and in lanes that
  depend on it, fades and a dashed outline shows its new dates; the tip counts the final dates that move. Its timing is
  never set by hand.
- **What a sideways move changes**: for an auto-scheduled asset, the half-day it is dropped on becomes its **earliest
  start** (`earliest_start` + `earliest_start_half`). If the engine already has the asset mid-way (a round delivered,
  or a stored current phase), the earliest start no longer applies, so the drop sets "remaining work starts no earlier
  than" (`resume_from` + `resume_half`) instead. The engine then recalculates everything: dependencies, the queue and
  time off still apply, so the bar may land later than the drop (the preview says where). A drag never changes a
  requested date (they are hidden and don't drive the plan). A row scheduled by hand (manual, target window, waiting
  on others) shifts all its bars by the dragged half-days, and its final and feedback days by the days its last bar's
  end moved. Onboarding moves with the person's start date (Settings), never by dragging.
- **Before anything is saved**, an **impact summary** (owner, 12 Dec 2026: "what's gained by moving the task and what's
  affected"; `public/js/impact.js`, pure, from the engine's plans before and after, unit-tested in `test/impact.test.js`):
  - a **headline** about the moved item ("Product Infographic finishes 5 working days later (Feb 1 → Feb 8)") and,
    when it lands later than where it was dropped, **why**: it waits for a dependency's final or Round 2, the person
    is away, their lane plans from a later date, the office is closed, or higher-priority work comes first;
  - **What you gain** (quiet green): other items finishing sooner, biggest first; key dates and office closures now
    made; capacity relief (Editor only); requested dates now met (only the owner, with "Show Requested vs planned" on);
  - **What it affects** (quiet amber): other items finishing later, by lane, worst first; key dates or an office
    closure now missed; new or worse over-capacity (Editor only); items in progress that move, flagged;
  - a **net line** with the overall finish (the plan's last final): "Net: 3 items sooner by 1 working day, 4 items
    later by 1–5 working days. Overall finish unchanged (Apr 1).";
  - every date change, grouped by lane, folded under "See all date changes". A move that changes nothing else says
    "Only this item moves. Nothing else changes."
  The same summary shows in the second confirmation, in Move…, in the owner's review of a move request (recalculated
  when opened) and in the move-request email and Inbox note. Save or Cancel; Escape cancels.
- **Who may move what** (the state comes from the data; "today" is US Pacific):
  - **Delivered** (the final is delivered): nobody.
  - **In progress**: not delivered, and any of: an update recorded on it (a delivery, feedback, a file or link, or a
    delivery waiting to be confirmed; declined or withdrawn ones don't count), a stored current phase or delivered
    segments from the seed, or its first planned bar starts today or earlier.
  - **Not started**: everything else. **Anyone with access** (Editor, contributors, viewers, the guest) moves it: saved
    at once, in History under their name with the dates it moved; the owner gets an Inbox note.
  - **In progress, the Editor**: the preview, then a second "This item is in progress. Move it anyway?" with the impact.
  - **In progress, anyone else**: the preview, then "Send this move to the owner?": a **move request**, nothing changes.
    The owner gets an Inbox item (and an email when email is set up) and decides in Questions → Move requests (or the
    item's panel): **Approve** applies it recalculated at that moment; **Decline** takes an optional note. The asker is
    told either way and can withdraw it. Pending requests show as a dashed ghost bar and a "Move requested" chip.
  - **Reassigning** (dragging into another person's lane): the Editor only.
  - A queue move changes every item whose place changes; if any of them is in progress, the in-progress rule applies.
- **Stale previews**: every move carries the plan revision it was previewed on. If the plan changed since, the Worker
  refuses it (409) and the page shows the new preview. Approving a request works the same way.
- In **what-if** mode a drag adds the move to the what-if instead (nothing saved).

**What-if**: on the timeline, *What-if* lets anyone try edits and reorders on a copy (the engine runs in the
browser). The timeline marks what would move and by how much, and nothing is saved.

## Look, baseline and "late"

- **Look** (owner, 11 Dec 2026: "too much green"): the platform's portal look. Paper background, white cards, neutral
  ink text and grey section headers; Dark Green only as the accent (active tab, primary buttons, headings). The bars
  keep the HANDOFF key's meaning in softer fills, each with a darker outline (at least 3:1 against the page): Round 1
  moss, Round 2 light sage, Final Lichen outlined in Dark Green, feedback days white outlined in Moss, done in Stone,
  onboarding hatched. Light and dark mode.
- **Brand type** (owner, 11 Dec 2026; handbook 13 "Brand type"): Exposure and Milling from 205TF. Page titles Exposure
  [-20], section, card, panel and dialog titles Milling Triplex 1.5mm, eyebrows and the header's tool label Exposure
  [-50] uppercase, buttons Exposure [-50], text Milling Triplex 1mm; the timeline's small labels (bar dates, key dates,
  lane heads) are Milling at 600-700, i.e. Triplex 1.5mm, so they stay legible at 11-12 px. `public/yondr-type.css` and
  `src/yondr-fonts.js` are unchanged copies of overyondr-website-v1 `scripts/shared/` (CI compares them). The font files
  are never in this repository (`npm run check` fails on any 205TF file): the Worker serves `/fonts/*` from the private
  R2 bucket `yondr-v1-licensed-fonts` (binding `YONDR_FONTS`, production and staging, read only), same-origin, only
  **after the access check** (members and signed-in guests). The signed-out pages (`/signin`, signed out, no access;
  `public/pages.css`) keep Fraunces and Inter Tight (open licence, `/brand/fonts/`). Locally, put the woff2 files into
  the local bucket (`npx wrangler r2 object put yondr-v1-licensed-fonts/fonts/<name> --local --env staging --file …`),
  or you see the metric-matched fallbacks.
- **Nothing is "late" by default.** The plan the team agreed is the **baseline** (Timeline or Settings → *Set as
  baseline*, Editor only; set on 11 Dec 2026 to that day's plan). A row shows a quiet "N working days behind
  baseline" chip only when its planned final moves past the baseline's. Requested dates never show as late.

## Roles

| Role | Who | Can |
| --- | --- | --- |
| **Editor** | `OWNER_EMAILS` (secret): the VP of Brand | Everything: edit any item, reorder queues, record deliveries and feedback, confirm proposals, move any item (in progress: confirmed twice), reassign, approve or decline move requests, calendar, members |
| **Contributor** | A member with a lane (set in Members) | Everything a Viewer can; on their own lane, **propose** "delivered" (the Editor confirms with one click) and attach a file or link to a round |
| **Viewer** | Every other member (the guest designer too) | View everything; comment and ask questions on any item; **move items that aren't in progress** (drag, keyboard or Move…); ask to move one in progress (a move request) |

Only the Editor edits items, records deliveries and feedback, and changes people, the calendar and members. Moving
items on the timeline is the one plan change everyone may make (owner, 12 Dec 2026; "Moving items" above).

The Worker enforces roles (`src/api.js`); the page only hides controls. Anyone signed in but not on the list gets
"You don't have access to this page" (403), Yondr staff included.

## Sign-in

- **Yondr staff**: the shared Yondr Google sign-in (`yondr_session`, checked by the unchanged `src/yondr-session.js`).
- **Guests** (people outside Yondr, such as the external designer with a personal Gmail): the Yondr sign-in can't accept
  them, because its Google client is Internal and only @overyondr.com accounts can use it. So the schedule has its own
  sign-in page, **`/signin`**, with two options: *Sign in with Google* (Yondr staff) and *Guest: your email address*.
  - If the address is a guest member (a non-Yondr address on the member list), this browser is signed in. Otherwise
    the page says: "This email doesn't have access. Ask Chad's team to add you." Yondr addresses can never use the
    email box; they always use Google. Attempts are rate-limited per network address (10 per 15 minutes).
  - **Trade-off, chosen by the owner** ("this is not that secret of a page"): there is no email check, so **anyone
    who knows a guest's email address can view and comment as them**, and (since 12 Dec 2026) move items that aren't in progress like every member; every such move is in History and the owner's Inbox. They can never edit items. Every guest sign-in is in
    History and arrives in the owner's Inbox as a "new device" note. The owner can sign out any device, or remove
    the guest, in Members.
  - The guest's browser gets a cookie for this host only (`__Host-yondr_schedule_guest`: HttpOnly, Secure,
    SameSite=Lax, no Domain), so no other overyondrdev.com site ever receives it. Only its hash is stored. It is
    rolling: every visit renews it, and it ends only after **90 days without a visit**, at sign-out, or when the
    owner signs the device out.
  - Optional, off by default: **Ask guests to confirm their email** (Members). The guest is then emailed a one-time
    link (15 minutes) instead, and the page gives the same "check your email" answer to anyone. This needs email
    sending: a `RESEND_API_KEY` secret, or the `send_email` binding `EMAIL` (Cloudflare Email Routing, which only
    delivers to destination addresses verified there).
- Signed out, every page redirects (302) to `/signin`; the API answers 401. Nothing about who `yondr-auth` accepts
  has changed.
- **Who's on the list**: `ACCESS_EMAILS` (secret, comma-separated, any case) adds people once, as Viewers. Then the
  Editor manages people in Members: name, role, lane, remove, restore. A removal sticks even if the person is still in
  the secret. Everything is audited in History (access).

## The engine (`public/js/engine.js`)

A port of the handoff's `reference_scheduler.py`, the same module in the Worker and the browser:

- Calendar: Mon–Fri minus holidays (editable); flagged days (MLK, Presidents' Day) count as working days.
- **Time off** (owner, 12 Dec 2026): per person, the dates they don't work (Settings → People and lanes; dates or
  ranges such as `2026-12-21 to 2026-12-23`). Their lane plans no half-day on those days and their capacity leaves them
  out; office holidays stay in the calendar. A feedback day can still fall on a designer's day off (feedback is the
  reviewer's time). The lane shows a quiet "Away Dec 21–Dec 23" chip and Today says "Away (time off)".
- Every asset: Round 1 → one-day feedback → Round 2 → one-day feedback → Final. A feedback day is the full working day
  after a round is delivered, and the designer works on other assets during it.
- Per person, each half-day goes to the highest-priority task that is ready (earliest start passed, not waiting on
  feedback, dependencies met: `after_final`, `after_round2_started`, across lanes too).
- **Actuals beat the plan**: a confirmed delivery, feedback received or feedback late, or a delivered final replaces the
  plan from that point. Late feedback moves that asset by the same amount. Proposals don't count until confirmed.
- High-end estimates are drawn as a striped "may run this long" range.
- **Half-day starts** (moving items, 12 Dec 2026): `earliest_start_half` starts an asset in the afternoon of its earliest
  start; `resume_from` (+ `resume_half`) holds the remaining work of an asset already mid-way until that half-day. Both
  are absent on rows that were never moved, so the seed's finals are unchanged.
- **Capacity**: per person and working week, planned work against working days × capacity (from their start date).
  Back-to-back overbooked weeks become one window. With the seed: the VP of Brand is over capacity Dec 14 – Jan 15
  (30.5 days of work for 18 working days). Only the Editor receives it.
- Where the reference hard-codes things, the data now says them: each lane plans from its person's `plan_from` (the
  Monday after the seed's as-of date) or after their onboarding. Lanes are planned in dependency order. Changing the
  Sr. Brand Designer's start moves their onboarding and every earliest start in their lane by the same number of
  working days.
- The Worker runs it after every change and stores the plan with the data revision (`plan_cache`). A read with a
  stale plan recomputes it.

Rows that aren't auto-scheduled (VP of Brand work, Website V1.5, target windows, waiting on others) keep hand-drawn
bars, and can be converted to auto-scheduled in the edit panel. A per-row review cadence ("every 3 working days") can
fill its feedback days.

## Data

D1 `yondr-schedule`. The schema is applied by the Worker (`src/schema.js`, `SCHEMA_VERSION` gate), additive only.
Nothing is hard-deleted: tasks are archived, comments removed (text hidden), members removed, devices revoked.
Files are never deleted. Tables: settings, members, people, sections, tasks, deps, actuals, files, milestones,
v2_phases, open_items (no longer shown or imported), plan_cache, history, comments, inbox, signin_links, guest_sessions, signin_requests, imports,
move_requests (v3; with the tasks columns `earliest_start_half`, `resume_from`, `resume_half`).

**Seed import** (Settings → Import a seed, or `POST /api/import`, Editor only): the handoff's `schedule-seed.json`,
optionally wrapped as `{ "seed": …, "extras": { "done_segments": {...}, "sections": {...},
"section_order": [...] } }`. It is idempotent: the same file twice is a no-op, and rows that already exist are never
overwritten. Without a session (first setup), `node scripts/import-seed.mjs <seed.json> [--extras extras.json]` runs the
same import with `wrangler d1 execute --remote` (`--env staging`, `--local`, `--dry-run`); production was seeded this
way on 10 Dec 2026. **The real seed is not in this repository** (it holds internal plans; this repository is public).
`test/fixtures/seed-fictional.json` is a fictional copy with the same structure, efforts, dates and dependencies. The
reference scheduler gives the same finals on it.

## API (all `/api/*`; changes need `X-Yondr-Schedule: 1` and this site's Origin)

`GET me`, `GET schedule` (data + plan + comment counts + pending move requests + today) · `POST moves` (`{ move, revision,
confirm_in_progress }`: applied, or a move request; 409 `stale` / `needs_confirm`), `GET moves`, `POST moves/<id>/approve`
(`{ revision }`) `|decline` (`{ note }`) `|withdraw` · `POST tasks`, `PATCH tasks/<id>` (with optional
`resolve_comment`), `POST tasks/<id>/archive|restore` · `PUT lanes/<person>/order` · `PATCH people/<id>` (incl. `time_off`: a list of dates) ·
`POST tasks/<id>/actuals` (delivered / feedback_received / feedback_late / attachment) ·
`POST actuals/<id>/confirm|decline|withdraw` · `POST tasks/<id>/files?name=` (raw body, ≤ 50 MB), `GET /files/<id>` ·
`PATCH settings` (incl. `show_requested`, `guest_email_confirmation`) · `POST baseline` · `POST milestones`,
`PATCH milestones/<id>` · `PATCH v2/<id>` · `PATCH sections/<key>` · `PUT sections/order` (the groups' order, Editor) · `GET history` · `POST import` · `GET export.csv` ·
`GET|POST comments`, `PATCH comments/<id>`, `POST comments/<id>/resolve|reopen|remove` · `GET questions` ·
`GET inbox`, `POST inbox/read` · `GET|POST members`, `PATCH members/<email>`, `POST members/<email>/remove|restore`,
`POST devices/<id>/revoke` · `GET ops/health` (Yondr Ops, `X-Ops-Token`, `{ ok, db_ms }` only).

## The Yondr home (hub API)

The Yondr home on overyondrdev.com shows the Brand Schedule's key dates to its members (overyondr-website-v1 handbook
02 "Hub API"). The schedule answers two read-only calls for it (`src/hub.js`):

- `GET /api/hub/summary`: `{ portal, role, unread, counts, needs_you, key_dates }`. `key_dates`: up to 6 milestones from
  today on (next 120 days). `needs_you`: the member's unread inbox items (not device sign-ins). Anyone who isn't a
  member gets `{ role: null }` and nothing about the schedule.
- `GET /api/hub/search?q=`: up to 8 key dates and items by name, members only.

Both are served **only** by the named entrypoint `Hub` (exported from `src/index.js`), which the Dev Portal Worker
reaches over a service binding with `entrypoint: "Hub"`, forwarding the person's own `yondr_session` (staff only; a
guest device is never forwarded or accepted). The public host answers 404 on `/api/hub/*`. Nothing is marked read.

## Secrets

| Name | Where | What |
| --- | --- | --- |
| `OWNER_EMAILS` | production, staging | The Editor(s), comma-separated |
| `ACCESS_EMAILS` | production | Everyone else who may open the schedule (added once, as Viewers) |
| `OPS_HEALTH_TOKEN` | production | Yondr Ops' deep check (paired with Ops' `SCHEDULE_OPS_HEALTH_TOKEN`) |
| `RESEND_API_KEY` | production, optional | Email for the optional guest email confirmation |
| `STAGING_TEST_PRIVATE_JWK` | staging | Signs the fictional test sessions (`node scripts/make-staging-key.mjs`) |

`wrangler secret put NAME` (`--env staging` for staging). Never in `wrangler.jsonc`, never in this repository.

## Staging

`npm run deploy:staging` deploys `yondr-schedule-staging` (its own database and bucket; fictional people only,
`src/test-people.js`; a red ribbon; no email ever leaves it: the Outbox at `/__staging/outbox`). The end-to-end
tests reset it and sign in as the fictional people with a CI key (`X-Staging-Key`; only its SHA-256 is stored).
Owners make keys at `/__staging/`. Run them with `STAGING_TEST_SESSION_KEY=… E2E_CHROME=/usr/bin/google-chrome npm run e2e:staging`.

**The tests run on a pinned day** (26 Dec 2026): the sample library has fixed dates from December 2026 to January 2027,
so once real time passed them, moves and time-off tests failed. The end-to-end tests now pin "today" to
`TODAY` in `e2e/helpers.mjs` (16 Dec 2026): the server through the header `x-staging-today` (read only when
`STAGING = "1"`, in `src/index.js`), the browser by freezing its clock. Production ignores the header.

## Develop, test, deploy

```
npm ci
npm run check        # syntax, Wrangler safety, additive SQL, CSP, no personal emails or secrets, staging guard
npm test             # node --test through the real Worker: the engine acceptance test, API, guest sign-in
SEED_PATH=/path/to/schedule-seed.json npm test   # also checks the real seed's expected finals
npm run dev          # the staging twin on http://localhost:8787 (set DEV_EMAIL in .dev.vars, or --var)
npm run e2e          # Playwright against the local twin (375 / 768 / 1280 / 1440, light and dark)
npm run deploy:staging && npm run e2e:staging
npm run deploy       # production (check + test first)
```

The Worker bundles `public/` (`scripts/build-static.mjs`); no Workers static assets, so the sign-in is checked before
any file is served. Strict CSP: no inline scripts or styles; positions are set through the CSSOM.

## Follow-ups

- Email notifications (a round delivered, the morning a feedback day starts, a slipped date) and Slack: the in-app
  Inbox covers them for now. They need a `RESEND_API_KEY`.
- The feedback widget isn't embedded: comments are built in, and a guest couldn't use the widget (it needs a Yondr session).

## Tour

The Schedule's tutorial (owner, 13 Dec 2026; handbook 13 "Tours"): `public/js/tour.js` on the platform's one tour, `public/yondr-tour.js` and `yondr-tour.css`. The Schedule doesn't use the UI kit, but those two files are self-contained (the kit's tokens when present, their own brand values otherwise), so they are **vendored unchanged** (CI compares them with overyondr-website-v1) rather than adapted: one tour, fixed in one place. Shown **once, on a person's first visit**, tracked by login in D1 (`tour_progress`, SCHEMA_VERSION 4; `GET`/`POST /api/tour`, `src/tour.js`); Skip and Escape count as seen; the **?** in the header replays it (from another page it opens the timeline first). The four steps keep the earlier tour's words.

| # | Who | Title | Text |
| --- | --- | --- | --- |
| 1 | everyone | Change when | Drag a bar sideways to change when. |
| 2 | everyone | Change the order | Drag a name up or down to change the order. Dates reflow. |
| 3 | everyone | Open the details | Click any item to open details and comment. |
| 4 | editors | Careful with live work | Items in progress ask you to confirm twice. |
| 4 | everyone else | Moves become requests | Items in progress need the owner’s OK: your move becomes a request. |

A new feature: a step with `since: TOUR_VERSION + 1` and a bumped `TOUR_VERSION` (people who saw the tour get a mini
tour of only the new steps, once); `major: false` keeps it out of the full tour (put its text in Help). Staging resets
empty `tour_progress`, so test people start fresh; the tour's end-to-end spec covers the first visit, Skip, replay, the
mini tour after a version bump, a role step and the phone bottom card; other specs switch it off
(`localStorage['yondr-tour.off'] = '1'`).
