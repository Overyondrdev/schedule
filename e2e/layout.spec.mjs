// Layout at 375 / 768 / 1280 / 1440, light and dark: no sideways scroll, no clipped or overlapping text (the platform's
// layout check, e2e/layout.mjs). No feedback-widget strip: this app has none (comments are built in). Screenshots (2x) go to E2E_SHOTS when it is set, for the visual comparison with the
// reference page.
import { expect, test } from '@playwright/test';
import { expectCleanLayout } from './layout.mjs';
import { P, pageAs, reset, settle } from './helpers.mjs';

const WIDTHS = [375, 768, 1280, 1440];
const PAGES = ['/', '/today', '/table', '/v2', '/questions', '/history'];
const SHOTS = process.env.E2E_SHOTS || '';
test.beforeAll(async () => { await reset(); });

for (const scheme of ['light', 'dark']) {
  for (const width of WIDTHS) {
    test(`clean layout at ${width}px (${scheme})`, async ({ browser }) => {
      const page = await pageAs(browser, P.owner, { viewport: { width, height: 900 }, colorScheme: scheme });
      if (SHOTS) await page.context().close();
      const p = SHOTS ? await (await browser.newContext({ baseURL: page.context()._options?.baseURL, viewport: { width, height: 900 }, colorScheme: scheme, deviceScaleFactor: 2 })).newPage() : page;
      if (SHOTS) {
        const { signInAs } = await import('./helpers.mjs');
        await p.context().route(/https:\/\/auth\.overyondrdev\.com\/people-picker\.js/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
        await signInAs(p.context(), P.owner);
      }
      for (const path of PAGES) {
        await p.goto(path);
        await settle(p);
        const sideways = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(sideways, `${path} scrolls sideways at ${width}`).toBeLessThanOrEqual(0);
        await expectCleanLayout(p, `${path} at ${width}px (${scheme})`, { ignore: '.stg-ribbon, .gscroll, [data-layout-ignore]', tabStrip: { wide: 0, narrow: 0 } });
        if (SHOTS) await p.screenshot({ path: `${SHOTS}/${path === '/' ? 'timeline' : path.slice(1)}-${width}-${scheme}.png` });
      }
      if (SHOTS) {
        await p.goto('/#item=gl');
        await settle(p);
        await p.screenshot({ path: `${SHOTS}/detail-${width}-${scheme}.png` });
      }
    });
  }
}
