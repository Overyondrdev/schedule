// The HANDOFF's "Done when" checks in a real browser, plus comments and the owner's adjust-from-a-thread flow.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { P, pageAs, req, reset, settle } from './helpers.mjs';

const SEED = JSON.parse(readFileSync(new URL('../test/fixtures/seed-fictional.json', import.meta.url), 'utf8'));
test.beforeEach(async () => { await reset(); });

test('the seed loads and the engine reproduces every expected final date', async ({ browser }) => {
  const page = await pageAs(browser, P.staff);
  await page.goto('/');
  await settle(page);
  const s = await req(page).get('/api/schedule');
  const finals = Object.fromEntries(s.tasks.filter((t) => t.kind === 'asset').map((t) => [t.name, s.plan.tasks[t.id].final]));
  expect(finals).toEqual(SEED.expected_output_for_tests.finals);
  await expect(page.locator('.gr[data-task="gl"] .due')).toHaveText('Final Mar 4 – Mar 9');
});

test('capacity is quiet: a small chip on the VP of Brand lane for the Editor only; nothing loud, nothing late', async ({ browser }) => {
  const owner = await pageAs(browser, P.owner);
  await owner.goto('/');
  await settle(owner);
  await expect(owner.getByRole('alert')).toHaveCount(0);
  const chip = owner.locator('.ph .chip.cap');
  await expect(chip).toHaveText('Over capacity Dec 14–Jan 15');
  await chip.click();
  await expect(owner.locator('dialog.dlg')).toContainText('30.5 days of work planned for 18 working days');
  await owner.keyboard.press('Escape');
  await expect(owner.getByText(/behind baseline|working days? late|later than requested/i)).toHaveCount(0);
  await expect(owner.locator('.flag, .alert')).toHaveCount(0);
  const staff = await pageAs(browser, P.staff);
  await staff.goto('/');
  await settle(staff);
  await expect(staff.locator('.chip.cap')).toHaveCount(0);
  await expect(staff.getByText(/over capacity|overbooked/i)).toHaveCount(0);
  // Requested vs planned is hidden from the menu, and its page goes to the timeline.
  await expect(staff.getByRole('link', { name: 'Requested vs planned' })).toBeHidden();
  await staff.goto('/table');
  await settle(staff);
  await expect(staff.locator('#page-title')).toHaveText('Timeline');
});

test('Today shows each person’s morning and afternoon from the engine, feedback days and closed days', async ({ browser }) => {
  const page = await pageAs(browser, P.staff);
  await page.goto('/today?date=2027-01-06');
  await settle(page);
  const tess = page.locator('.today-card', { hasText: 'Tess Tomlin' });
  await expect(tess.locator('.halves')).toContainText('Morning');
  await expect(tess.locator('.halves div', { hasText: 'Morning' })).toContainText('Colour palette, Round 1');
  await expect(tess.locator('.halves div', { hasText: 'Afternoon' })).toContainText('Social Share Template, Round 1');
  await expect(tess).toContainText('In feedback (no designer time)');
  await expect(page.locator('.today-card', { hasText: 'Sam Rivers' })).toContainText('Not started yet');
  await page.goto('/today?date=2026-12-25');
  await settle(page);
  await expect(page.locator('.today-card').first()).toContainText('Office closed');
  await page.getByRole('button', { name: 'Next working day' }).click();
  await expect(page.locator('#page-title')).toHaveText('Monday, January 4');
});

test('marking a round delivered late shifts the asset and its dependants, and it shows in History', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  await page.goto('/#item=entm');
  await settle(page);
  const before = (await req(page).get('/api/schedule')).plan.tasks;
  const drawer = page.locator('dialog.drawer');
  await drawer.getByRole('button', { name: 'Mark delivered' }).first().click();
  await drawer.locator('#af-date').fill('2027-02-10');
  await drawer.locator('#af-link').fill('https://drive.example/studio-round-1');
  await drawer.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.toast').last()).toContainText('final dates moved');
  const after = (await req(page).get('/api/schedule')).plan.tasks;
  expect(after.entm.final > before.entm.final).toBeTruthy();
  expect(after.comm.final > before.comm.final).toBeTruthy();
  await drawer.getByRole('tab', { name: 'History' }).click();
  await expect(drawer.locator('.h-item').first()).toContainText('Round 1 delivered Feb 10');
  await expect(drawer.locator('.h-moves').first()).toBeVisible();
});

test('reordering a lane previews the ripple, then saves (keyboard only)', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  await page.goto('/');
  await settle(page);
  // The dialog is the accessible alternative under the lane's menu (items are dragged straight on the timeline).
  await page.locator('.ph .lane-menu summary').first().click();
  await page.locator('[data-reorder="tess"]').click();
  const dlg = page.locator('dialog.dlg');
  await expect(dlg.locator('.ripple')).toContainText('No dates move');
  const up = dlg.getByRole('button', { name: 'Move Full brand guidelines up' });
  for (let i = 0; i < 4; i++) { await up.focus(); await page.keyboard.press('Enter'); }
  await expect(dlg.locator('.ripple')).toContainText('final dates move');
  await expect(dlg.locator('.ripple li', { hasText: 'Full brand guidelines' }).locator('.delta.earlier')).toBeVisible();
  await dlg.getByRole('button', { name: 'Save new order' }).click();
  await expect(page.locator('.toast').last()).toContainText('Saved and recalculated');
  const h = await req(page).get('/api/history?limit=1');
  expect(h.items[0].summary).toContain('Reordered Tess Tomlin’s queue');
});

