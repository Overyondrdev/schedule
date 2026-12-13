// Moving items on the timeline (owner, 12 Dec 2026): a viewer drags an item that hasn't started; the owner drags one in
// progress (second confirmation); a contributor's move of an item in progress becomes a request the owner approves;
// the keyboard; "Move…" on a phone. Screenshots (2x) go to E2E_SHOTS when it is set.
import { expect, test } from '@playwright/test';
import { computePlan } from '../public/js/engine.js';
import { P, pageAs, req, reset, settle } from './helpers.mjs';

const SHOTS = process.env.E2E_SHOTS || '';
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const opts = (extra = {}) => ({ deviceScaleFactor: SHOTS ? 2 : 1, ...extra });
test.beforeEach(async () => { await reset(); });

/** Drag an item's first bar sideways by `halves` half-days with the mouse; `during` runs while the button is down. */
async function dragBar(page, id, halves, during = null) {
  const row = page.locator(`.gscroll .gr[data-task="${id}"]`);
  const bar = row.locator('.gt[data-movable] > .bar:not(.ghost)').first();
  await bar.scrollIntoViewIfNeeded();
  const box = await bar.boundingBox();
  const gt = await row.locator('.gt').boundingBox();
  const slots = Number(await page.locator('.gscroll .gantt').getAttribute('data-slots'));
  const half = gt.width / slots / 2;
  const x = box.x + Math.min(8, box.width / 2);
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(x + (halves * half * i) / 6, y);
  await expect(row.locator('.drag-ghost')).toBeVisible();
  if (during) await during(row);
  await page.mouse.up();
}

test('a viewer drags an item that hasn’t started: preview, saved at once, in History under their name, the owner told', async ({ browser }) => {
  const page = await pageAs(browser, P.staff, opts());
  await page.goto('/');
  await settle(page);
  const before = (await req(page).get('/api/schedule')).plan.tasks.inf;
  await dragBar(page, 'inf', 4, async (row) => {
    await expect(row.locator('.drag-tip')).toContainText('Wed, Jan 27');
    await shot(page, '1-dragging-with-ghost');
  });
  const dlg = page.locator('dialog.move-dlg[open]');
  await expect(dlg).toContainText('Earliest start');
  await expect(dlg.locator('.imp-head')).toContainText('Product Infographic finishes');
  await expect(dlg.locator('.imp-net')).toContainText('Net:');
  await expect(dlg).toContainText('Saved at once, in History under your name');
  await shot(page, '2-preview');
  await dlg.getByRole('button', { name: 'Save and recalculate' }).click();
  await expect(page.locator('.toast').last()).toContainText('Saved and recalculated');
  const after = await req(page).get('/api/schedule');
  expect(after.tasks.find((t) => t.id === 'inf').earliest_start).toBe('2027-01-27');
  expect(after.plan.tasks.inf.final > before.final).toBeTruthy();
  const h = await req(page).get('/api/history?limit=1');
  expect(h.items[0].actor).toBe(P.staff);
  expect(h.items[0].summary).toContain('Moved');
  const owner = await pageAs(browser, P.owner);
  await owner.goto('/');
  await settle(owner);
  expect((await req(owner).get('/api/inbox')).items.some((n) => n.kind === 'moved')).toBeTruthy();
  // Escape cancels a drag: nothing moves.
  const rev = after.settings.revision;
  const row = page.locator('.gscroll .gr[data-task="how"]');
  const bar = row.locator('.gt[data-movable] > .bar').first();
  await bar.scrollIntoViewIfNeeded();
  const b = await bar.boundingBox();
  await page.mouse.move(b.x + 5, b.y + 5); await page.mouse.down(); await page.mouse.move(b.x + 60, b.y + 5); await page.mouse.move(b.x + 90, b.y + 5);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('dialog.move-dlg[open]')).toHaveCount(0);
  expect((await req(page).get('/api/schedule')).settings.revision).toBe(rev);
});

