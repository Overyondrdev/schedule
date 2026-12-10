// End-to-end tests. Locally they start the staging twin on localhost with its own local database (`wrangler dev --env
// staging --local`, DEV_EMAIL on the command line, never stored). E2E_TARGET=staging runs them against
// https://staging-schedule.overyondrdev.com with a CI key instead. Traces and videos are off (they would record sessions).
import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { BASE, STAGING } from './helpers.mjs';

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['github']] : [['list']],
  use: {
    baseURL: BASE, trace: 'off', video: 'off', screenshot: 'off', viewport: { width: 1280, height: 900 },
    // E2E_CHROME=/path/to/chrome uses an installed Chrome instead of Playwright's download (e.g. a Claude cloud session).
    ...(process.env.E2E_CHROME ? { launchOptions: { executablePath: process.env.E2E_CHROME } } : {}),
  },
  ...(STAGING ? {} : {
    webServer: {
      command: 'npx wrangler dev --env staging --local --port 8787 --local-upstream localhost:8787 --var DEV_EMAIL:olive.owner@overyondr.com',
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      url: 'http://localhost:8787/robots.txt', reuseExistingServer: true, timeout: 120_000,
    },
  }),
});
