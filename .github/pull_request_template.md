## What changed

## Who is affected
<!-- The VP of Brand (Editor), the designers, viewers, the guest, or nobody yet. -->
Affects:

## Checks
- [ ] `npm run check`, `npm test`, `npm run deploy:dry` and `npm run e2e` pass
- [ ] The engine still reproduces the seed's expected finals (`npm test`; with `SEED_PATH` for the real seed)
- [ ] Deployed to staging (`npm run deploy:staging`) and `npm run e2e:staging` is green
- [ ] Schema changes are additive (`IF NOT EXISTS` / `ADDED_COLUMNS`, `SCHEMA_VERSION` bumped); nothing is deleted
- [ ] Sign-in and access on every request; only the Editor edits the schedule (moves: README "Moving items"); CSRF unchanged (or explained here)
- [ ] Every drag has a keyboard alternative; checked at 375 px and desktop, light and dark, keyboard only
- [ ] README / CLAUDE.md updated
- [ ] No secrets, personal email addresses or schedule content (the real seed stays out of this public repository)
