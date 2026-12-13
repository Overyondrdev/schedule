# schedule — instructions for Claude

**Start with the [overyondrdev.com Handbook](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/handbook/README.md)**:
the single source of truth for the platform. Read
[docs/PLATFORM.md](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/PLATFORM.md) before changing
sign-in, deploys, DNS or Cloudflare settings, and
[docs/OPERATIONS.md](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/OPERATIONS.md) for how
sessions work.

The Yondr Brand Schedule: Worker `yondr-schedule` on **schedule.overyondrdev.com**, D1 `yondr-schedule`, private R2
`yondr-schedule`. Private to four people (the VP of Brand edits; two Yondr staff and one external guest view and
comment). README.md has every feature, the engine, sign-in, roles, data, API, secrets and staging.

## Where things live
| Path | What |
| --- | --- |
| `public/js/engine.js` | The scheduling engine (port of the handoff's reference scheduler): Worker and browser share it |
| `src/index.js` | Routing, sign-in gate, access check, static files, CSP |
| `src/auth.js` | Who is signed in (Yondr session, guest device, staging test person, local DEV_EMAIL) and their access |
| `src/guest.js`, `src/mail.js` | Guest sign-in by email address (owner's decision), rolling device sessions, rate limit; optional email confirmation |
| `src/api.js` | The API; roles enforced here; every plan change goes through `commit()` |
| `public/js/moves.js`, `src/moves.js`, `public/js/drag.js` | Moving items: the shared rules, the API (moves and move requests), the drag/keyboard/Move… UI |
| `src/store.js` | Loading data, the stored plan (`plan_cache`), commit with history and moved dates, import statements |
| `src/importer.js` | Seed → records (idempotent ids) |
| `src/comments.js`, `src/inbox.js`, `src/members.js`, `src/files.js`, `src/ops.js` | Comments and questions, inbox, members and devices, round files, Ops health |
| `src/staging.js`, `src/sample.js`, `src/test-people.js` | The staging twin (STAGING = "1" only), its fictional sample and people |
| `public/` | The app (plain ES modules, `public/js/*`), bundled into the Worker by `scripts/build-static.mjs` |
| `test/`, `test/fixtures/seed-fictional.json` | `node --test` (fake D1); the fictional seed with its expected finals |
| `e2e/` | Playwright (local twin or staging). `e2e/layout.mjs` is a byte-identical copy of V1's `scripts/layout.mjs` |

## Rules
- **The engine reproduces the seed's expected finals exactly** (`test/engine.test.js`; with `SEED_PATH` for the real
  seed). Port, don't reinvent: behaviour changes need the owner's say-so and new expected outputs.
- **The Editor (OWNER_EMAILS) edits the schedule.** Contributors propose deliveries on their own lane and attach
  files or links; everyone comments. **Moving items** (owner, 12 Dec 2026; `public/js/moves.js`, `src/moves.js`, README
  "Moving items"): anyone with access moves an item that isn't in progress; an item in progress is moved by the Editor
  after a second confirmation, or through a move request the Editor approves; delivered items never; reassigning is
  the Editor's. Enforced in the Worker; the page only hides.
- **Sign-in on everything** except `/robots.txt`, `/pages.css`, `/brand/*`, `/signin`, `/signed-out` and the
  token-only `GET /api/ops/health`. Signed-out pages → 302 to `/signin`, API → 401. `workers_dev` and
  `preview_urls` stay `false`. No Cloudflare Access fallback.
- **Keep `src/yondr-session.js` byte-identical** to `overyondr-website-v1/auth/src/session.js` (CI compares).
- **Brand fonts** (handbook 13 "Brand type"): `src/yondr-fonts.js` and `public/yondr-type.css` are unchanged copies of
  overyondr-website-v1 `scripts/shared/` (CI compares). Font files never in this repository; `/fonts/*` is served from
  R2 (`YONDR_FONTS`) only after the access check. The signed-out pages (`pages.css`) keep the open-licence fonts.
- **Guests** (owner's decision, README "Sign-in"): email address only, guest members only, never @overyondr.com;
  host-only `__Host-` cookie, hashed, rolling 90 days, revocable; every sign-in in History and the Editor's Inbox.
  Don't widen it (no other hosts, no staff via the email box, no edit rights beyond moving items like every member).
- **CSRF**: every change needs `X-Yondr-Schedule: 1` and the site's own Origin; forms outside /api/ check Origin.
- **Data is additive** (`IF NOT EXISTS`, `ADDED_COLUMNS`, bump `SCHEMA_VERSION`); nothing hard-deleted; files never
  deleted. DELETE only on `deps` and old `signin_requests` rows (`scripts/check.mjs`).
- **Never commit** secrets, personal email addresses, or the real schedule seed (this repository is public). Tests and
  staging use the fictional people and the fictional seed.
- Front end: no inline scripts or `style=`; render with `html`/`render()` from `public/js/core.js`; brand tokens in
  `public/app.css` (brand type Exposure + Milling from the shared `public/yondr-type.css`, the handoff palette; Lichen never as text on light); light and dark;
  every drag has a keyboard alternative; works at 375 px; `prefers-reduced-motion`.
  A page that awaits the network takes `onPage()` (core.js) first and doesn't render once the person has left it.
- No runtime dependencies (ask first). Dev dependencies: `wrangler`, `@playwright/test`. Keep `public/` < 1 MB.
- **Docs move with code**: README.md, and the handbook in overyondr-website-v1 when the platform picture changes.

## How to ship a change
1. Branch from `main` (`feature/<name>`, `fix/<thing>`).
2. `npm ci`, `npm run check`, `npm test`, `npm run deploy:dry`, `npm run e2e`. All must pass.
3. Staging first: `npm run deploy:staging`, then `npm run e2e:staging`.
4. PR into `main` with `.github/pull_request_template.md`. Never push or force-push `main`.
5. Merge when ready (OPERATIONS.md §2), then `npm run deploy` and check https://schedule.overyondrdev.com (signed out →
   302 to `/signin`; the timeline loads). Ask first for DNS/Access, domains, new secrets and deleting data.
