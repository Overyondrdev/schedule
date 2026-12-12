# Yondr Brand Schedule

The brand-asset delivery schedule as a live tool, at **https://schedule.overyondrdev.com** (private to four people).
Every date comes from the data and a scheduling engine. When a round is delivered, feedback comes back late or a
priority changes, the plan recalculates, and the change is kept in History. The VP of Brand edits; the others view,
comment and ask questions on any item.

One Cloudflare Worker (`yondr-schedule`), D1 `yondr-schedule`, private R2 `yondr-schedule` (files attached to rounds),
the Yondr Google sign-in for staff and an email sign-in for guests. Staging twin: https://staging-schedule.overyondrdev.com.
Platform rules: the [overyondrdev.com Handbook](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/handbook/README.md).

## What it does

| Page | What |
| --- | --- |
| **Timeline** (`/`) | The Gantt chart: one lane per person (Tom, VP of Brand, Sr. Brand Designer), target windows, Website V1.5 and waiting on others. It has the HANDOFF key, a key-dates row (today, milestones, office closed) and labels that stay visible while you scroll sideways. The dates header (week scale and key dates) sticks under the app header while you scroll down and follows the bars sideways (owner, 11 Dec 2026; compact on phones; Website V2 too). Groups run in the order set in Settings → Timeline groups (Website V1.5 before the target windows, owner, 11 Dec 2026); Today and the CSV follow it. Zoom levels, jump to today, print, CSV. Quiet notes only: deliveries to confirm (Editor) and assets that can't be scheduled. **Capacity** is a small "Over capacity" chip on the lane, for the Editor only; click it to see the weeks. |
| **Detail panel** | Click any row: owner, effort, priority, dependencies (both ways), requested vs planned, the path (Round 1 → Feedback 1 → Round 2 → Feedback 2 → Final) with each round's delivered date and file or link, notes, comments and history. The Editor edits here, with a live **ripple** (which final dates move, and by how much) before saving. |
| **Today** (`/today`, `?date=`) | Per person, for any date: what they work on in the **morning and afternoon** (the engine's half-day allocation), what's due or delivered that day, and which assets are **in feedback** (no designer time). Waiting on others is secondary. Weekends and office closures say so. |
| **Requested vs planned** (`/table`) | **Hidden** (owner, 11 Dec 2026): only the owner sees it, and only with Settings → "Show Requested vs planned" on (off by default). Without it, nobody (owner included) receives requested dates or variances from the API. |
| **Website V2** (`/v2`) | The separate 10-week plan, with two review days on each phase and the high-end range on Build. |
| **Questions** (`/questions`) | The owner's inbox: every unresolved comment (with **Adjust this item**) and personal notifications (mentions, replies, proposals, new guest devices). No pre-filled "open items" (owner: "this is day 1 and everything is up for debate"). |
| **History** (`/history`) | Every change: who, what, when, and the dates it moved. Access changes (members, guest sign-ins, devices) are for the Editor only. |
| **Members**, **Settings** | Editor only: who has access and their role, guest devices; the calendar (holidays, flagged days), people and lanes (incl. each person's **time off**), the order of the timeline groups, key dates, new items, the baseline, "Show Requested vs planned", seed import, CSV. |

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
| **Editor** | `OWNER_EMAILS` (secret): the VP of Brand | Everything: edit any item, reorder queues, record deliveries and feedback, confirm proposals, calendar, members |
| **Contributor** | A member with a lane (set in Members) | View and comment; on their own lane, **propose** "delivered" (the Editor confirms with one click) and attach a file or link to a round. Never changes dates or plan data |
| **Viewer** | Every other member | View everything; comment and ask questions on any item (an asset or one of its rounds or feedback windows, a key date, a V2 phase, an open item) |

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
    who knows a guest's email address can view and comment as them**. They can never edit. Every guest sign-in is in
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
v2_phases, open_items (no longer shown or imported), plan_cache, history, comments, inbox, signin_links, guest_sessions, signin_requests, imports.

**Seed import** (Settings → Import a seed, or `POST /api/import`, Editor only): the handoff's `schedule-seed.json`,
optionally wrapped as `{ "seed": …, "extras": { "done_segments": {...}, "sections": {...},
"section_order": [...] } }`. It is idempotent: the same file twice is a no-op, and rows that already exist are never
overwritten. Without a session (first setup), `node scripts/import-seed.mjs <seed.json> [--extras extras.json]` runs the
same import with `wrangler d1 execute --remote` (`--env staging`, `--local`, `--dry-run`); production was seeded this
way on 10 Dec 2026. **The real seed is not in this repository** (it holds internal plans; this repository is public).
`test/fixtures/seed-fictional.json` is a fictional copy with the same structure, efforts, dates and dependencies. The
reference scheduler gives the same finals on it.

## API (all `/api/*`; changes need `X-Yondr-Schedule: 1` and this site's Origin)

`GET me`, `GET schedule` (data + plan + comment counts) · `POST tasks`, `PATCH tasks/<id>` (with optional
`resolve_comment`), `POST tasks/<id>/archive|restore` · `PUT lanes/<person>/order` · `PATCH people/<id>` (incl. `time_off`: a list of dates) ·
`POST tasks/<id>/actuals` (delivered / feedback_received / feedback_late / attachment) ·
`POST actuals/<id>/confirm|decline|withdraw` · `POST tasks/<id>/files?name=` (raw body, ≤ 50 MB), `GET /files/<id>` ·
`PATCH settings` (incl. `show_requested`, `guest_email_confirmation`) · `POST baseline` · `POST milestones`,
`PATCH milestones/<id>` · `PATCH v2/<id>` · `PATCH sections/<key>` · `PUT sections/order` (the groups' order, Editor) · `GET history` · `POST import` · `GET export.csv` ·
`GET|POST comments`, `PATCH comments/<id>`, `POST comments/<id>/resolve|reopen|remove` · `GET questions` ·
`GET inbox`, `POST inbox/read` · `GET|POST members`, `PATCH members/<email>`, `POST members/<email>/remove|restore`,
`POST devices/<id>/revoke` · `GET ops/health` (Yondr Ops, `X-Ops-Token`, `{ ok, db_ms }` only).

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