test('the owner drags an item in progress: the preview, then “Move it anyway?”', async ({ browser }) => {
  const page = await pageAs(browser, P.owner, opts());
  await page.goto('/');
  await settle(page);
  const before = (await req(page).get('/api/schedule')).plan.tasks.deck.final;
  await dragBar(page, 'deck', 4);
  const dlg = page.locator('dialog.move-dlg[open]');
  await expect(dlg.locator('.pills .pill')).toHaveText('In progress');
  await dlg.getByRole('button', { name: 'Continue' }).click();
  await expect(dlg).toContainText('This item is in progress. Move it anyway?');
  await expect(dlg.locator('.imp-net')).toContainText('Net:');
  await shot(page, '3-double-confirm');
  await dlg.getByRole('button', { name: 'Move it anyway' }).click();
  await expect(page.locator('.toast').last()).toContainText('Saved and recalculated');
  const s = await req(page).get('/api/schedule');
  const last = (await req(page).get('/api/history?limit=1')).items[0];
  expect(s.plan.tasks.deck.final > before, `${before} → ${s.plan.tasks.deck.final}: ${JSON.stringify(last.changes)}`).toBeTruthy();
  expect((await req(page).get('/api/history?limit=1')).items[0].summary).toContain('in progress, confirmed twice');
});

test('a contributor moves an item in progress: a request with a ghost bar; the owner approves it from Questions', async ({ browser }) => {
  const owner = await pageAs(browser, P.owner, opts());
  await owner.goto('/');
  await settle(owner);
  await req(owner).post('/api/tasks/inf/actuals', { phase: 'round1', event: 'delivered', date: '2027-01-26' });
  const maker = await pageAs(browser, P.maker, opts());
  await maker.goto('/');
  await settle(maker);
  const before = (await req(maker).get('/api/schedule')).plan.tasks.inf.final;
  await dragBar(maker, 'inf', 10);
  const dlg = maker.locator('dialog.move-dlg[open]');
  await expect(dlg).toContainText('the owner approves it first');
  await dlg.getByRole('button', { name: 'Continue' }).click();
  await expect(dlg).toContainText('Send this move to the owner?');
  await dlg.getByRole('button', { name: 'Send for approval' }).click();
  await expect(maker.locator('.toast').last()).toContainText('Sent to the owner');
  await expect(maker.locator('.gscroll .gr[data-task="inf"] .bar.ghost').first()).toBeVisible();
  await expect(maker.locator('.gscroll .gr[data-task="inf"] .chip.req')).toHaveText('Move requested');
  expect((await req(maker).get('/api/schedule')).plan.tasks.inf.final).toBe(before);
  await maker.locator('.gscroll .gr[data-task="inf"] .bar.ghost').first().scrollIntoViewIfNeeded();
  await shot(maker, '5-ghost-of-pending-move');

  await owner.goto('/questions');
  await settle(owner);
  const card = owner.locator('#moves .mv-card');
  await expect(card).toContainText('Mae Maker');
  await expect(owner.locator('.inbox .unread', { hasText: 'asks to move' })).toHaveCount(1);
  await shot(owner, '4-proposal-in-owner-inbox');
  await card.getByRole('button', { name: /Review/ }).click();
  const rv = owner.locator('dialog.move-dlg[open]');
  await expect(rv).toContainText('If you approve (recalculated now)');
  await expect(rv.locator('.imp-head')).toContainText('Product Infographic finishes');
  await rv.getByRole('button', { name: 'Approve and recalculate' }).click();
  await expect(owner.locator('.toast').last()).toContainText('Saved and recalculated');
  expect((await req(owner).get('/api/schedule')).plan.tasks.inf.final > before).toBeTruthy();
  expect((await req(maker).get('/api/inbox')).items[0].kind).toBe('move_approved');
});

