// The Brand Schedule's tour (public/js/tour.js on the platform's yondr-tour.js; handbook 13 "Tours"): once per person on
// the first visit, four one-line steps on the real timeline (a missing target is skipped), tracked by login; Skip counts
// as seen; "?" replays it (from another page it goes to the timeline first); viewers and editors get their own last
// step; a new step after a version bump is a mini tour, once; the phone bottom card. TOUR_SHOTS=dir saves screenshots.
import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { P, pageAs, reset, settle } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => { await reset(); }); // fresh test people: no tour seen yet
const SHOTS = process.env.TOUR_SHOTS;
async function shot(page, name, el) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(400);
  await (el || page).screenshot({ path: join(SHOTS, `${name}.png`) });
}
const card = (page) => page.locator('.yt-card');
const title = (page) => page.locator('.yt-title');
const BUMP = () => {
  let real;
  Object.defineProperty(window, 'YondrTour', {
    configurable: true,
    get() { return real; },
    set(v) {
      const create = v.create;
      real = { ...v, create: (cfg) => create({ ...cfg, version: cfg.version + 1,
        steps: [...cfg.steps, { id: 'e2e-new', target: '#tour-btn', title: 'Something new', body: 'A new feature, shown once to people who saw the tour.', since: cfg.version + 1, major: false }] }) };
    },
  });
};
const progress = async (page) => (await (await page.context().request.get('/api/tour?tour=schedule')).json());

test('viewer, first visit: four steps on the real timeline, once; "?" replays it, from another page too', async ({ browser }) => {
  const page = await pageAs(browser, P.staff, { tour: true, deviceScaleFactor: SHOTS ? 2 : 1 });
  await page.goto('/');
  await settle(page);
  await expect(card(page)).toBeVisible();
  const titles = ['Change when', 'Change the order', 'Open the details', 'Moves become requests'];
  const ring = await page.locator('.yt-ring').evaluate((e) => getComputedStyle(e).boxShadow);
  expect(ring).not.toMatch(/218, 255, 107/);
  for (const [i, t] of titles.entries()) {
    await expect(title(page)).toHaveText(t);
    await expect(page.locator('.yt-count')).toHaveText(`${i + 1} of 4`);
    await expect(page.locator('[data-yt-next]')).toBeFocused();
    if (i === 0) { await shot(page, 'schedule-step1-1280'); await shot(page, 'schedule-highlight', page.locator('.gscroll')); }
    if (i === 2) await shot(page, 'schedule-step3-1280');
    await page.locator('[data-yt-next]').click();
  }
  await expect(card(page)).toHaveCount(0);
  await expect.poll(async () => (await progress(page)).completed_at, { timeout: 10_000 }).toBeTruthy();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.reload();
  await settle(page);
  await page.waitForTimeout(800);
  await expect(card(page)).toHaveCount(0); // once only
  await page.locator('#tour-btn').click();
  await expect(card(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card(page)).toHaveCount(0);
  // From another page, "?" goes to the timeline first, even while that page is still loading: History's late answer
  // must not draw over the timeline (it did on staging's slower network; state.page / onPage in core.js). The delay
  // makes the race happen every time.
  let release;
  const held = new Promise((r) => { release = r; });
  await page.route('**/api/history*', async (r) => { await held; await r.continue(); });
  await page.goto('/history');
  await settle(page);
  await expect(page.locator('#main')).toContainText('Loading…');
  await page.locator('#tour-btn').click();
  await expect(page.locator('#page-title')).toHaveText('Timeline');
  const late = page.waitForResponse('**/api/history*');
  release();
  await late;
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))));
  await expect(page.locator('#page-title')).toHaveText('Timeline');
  await expect(card(page)).toBeVisible();
  await page.unroute('**/api/history*');
  await page.context().close();
});

test('editor: Skip counts as seen; the editor’s last step; a mini tour after a version bump, once', async ({ browser }) => {
  const page = await pageAs(browser, P.owner, { tour: true });
  await page.goto('/');
  await settle(page);
  await expect(card(page)).toBeVisible();
  await card(page).getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  await expect.poll(async () => (await progress(page)).seen_version, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  await page.locator('#tour-btn').click();
  await expect(title(page)).toHaveText('Change when');
  for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(200); }
  await expect(title(page)).toHaveText('Careful with live work');
  await page.keyboard.press('Escape');
  await page.context().addInitScript(BUMP);
  await page.reload();
  await settle(page);
  await expect(page.getByRole('dialog', { name: 'Something new' })).toBeVisible();
  await expect(page.locator('.yt-count')).toHaveText('New · 1 of 1');
  await card(page).getByRole('button', { name: 'Got it', exact: true }).click();
  await expect.poll(async () => (await progress(page)).seen_version, { timeout: 10_000 }).toBe(2);
  await page.context().close();
});

test('phone: a bottom (or top) card, no sideways scroll', async ({ browser }) => {
  const page = await pageAs(browser, P.maker, { tour: true, viewport: { width: 375, height: 800 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await page.goto('/');
  await settle(page);
  await expect(card(page)).toBeVisible();
  const box = await card(page).boundingBox();
  expect(box.y + box.height > 800 - 60 || box.y < 60).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await shot(page, 'schedule-phone-375');
  await card(page).getByRole('button', { name: 'Skip', exact: true }).click();
  await page.context().close();
});
