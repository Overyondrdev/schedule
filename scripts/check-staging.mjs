#!/usr/bin/env node
// Guard rails for the staging twin (run by `npm run check` and CI). Fails if:
//   - the PRODUCTION config (top level of wrangler.jsonc) has STAGING, STAGING_TEST_JWK or STAGING_TEST_PRIVATE_JWK
//     (they turn on the test sign-in, so production must never have them), or
//   - the staging environment could touch production or cost money: same Worker name, host, database or bucket, email
//     switched on, a cron, workers_dev / preview_urls not false,, or DEV_EMAIL anywhere.
import { experimental_readRawConfig } from 'wrangler';
import { stagingProblems } from './staging-rules.mjs';

const { rawConfig } = experimental_readRawConfig({ config: process.argv[2] || 'wrangler.jsonc' });
const problems = stagingProblems(rawConfig);
if (problems.length) {
  console.error(problems.map((x) => '✗ ' + x).join('\n'));
  process.exit(1);
}
console.log('check-staging: production has no staging settings; staging is separate from production');