test('keyboard: focus a bar, M, arrows, Enter, then the preview', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  await page.goto('/');
  await settle(page);
  const start = (await req(page).get('/api/schedule')).plan.tasks.tt.segments[0];
  const gt = page.locator('.gscroll .gr[data-task="tt"] .gt[data-movable]');
  await gt.focus();
  await page.keyboard.press('m');
  await expect(page.locator('#move-live')).toContainText('← →');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#move-live')).toHaveText(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d+/);
  await page.keyboard.press('Enter');
  const dlg = page.locator('dialog.move-dlg[open]');
  await expect(dlg.getByRole('button', { name: 'Save and recalculate' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.toast').last()).toContainText('Saved and recalculated');
  // Two half-days after where its bar started (the earliest start is now that half-day).
  const tt = (await req(page).get('/api/schedule')).tasks.find((t) => t.id === 'tt');
  const next = new Date(`${start.date}T12:00:00Z`); next.setUTCDate(next.getUTCDate() + (next.getUTCDay() === 5 ? 3 : 1));
  expect(tt.earliest_start).toBe(next.toISOString().slice(0, 10));
  expect(tt.earliest_start_half).toBe(start.off ? 1 : 0);
  // Up and down change the queue.
  const how = page.locator('.gscroll .gr[data-task="how"] .gt[data-movable]');
  await how.focus();
  await page.keyboard.press('m');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('#move-live')).toHaveText(/^#1 · \d+ dates? moves?$/);
  await page.keyboard.press('Enter');
  await expect(page.locator('dialog.move-dlg[open]')).toContainText('Now #1 in the queue');
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.move-dlg[open]')).toHaveCount(0);
});

test('phone (375 px): “Move…” in the detail panel, half-day steps, the preview', async ({ browser }) => {
  const page = await pageAs(browser, P.staff, opts({ viewport: { width: 375, height: 800 } }));
  await page.goto('/#item=res');
  await settle(page);
  await page.locator('dialog.drawer').getByRole('button', { name: 'Move…' }).click();
  const mp = page.locator('dialog.move-dlg[open]');
  await mp.getByRole('button', { name: 'Half a day later' }).click();
  await mp.getByRole('button', { name: 'Half a day later' }).click();
  await expect(mp.locator('output').first()).toHaveText('Later by 1 day');
  await expect(mp.locator('.impact .imp-net')).toBeVisible();
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(sideways).toBeLessThanOrEqual(0);
  await shot(page, '6-phone-move');
  await mp.getByRole('button', { name: 'Continue' }).click();
  await page.locator('dialog.move-dlg[open]').getByRole('button', { name: 'Save and recalculate' }).click();
  await expect(page.locator('.toast').last()).toContainText('Saved and recalculated');
});

test('dragging up or down changes the queue; another person’s lane is the owner’s', async ({ browser }) => {
  const page = await pageAs(browser, P.staff, { viewport: { width: 1280, height: 4000 } });
  await page.goto('/');
  await settle(page);
  const bar = page.locator('.gscroll .gr[data-task="how"] .gt[data-movable] > .bar').first();
  await bar.scrollIntoViewIfNeeded();
  const b = await bar.boundingBox();
  const above = await page.locator('.gscroll .gr[data-task="inf"]').boundingBox();
  await page.mouse.move(b.x + 5, b.y + 5);
  await page.mouse.down();
  await page.mouse.move(b.x + 5, b.y - 10);
  await page.mouse.move(b.x + 5, above.y + 8);
  await expect(page.locator('.gscroll .gr[data-task="inf"]')).toHaveClass(/drop-before/);
  await page.mouse.up();
  const dlg = page.locator('dialog.move-dlg[open]');
  await expect(dlg).toContainText('Now #1 in the queue');
  await dlg.getByRole('button', { name: 'Save and recalculate' }).click();
  await expect(page.locator('.toast').last()).toContainText('Saved and recalculated');
  expect((await req(page).get('/api/schedule')).tasks.find((t) => t.id === 'how').priority).toBe(1);
  // Into Tess's lane: refused for a viewer, before anything is sent.
  const resBar = page.locator('.gscroll .gr[data-task="res"] .gt[data-movable] > .bar').first();
  await resBar.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, 0));
  const tess = await page.locator('.gscroll .gr[data-task="gl"]').boundingBox();
  const b2 = await resBar.boundingBox();
  await page.mouse.move(b2.x + 5, b2.y + 5);
  await page.mouse.down();
  await page.mouse.move(b2.x + 5, b2.y - 10);
  await page.mouse.move(b2.x + 5, tess.y + 8, { steps: 4 });
  await expect(page.locator('.gscroll .gr[data-task="gl"]')).toHaveClass(/drop-no/);
  await page.mouse.up();
  await expect(page.locator('.toast').last()).toContainText('Only the schedule owner');
  await expect(page.locator('dialog.move-dlg[open]')).toHaveCount(0);
});

