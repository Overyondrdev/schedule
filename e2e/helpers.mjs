// Shared by the end-to-end tests. Two targets:
//   local (default)   http://localhost:8787: the staging twin on your machine, local database. DEV_EMAIL signs you in;
//                     a dev_as cookie acts as each fictional person. No key needed.
//   staging           E2E_TARGET=staging STAGING_TEST_SESSION_KEY=… npm run e2e:staging: test sign-in with the CI key.
//                     Never the live site: these tests reset the database they run against.
import { expect, request as pwRequest } from '@playwright/test';
import { OUTSIDER, TEST_PEOPLE } from '../src/test-people.js';

export const STAGING = process.env.E2E_TARGET === 'staging';
export const BASE = (process.env.E2E_URL || (STAGING ? 'https://staging-schedule.overyondrdev.com' : 'http://localhost:8787')).replace(/\/+$/, '');
if (STAGING && !/^https:\/\/staging-[\w-]+\.overyondrdev\.com$/.test(BASE)) throw new Error(`e2e: ${BASE} is not a staging host`);
if (!STAGING && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) throw new Error(`e2e: ${BASE} is not local; use E2E_TARGET=staging`);
export const KEY = process.env.STAGING_TEST_SESSION_KEY || '';
if (STAGING && !KEY) throw new Error('e2e: set STAGING_TEST_SESSION_KEY (a staging CI key; README "Staging")');
export const P = { ...Object.fromEntries(Object.entries(TEST_PEOPLE).map(([k, p]) => [k, p.email])), outsider: OUTSIDER };
export const proxy = STAGING && process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
export const CSRF = { 'x-yondr-schedule': '1', origin: BASE };
const keyHeader = STAGING ? { 'x-staging-key': KEY } : {};

export async function reset() {
  const ctx = await pwRequest.newContext({ baseURL: BASE, ...proxy });
  const res = await ctx.post('/__staging/reset', { headers: keyHeader, data: {} });
  expect(res.status(), 'staging reset').toBe(200);
  await ctx.dispose();
}

export async function signInAs(context, email) {
  await context.clearCookies();
  if (STAGING) {
    const res = await context.request.post('/__staging/test-login', { headers: keyHeader, data: { as: email } });
    expect(res.status(), `test sign-in as ${email}`).toBe(200);
  } else {
    await context.addCookies([{ name: 'dev_as', value: email, url: BASE }]);
  }
}

/** A new page signed in as this person (the people picker, another site, is answered here). */
// The day the tests run on (US Pacific). The sample library (src/sample.js) has fixed dates from December 2026 to
// January 2027, so the tests pin "today": the server through the staging-only header (src/index.js), the browser by
// freezing its clock. 16 Dec 2026 is the last day the suite passed unpinned.
export const TODAY = '2026-12-16';
export const PIN = { 'x-staging-today': TODAY };
export async function pageAs(browser, email, { viewport = { width: 1280, height: 900 }, colorScheme = 'light', deviceScaleFactor = 1, tour = false, ...extra } = {}) {
  const context = await browser.newContext({ baseURL: BASE, viewport, colorScheme, deviceScaleFactor, ...extra, extraHTTPHeaders: { ...PIN, ...(extra.extraHTTPHeaders || {}) }, ...proxy });
  await context.clock.setFixedTime(new Date(`${TODAY}T18:00:00Z`)); // 10:00 Pacific
  // The first-visit tour (public/js/tour.js, the platform's yondr-tour.js) is off unless a test asks for it.
  if (!tour) await context.addInitScript(() => { try { localStorage.setItem('yondr-tour.off', '1'); } catch { /* none */ } });
  await context.route(/https:\/\/auth\.overyondrdev\.com\/people-picker\.js/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  if (email) await signInAs(context, email);
  const page = await context.newPage();
  page.on('pageerror', (e) => { throw e; });
  return page;
}

export const req = (page) => {
  const r = page.context().request;
  const j = async (res) => { expect(res.ok(), `${res.url()} → ${res.status()} ${await res.text()}`).toBeTruthy(); return res.json(); };
  return {
    get: async (path) => j(await r.get(path)),
    post: async (path, data) => j(await r.post(path, { data, headers: CSRF })),
    patch: async (path, data) => j(await r.patch(path, { data, headers: CSRF })),
    raw: r,
  };
};

/** Wait for the app to draw a page. */
export async function settle(page) {
  await expect(page.locator('#main .boot')).toHaveCount(0);
  await expect(page.locator('#page-title')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}
