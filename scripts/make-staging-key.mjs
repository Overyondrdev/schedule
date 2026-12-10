#!/usr/bin/env node
// Make the staging twin's test sign-in key pair (handbook: PLATFORM.md §9 "The test sign-in"). Run once by an owner
// or the hub, never in CI:
//   node scripts/make-staging-key.mjs            writes the PUBLIC key into wrangler.jsonc (env.staging STAGING_TEST_JWK)
//                                                and sets the PRIVATE key as the staging Worker secret
//                                                STAGING_TEST_PRIVATE_JWK (piped to `wrangler secret put`, never shown)
//   node scripts/make-staging-key.mjs --local    the same, but the private key goes to .dev.vars.staging (git-ignored),
//                                                for `npm run dev` on your own machine only
// The private key is never printed, written to a tracked file or committed. Commit the wrangler.jsonc change.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const local = process.argv.includes('--local');
const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = await crypto.subtle.exportKey('jwk', publicKey);
const priv = await crypto.subtle.exportKey('jwk', privateKey);
const kid = `yondr-staging-test-${new Date().toISOString().slice(0, 10)}-${Buffer.from(crypto.getRandomValues(new Uint8Array(3))).toString('hex')}`;
const pubJwk = JSON.stringify({ kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y, kid });
const privJwk = JSON.stringify({ kty: priv.kty, crv: priv.crv, x: priv.x, y: priv.y, d: priv.d, kid });

const cfgPath = join(ROOT, 'wrangler.jsonc');
const cfg = readFileSync(cfgPath, 'utf8');
const re = /("STAGING_TEST_JWK":\s*)"(?:[^"\\]|\\.)*"/;
if (!re.test(cfg)) throw new Error('STAGING_TEST_JWK not found in wrangler.jsonc');
writeFileSync(cfgPath, cfg.replace(re, `$1${JSON.stringify(pubJwk)}`));
console.log(`wrangler.jsonc: STAGING_TEST_JWK set (kid ${kid}).`);

if (local) {
  const p = join(ROOT, '.dev.vars.staging');
  const base = existsSync(join(ROOT, '.dev.vars')) ? readFileSync(join(ROOT, '.dev.vars'), 'utf8').replace(/^STAGING_TEST_PRIVATE_JWK=.*\n?/m, '') : '';
  writeFileSync(p, `${base.trimEnd()}\nSTAGING_TEST_PRIVATE_JWK=${JSON.stringify(privJwk)}\n`.replace(/^\n/, ''));
  console.log('.dev.vars.staging: private key written (git-ignored, this machine only).');
} else {
  execFileSync('npx', ['wrangler', 'secret', 'put', 'STAGING_TEST_PRIVATE_JWK', '--env', 'staging'], { cwd: ROOT, input: privJwk, stdio: ['pipe', 'inherit', 'inherit'] });
  console.log('Staging secret STAGING_TEST_PRIVATE_JWK set. Commit wrangler.jsonc and deploy staging.');
}
