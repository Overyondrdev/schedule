// The dates header sticks under the app header while the page scrolls down (owner, 11 Dec 2026), and stays over the
// bar columns when the chart scrolls sideways. Timeline and Website V2, desktop and phone width.
import { expect, test } from '@playwright/test';
import { P, pageAs, reset, settle } from './helpers.mjs';

test.beforeAll(async () => { await reset(); });

const geometry = (page) => page.evaluate(() => {
  const r = (el) => el && el.getBoundingClientRect();
  const hw = document.querySelector('.ghwrap');
  const sc = document.querySelector('.gscroll');
  const corner = r(hw.querySelector('.gr .gl'));
  const hit = document.elementFromPoint(corner.left + 4, corner.top + corner.height / 2);
  return {
    top: r(document.querySelector('.top')).bottom,
    head: r(hw),
    stuck: document.querySelector('.gframe').classList.contains('stuck'),
    cornerOnTop: !!(hit && hit.closest('.ghwrap .gl')),
    headGt: r(hw.querySelector('.gt')),
    bodyGt: r(sc.querySelector('.gr:not(.ph) .gt')),
    headToday: r(hw.querySelector('.vl.today')),
    bodyToday: r(sc.querySelector('.vl.today')),
    headLeft: hw.scrollLeft,
    bodyLeft: sc.scrollLeft,
    vh: window.innerHeight,
  };
});

for (const width of [1280, 375]) {
  for (const path of ['/', '/v2']) {
    test(`dates header sticks and stays aligned on ${path} at ${width}px`, async ({ browser }) => {
      // Website V2 is a short chart: a short window so the page can scroll past its header.
      const page = await pageAs(browser, P.owner, { viewport: { width, height: path === '/v2' ? 420 : 800 } });
      await page.goto(path);
      await settle(page);
      // Scroll the page down into the rows.
      await page.evaluate(() => {
        const f = document.querySelector('.gframe').getBoundingClientRect();
        window.scrollTo(0, window.scrollY + f.top + Math.min(f.height / 2, 400));
      });
      await expect(page.locator('.gframe.stuck')).toHaveCount(1);
      let g = await geometry(page);
      expect(g.stuck).toBe(true);
      expect(Math.abs(g.head.top - g.top), 'header sits right under the app header').toBeLessThanOrEqual(1);
      expect(g.head.bottom).toBeLessThan(g.vh);
      // Compact on phones: the dates header never takes more than a fifth of the screen.
      if (width <= 640) expect(g.head.height).toBeLessThanOrEqual(g.vh / 5);
      expect(g.cornerOnTop, 'the top-left corner cell is above the dates and the lane labels').toBe(true);

      // Sideways: the header follows the rows, so its columns match the bars' columns.
      await page.locator('.gscroll').evaluate((el) => { el.scrollLeft = 0; });
      await page.locator('.gscroll').evaluate((el) => { el.scrollLeft = 260; });
      await expect.poll(async () => (await geometry(page)).headLeft).toBeGreaterThan(200);
      g = await geometry(page);
      expect(Math.abs(g.headLeft - g.bodyLeft)).toBeLessThanOrEqual(1);
      expect(Math.abs(g.headGt.left - g.bodyGt.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(g.headGt.width - g.bodyGt.width)).toBeLessThanOrEqual(1);
      if (g.headToday) expect(Math.abs(g.headToday.left - g.bodyToday.left)).toBeLessThanOrEqual(1);
      expect(g.cornerOnTop).toBe(true);
      expect(Math.abs(g.head.top - g.top)).toBeLessThanOrEqual(1);

      // Keyboard: the rows' region still takes focus and arrow keys scroll it, and the header follows.
      await page.locator('.gscroll').focus();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await expect.poll(async () => { const x = await geometry(page); return Math.abs(x.headLeft - x.bodyLeft); }).toBeLessThanOrEqual(1);
      await page.close();
    });
  }
}

test('a key date focused by keyboard in the header scrolls the rows with it', async ({ browser }) => {
  const page = await pageAs(browser, P.owner, { viewport: { width: 375, height: 800 } });
  await page.goto('/');
  await settle(page);
  const buttons = page.locator('.ghwrap button.evl');
  test.skip((await buttons.count()) === 0, 'no milestone buttons in this data');
  await page.locator('.gscroll').evaluate((el) => { el.scrollLeft = 0; });
  await buttons.last().focus();
  await expect.poll(async () => { const x = await geometry(page); return Math.abs(x.headLeft - x.bodyLeft); }).toBeLessThanOrEqual(1);
  await page.close();
});

test('print shows the header in place, not stuck', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  await page.goto('/');
  await settle(page);
  await page.emulateMedia({ media: 'print' });
  expect(await page.locator('.ghwrap').evaluate((el) => getComputedStyle(el).position)).toBe('static');
  await page.close();
});

test('timeline groups: Website V1.5 comes before the VP of Brand target windows (owner, 11 Dec 2026)', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  await page.goto('/');
  await settle(page);
  const titles = await page.locator('.gscroll .ph .ph-title').allTextContents();
  const website = titles.findIndex((t) => /^Website V1\.5/.test(t));
  const windows = titles.findIndex((t) => /target windows/i.test(t));
  expect(website, titles.join(' | ')).toBeGreaterThanOrEqual(0);
  expect(windows).toBeGreaterThan(website);
  await page.close();
});
