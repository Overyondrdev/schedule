// Sign-in and access: the platform's 302, the polite no-access page, and the guest's email sign-in and personal link
// (staging only: locally DEV_EMAIL signs every request in).
import { expect, request as pwRequest, test } from '@playwright/test';
import { BASE, CSRF, P, pageAs, proxy, req, reset, settle, STAGING } from './helpers.mjs';

test.beforeEach(async () => { await reset(); });

test('signed out: a 302 to the sign-in page, which offers Google for staff and the email box for guests', async ({ browser }) => {
  test.skip(!STAGING, 'locally DEV_EMAIL signs every request in');
  const ctx = await pwRequest.newContext({ baseURL: BASE, ...proxy });
  const res = await ctx.get('/', { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  expect(res.headers().location).toBe('/signin?return=%2F');
  expect((await ctx.get('/api/schedule')).status()).toBe(401);
  await ctx.dispose();
  const page = await pageAs(browser, null);
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Sign in with Google' })).toHaveAttribute('href', /^https:\/\/auth\.overyondrdev\.com\/login\?return=/);
  await expect(page.getByLabel('Your email address')).toBeVisible();
});

test('a Yondr account that isn’t on the schedule gets the polite no-access page', async ({ browser }) => {
  const page = await pageAs(browser, P.outsider);
  const res = await page.goto('/');
  expect(res.status()).toBe(403);
  await expect(page.getByRole('heading', { name: 'You don’t have access to this page' })).toBeVisible();
});

test('guest: signs in with their email, views and comments, never edits; the owner sees it and can sign the device out', async ({ browser }) => {
  test.skip(!STAGING, 'the guest flow needs the real sign-in (staging)');
  const g = await pageAs(browser, null, { viewport: { width: 375, height: 800 } });
  // Not on the list: the polite page. Yondr addresses: sent to Google.
  await g.goto('/signin');
  await g.getByLabel('Your email address').fill('someone@example.com');
  await g.getByRole('button', { name: 'Continue' }).click();
  await expect(g.getByText('This email doesn’t have access. Ask Chad’s team to add you.')).toBeVisible();
  await g.getByLabel('Your email address').fill(P.staff);
  await g.getByRole('button', { name: 'Continue' }).click();
  await expect(g.getByRole('heading', { name: 'Yondr accounts sign in with Google' })).toBeVisible();
  // On the list: signed in, on this host only.
  await g.goto('/table');
  await g.getByLabel('Your email address').fill(P.guest);
  await g.getByRole('button', { name: 'Continue' }).click();
  await settle(g);
  expect(new URL(g.url()).pathname).toBe('/table');
  const c = (await g.context().cookies()).find((x) => x.name === '__Host-yondr_schedule_guest');
  expect(c.httpOnly && c.secure && c.domain === new URL(BASE).hostname).toBeTruthy();
  const comment = await req(g).post('/api/comments', { target_type: 'task', target_id: 'gl', body: 'Lovely. Is the palette final?' });
  expect(comment.author).toBe(P.guest);
  expect((await req(g).raw.patch('/api/tasks/gl', { data: { priority: 1 }, headers: CSRF })).status()).toBe(403);
  // The owner: a new-device note, the sign-in in History, and a device sign-out.
  const owner = await pageAs(browser, P.owner);
  await owner.goto('/questions');
  await settle(owner);
  await expect(owner.locator('.inbox .unread', { hasText: 'signed in with their email address' })).toHaveCount(1);
  await owner.goto('/members');
  await settle(owner);
  await expect(owner.locator('#m-email')).toBeVisible();
  await owner.getByRole('button', { name: 'Sign out this device' }).first().focus();
  await owner.keyboard.press('Enter');
  await expect(owner.locator('.toast').last()).toContainText('signed out');
  await g.goto('/');
  await expect(g.getByRole('heading', { name: 'Please sign in again' })).toBeVisible();
});