test('a question with an @mention; the owner adjusts the item from the thread and it resolves with a link', async ({ browser }) => {
  const staff = await pageAs(browser, P.staff);
  await staff.goto('/#item=booth');
  await settle(staff);
  const d = staff.locator('dialog.drawer');
  await d.getByRole('tab', { name: /Comments/ }).click();
  await d.locator('select[name=part]').selectOption('round2');
  const box = d.locator('.composer textarea').first();
  await box.fill('Could round 2 be shorter? @Oli');
  await expect(d.locator('.mention-list li').first()).toContainText('Olive Owner');
  await box.press('Enter');
  await box.pressSequentially('thanks');
  await d.getByRole('button', { name: 'Post' }).click();
  await expect(d.locator('.thread .mention')).toHaveText('@Olive Owner');

  const owner = await pageAs(browser, P.owner);
  await owner.goto('/questions');
  await settle(owner);
  await expect(owner.locator('.q-card')).toContainText('Could round 2 be shorter?');
  await expect(owner.locator('.flag-card')).toHaveCount(0);
  await expect(owner.locator('.inbox .unread', { hasText: 'mentioned you' })).toHaveCount(1);
  await owner.getByRole('button', { name: 'Adjust this item' }).click();
  const od = owner.locator('dialog.drawer');
  await expect(od.locator('.about')).toContainText('Could round 2 be shorter?');
  await od.locator('input[name=e2]').fill('0.5');
  await expect(od.locator('.ripple')).toBeVisible();
  await od.getByRole('button', { name: 'Save and resolve' }).click();
  await expect(owner.locator('.toast').last()).toContainText('The question is resolved');
  await od.getByRole('tab', { name: /Comments/ }).click();
  await od.locator('.resolved-list summary').click();
  await expect(od.locator('.resolved-note a', { hasText: 'see the change' })).toBeVisible();
});

test('a designer proposes "delivered" on their own lane; the owner confirms with one click', async ({ browser }) => {
  const maker = await pageAs(browser, P.maker);
  await maker.goto('/#item=inf');
  await settle(maker);
  const d = maker.locator('dialog.drawer');
  await expect(d.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await d.getByRole('button', { name: 'I delivered this' }).first().click();
  await d.locator('#af-date').fill('2027-01-27');
  await d.locator('#af-link').fill('https://drive.example/infographic-r1');
  await d.getByRole('button', { name: 'Send to the owner' }).click();
  await expect(maker.locator('.toast').last()).toContainText('The owner will confirm it');

  const owner = await pageAs(browser, P.owner);
  await owner.goto('/');
  await settle(owner);
  await expect(owner.locator('.note-line').first()).toContainText('1 delivery to confirm');
  await owner.locator('.note-line [data-open="inf"]').click();
  await owner.locator('dialog.drawer').getByRole('button', { name: 'Confirm' }).click();
  await expect(owner.locator('.toast').last()).toContainText('Saved and recalculated');
});

test('viewers can read everything and comment, but not edit', async ({ browser }) => {
  const page = await pageAs(browser, P.staff);
  await page.goto('/#item=gl');
  await settle(page);
  await expect(page.locator('dialog.drawer').getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await expect(page.locator('[data-reorder]')).toHaveCount(0);
  const r = await req(page).raw.patch('/api/tasks/gl', { data: { priority: 1 }, headers: { 'x-yondr-schedule': '1', origin: page.url().replace(/\/[^/]*$/, '') } });
  expect(r.status()).toBe(403);
});

test('the owner sets a designer’s time off in Settings: ripple preview, the lane waits it out, Today says Away', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  await page.goto('/settings');
  await settle(page);
  const before = (await req(page).get('/api/schedule')).plan.tasks;
  const form = page.locator('form.person-form[data-person="tess"]');
  await form.getByLabel(/Time off/).fill('2026-12-21 to 2026-12-23');
  await expect(form.locator('.ripple')).toContainText('final dates move');
  await form.getByRole('button', { name: 'Save Tess Tomlin' }).click();
  await expect(page.locator('.toast').last()).toContainText('final dates moved');
  const s = await req(page).get('/api/schedule');
  expect(s.people.find((p) => p.id === 'tess').time_off).toEqual(['2026-12-21', '2026-12-22', '2026-12-23']);
  expect(s.plan.tasks.booth.final > before.booth.final).toBeTruthy();
  await page.goto('/');
  await settle(page);
  await expect(page.locator('.ph .chip.away')).toHaveText('Away Dec 21–Dec 23');
  await page.goto('/today?date=2026-12-22');
  await settle(page);
  await expect(page.locator('.today-card', { hasText: 'Tess Tomlin' })).toContainText('Away (time off)');
  const h = await req(page).get('/api/history?limit=1');
  expect(h.items[0].summary).toContain('Changed time off for Tess Tomlin');
});