test('touch: press and hold a bar, then drag', async ({ browser }) => {
  const page = await pageAs(browser, P.staff, opts({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true }));
  await page.goto('/');
  await settle(page);
  const bar = page.locator('.gscroll .gr[data-task="inf"] .gt[data-movable] > .bar').first();
  await bar.scrollIntoViewIfNeeded();
  const b = await bar.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const x = b.x + Math.min(6, b.width / 2); const y = b.y + b.height / 2;
  await touch('touchStart', x, y);
  await page.waitForTimeout(650);
  for (let i = 1; i <= 6; i++) { await touch('touchMove', x + i * 6, y); await page.waitForTimeout(30); }
  await expect(page.locator('.gscroll .gr[data-task="inf"] .drag-ghost')).toBeVisible();
  await touch('touchEnd', x + 36, y);
  await expect(page.locator('dialog.move-dlg[open]')).toContainText('Earliest start');
});

test('straight on the timeline: a grip on hover, drag a name to reorder, and a click still opens the item', async ({ browser }) => {
  const page = await pageAs(browser, P.staff, opts({ viewport: { width: 1280, height: 1600 } }));
  await page.goto('/');
  await settle(page);
  await expect(page.locator('[data-reorder]')).toHaveCount(0);
  const name = page.locator('.gscroll .gr[data-task="how"] .gl-btn');
  await page.locator('.gscroll .gr[data-task="how"] .gt[data-movable] > .bar').first().scrollIntoViewIfNeeded();
  await name.hover();
  await expect(page.locator('.gscroll .gr[data-task="how"] .grip-h')).toHaveCSS('opacity', '1');
  expect(await name.evaluate((el) => getComputedStyle(el).cursor)).toBe('grab');
  await shot(page, '7-hover-grip');
  // A click without movement opens the item, from its name and from its bar.
  await name.click();
  await expect(page.locator('dialog.drawer h2')).toHaveText('"How it works" flyer');
  await page.keyboard.press('Escape');
  await page.locator('.gscroll .gr[data-task="res"] .gt[data-movable] > .bar').first().click();
  await expect(page.locator('dialog.drawer h2')).toHaveText('Research one-pager');
  await page.keyboard.press('Escape');
  // Drag the name up above "Product Infographic": the queue order, with the preview.
  const b = await name.boundingBox();
  const above = await page.locator('.gscroll .gr[data-task="inf"]').boundingBox();
  await page.mouse.move(b.x + 10, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 10, b.y - 8);
  await page.mouse.move(b.x + 10, above.y + 10, { steps: 4 });
  await expect(page.locator('.gscroll .gr[data-task="inf"]')).toHaveClass(/drop-before/);
  await expect(page.locator('.gscroll .gr[data-task="how"] .drag-tip')).toHaveText(/^#1 · \d+ dates? moves?$/);
  await shot(page, '8-mid-drag-name');
  await page.mouse.up();
  const dlg = page.locator('dialog.move-dlg[open]');
  await expect(dlg).toContainText('Now #1 in the queue');
  await expect(page.locator('dialog.drawer')).toHaveCount(0); // the drop didn't also open the item
  await dlg.getByRole('button', { name: 'Save and recalculate' }).click();
  await expect(page.locator('.toast').last()).toContainText('Saved and recalculated');
  expect((await req(page).get('/api/schedule')).tasks.find((t) => t.id === 'how').priority).toBe(1);
  // M on a focused name starts a keyboard move too.
  await page.locator('.gscroll .gr[data-task="res"] .gl-btn').focus();
  await page.keyboard.press('m');
  await expect(page.locator('#move-live')).toContainText('← →');
  await page.keyboard.press('Escape');
  // The timeline still scrolls sideways.
  const sc = page.locator('.gscroll');
  // (After a save the timeline redraws and scrolls back to today once; poll past that.)
  await expect.poll(() => sc.evaluate((el) => { el.scrollLeft = 400; return el.scrollLeft; })).toBeGreaterThan(0);
});

test('a vertical drag only reorders: the whole plan reflows live, finals land on the engine’s dates, the start isn’t set', async ({ browser }) => {
  const page = await pageAs(browser, P.staff, opts({ viewport: { width: 1280, height: 1600 } }));
  await page.goto('/');
  await settle(page);
  const s0 = await req(page).get('/api/schedule');
  const how0 = s0.tasks.find((t) => t.id === 'how');
  const bar = page.locator('.gscroll .gr[data-task="how"] .gt[data-movable] > .bar').first();
  await bar.scrollIntoViewIfNeeded();
  const b = await bar.boundingBox();
  const above = await page.locator('.gscroll .gr[data-task="inf"]').boundingBox();
  // Mostly up, with a sideways wobble: the axis locks to the queue.
  await page.mouse.move(b.x + 4, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 9, b.y - 10);
  await page.mouse.move(b.x + 30, above.y + 12, { steps: 5 });
  await expect(page.locator('.gscroll .gr[data-task="inf"]')).toHaveClass(/drop-before/);
  // The reflow: other rows show where the engine would put them, before anything is dropped.
  await expect(page.locator('.gscroll .gr.reflow[data-task="inf"] .reflow-bar').first()).toBeVisible();
  await expect(page.locator('.gscroll .gr[data-task="how"] .drag-tip')).toHaveText(/^#1 · \d+ dates move$/);
  await expect(page.locator('.gscroll .gr[data-task="how"] .bar.land:not(.reflow-bar)')).toHaveCount(0);
  await shot(page, '9-reorder-reflow');
  await page.mouse.up();
  const dlg = page.locator('dialog.move-dlg[open]');
  await expect(dlg).toContainText('Now #1 in the queue');
  await dlg.getByRole('button', { name: 'Save and recalculate' }).click();
  await expect(page.locator('.toast').last()).toContainText('Saved and recalculated');
  const s1 = await req(page).get('/api/schedule');
  const how1 = s1.tasks.find((t) => t.id === 'how');
  expect(how1.priority).toBe(1);
  expect(how1.earliest_start).toBe(how0.earliest_start);
  expect(how1.earliest_start_half).toBe(how0.earliest_start_half);
  // Every final is the engine's, computed here from the saved order.
  const expected = computePlan({ calendar: { holidays: s1.settings.holidays, flagged: s1.settings.flagged }, people: s1.people, tasks: s1.tasks, actuals: s1.actuals.filter((a) => a.status === 'confirmed') });
  const finals = (p) => Object.fromEntries(Object.entries(p.tasks).map(([id, t]) => [id, t.final]));
  expect(finals(s1.plan)).toEqual(finals(expected));
  expect(s1.plan.tasks.how.final < s0.plan.tasks.how.final).toBeTruthy();
  expect(s1.plan.tasks.inf.final > s0.plan.tasks.inf.final).toBeTruthy();
});

// The impact summary (public/js/impact.js): what is gained, what is affected, the net line, the details by lane.
const ishot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/impact-${name}.png` }); };

test('impact: moving an item later shows what it gains (others sooner) and what it affects, with the net line', async ({ browser }) => {
  const page = await pageAs(browser, P.owner, opts());
  await page.goto('/');
  await settle(page);
  await dragBar(page, 'inf', 10);
  const dlg = page.locator('dialog.move-dlg[open]');
  await expect(dlg.locator('.imp-head')).toHaveText(/^Product Infographic finishes \d+ working days? later \(Feb 1 → .+\)\.$/);
  await expect(dlg.locator('.imp-box.gain')).toContainText('What you gain');
  await expect(dlg.locator('.imp-box.gain')).toContainText(/other items? finish(es)? sooner/);
  await expect(dlg.locator('.imp-net')).toHaveText(/^Net: \d+ items? sooner by .+, \d+ items? later by .+\. Overall finish /);
  const details = dlg.locator('details.imp-all');
  await expect(details.locator('summary')).toHaveText(/See all date changes \(\d+\)/);
  await details.locator('summary').click();
  await expect(details.locator('h4.imp-lane').first()).toHaveText('Sam Rivers');
  await details.locator('summary').click();
  await ishot(page, '1-preview-gains-and-affects');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  // Moving an item earlier: it's the headline, the others it overtakes are what it affects, by lane.
  const row = page.locator('.gscroll .gr[data-task="how"]');
  await page.keyboard.press('Escape');
  await row.locator('.gl-btn').focus();
  await page.keyboard.press('m');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(dlg.locator('.imp-head')).toHaveText(/"How it works" flyer finishes \d+ working days? sooner/);
  await expect(dlg.locator('.imp-box.affect')).toContainText('What it affects');
  await expect(dlg.locator('.imp-box.affect .imp-lane').first()).toHaveText('Sam Rivers');
  await ishot(page, '2-reorder-sooner-with-affects');
});

test('impact: a tiny move says only this item moves; the phone stacks it calmly', async ({ browser }) => {
  const page = await pageAs(browser, P.staff, opts({ viewport: { width: 375, height: 800 } }));
  await page.goto('/#item=tt');
  await settle(page);
  await page.locator('dialog.drawer').getByRole('button', { name: 'Move…' }).click();
  const mp = page.locator('dialog.move-dlg[open]');
  await mp.getByRole('button', { name: 'A week later' }).click();
  await mp.getByRole('button', { name: 'Continue' }).click();
  const dlg = page.locator('dialog.move-dlg[open]');
  await expect(dlg.locator('.imp-only')).toHaveText('Only this item moves. Nothing else changes.');
  await expect(dlg.locator('.imp-box')).toHaveCount(0);
  await expect(dlg.locator('.imp-net')).toContainText('Overall finish');
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(sideways).toBeLessThanOrEqual(0);
  await ishot(page, '3-tiny-move-phone');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  // A bigger move on the phone: the boxes stack.
  await page.goto('/#item=inf');
  await settle(page);
  await page.locator('dialog.drawer').getByRole('button', { name: 'Move…' }).click();
  await page.locator('dialog.move-dlg[open]').getByRole('button', { name: 'A week later' }).click();
  await page.locator('dialog.move-dlg[open]').getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('dialog.move-dlg .imp-box.gain')).toBeVisible();
  const sideways2 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(sideways2).toBeLessThanOrEqual(0);
  await ishot(page, '4-phone-gains-and-affects');
});

test('impact: a move request shows the same summary in the owner’s inbox, recalculated when opened', async ({ browser }) => {
  const owner = await pageAs(browser, P.owner, opts());
  await owner.goto('/');
  await settle(owner);
  await req(owner).post('/api/tasks/inf/actuals', { phase: 'round1', event: 'delivered', date: '2027-01-26' });
  const maker = await pageAs(browser, P.maker, opts());
  await maker.goto('/');
  await settle(maker);
  await dragBar(maker, 'inf', 10);
  const dlg = maker.locator('dialog.move-dlg[open]');
  await dlg.getByRole('button', { name: 'Continue' }).click();
  await expect(dlg.locator('#mv-impact .imp-net')).toContainText('Net:');
  await dlg.getByRole('button', { name: 'Send for approval' }).click();
  await expect(maker.locator('.toast').last()).toContainText('Sent to the owner');
  await owner.goto('/questions');
  await settle(owner);
  await expect(owner.locator('.inbox .unread', { hasText: 'asks to move' })).toContainText('Net:');
  await owner.locator('#moves .mv-card').getByRole('button', { name: /Review/ }).click();
  const rv = owner.locator('dialog.move-dlg[open]');
  await expect(rv.locator('.imp-head')).toContainText('Product Infographic finishes');
  await expect(rv.locator('.imp-net')).toContainText('Overall finish');
  await ishot(owner, '5-move-request-in-owner-inbox');
});

// The brief tour (public/js/tour.js): once per person on first visit, four one-line steps on the real timeline, "?" again.
const tshot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/tour-${name}.png` }); };
for (const [label, viewport] of [['desktop', { width: 1280, height: 900 }], ['375', { width: 375, height: 800 }]]) {
  test(`tour (${label}): shown once, four steps on the real timeline, re-opened from "?"`, async ({ browser }) => {
    const page = await pageAs(browser, P.staff, opts({ viewport, tour: true }));
    await page.goto('/');
    await settle(page);
    const card = page.locator('.tour[role=dialog]');
    await expect(card).toBeVisible();
    const texts = ['Drag a bar sideways to change when.', 'Drag a name up or down to change the order. Dates reflow.', 'Click any item to open details and comment.', 'Items in progress need the owner’s OK: your move becomes a request.'];
    for (const [i, t] of texts.entries()) {
      await expect(card.locator('.tour-text')).toHaveText(t);
      await expect(card.locator('.tour-step')).toHaveText(`${i + 1} / 4`);
      await expect(page.locator('.tour-target')).toHaveCount(1);
      await expect(card.getByRole('button', { name: i === 3 ? 'Done' : 'Next' })).toBeFocused();
      await page.waitForTimeout(400);
      if (label === 'desktop' || i < 2) await tshot(page, `${label}-${i + 1}`);
      await card.getByRole('button', { name: i === 3 ? 'Done' : 'Next' }).click();
    }
    await expect(card).toHaveCount(0);
    await expect(page.locator('.tour-target')).toHaveCount(0);
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(sideways).toBeLessThanOrEqual(0);
    await page.reload();
    await settle(page);
    await expect(card).toHaveCount(0); // once only
    await page.locator('#tour-btn').click();
    await expect(card).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    // From another page, "?" goes to the timeline first.
    await page.goto('/history');
    await settle(page);
    await page.locator('#tour-btn').click();
    await expect(page.locator('#page-title')).toHaveText('Timeline');
    await expect(card).toBeVisible();
  });
}

// A page that is still loading never paints over the page the person went to (staging flake, 13 Dec 2026): History's
// list is held back until after "?" has opened the timeline, then released.
test('a slow page load does not paint over the page you moved to', async ({ browser }) => {
  const page = await pageAs(browser, P.staff, opts({ tour: true }));
  let release;
  const held = new Promise((r) => { release = r; });
  await page.route(/\/api\/history(\?|$)/, async (r) => { await held; await r.fallback(); });
  await page.goto('/history');
  await settle(page); // History's heading is on screen; its list is still loading
  await expect(page.locator('#page-title')).toHaveText('Every change');
  await page.locator('#tour-btn').click();
  await expect(page.locator('#page-title')).toHaveText('Timeline');
  const loaded = page.waitForResponse(/\/api\/history(\?|$)/);
  release();
  await loaded;
  await page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)); }));
  await expect(page.locator('#page-title')).toHaveText('Timeline');
  await expect(page.locator('.tour[role=dialog]')).toBeVisible();
  await expect(page.locator('.h-item')).toHaveCount(0);
});
