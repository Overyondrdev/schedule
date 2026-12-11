// The brand fonts (Exposure, Milling; 205TF): served from the read-only YONDR_FONTS bucket at /fonts/*, only to people
// with access to the schedule (members and signed-in guests), only known files, never as a download
// (src/yondr-fonts.js; handbook 13 "Brand type"). The signed-out pages keep the open-licence fonts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { YONDR_FONT_FILES } from '../src/yondr-fonts.js';
import { call, cookieFrom, fakeR2, GUEST, NOBODY, seeded, VIEWER } from './helpers.js';

const FONT = '/fonts/205tf-milling-triplex1mm-98ffbd27.woff2';

async function envWithFonts() {
  const fonts = fakeR2();
  for (const f of YONDR_FONT_FILES) await fonts.put(f.slice(1), new Uint8Array([119, 79, 70, 50]));
  fonts.get = ((get) => async (key) => { const o = await get(key); return o && { ...o, httpEtag: '"f"' }; })(fonts.get);
  return seeded({ YONDR_FONTS: fonts });
}

function assertFont(r) {
  assert.equal(r.status, 200);
  assert.equal(r.res.headers.get('content-type'), 'font/woff2');
  assert.equal(r.res.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(r.res.headers.get('access-control-allow-origin'), null);
  assert.equal(r.res.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.equal(r.res.headers.get('content-disposition'), null);
}

test('a member gets a brand font, same-origin and cached for good; never as an attachment', async () => {
  const env = await envWithFonts();
  assertFont(await call(env, FONT, { as: VIEWER }));
});

test('a signed-in guest gets the fonts too (after the schedule’s own access check)', async () => {
  const env = await envWithFonts();
  const r = await call(env, '/signin', { method: 'POST', as: null, csrf: false, form: { email: GUEST, next: '/' }, headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/140', 'cf-connecting-ip': '198.51.100.9' } });
  assert.equal(r.status, 303);
  assertFont(await call(env, FONT, { as: null, cookie: cookieFrom(r.res) }));
});

test('signed out: the sign-in redirect; staff without access: the no-access page; never the font', async () => {
  const env = await envWithFonts();
  const out = await call(env, FONT, { as: null });
  assert.equal(out.status, 302);
  assert.match(out.res.headers.get('location'), /^\/signin\?return=/);
  const nobody = await call(env, FONT, { as: NOBODY });
  assert.equal(nobody.status, 403);
  assert.notEqual(nobody.res.headers.get('content-type'), 'font/woff2');
  // The type stylesheet is behind the access check as well.
  assert.equal((await call(env, '/yondr-type.css', { as: null })).status, 302);
});

test('unknown files, other methods and a missing bucket answer 404 (or 405)', async () => {
  const env = await envWithFonts();
  assert.equal((await call(env, '/fonts/205tf-milling-other.woff2')).status, 404);
  assert.equal((await call(env, '/fonts/')).status, 404);
  assert.equal((await call(env, FONT, { method: 'POST' })).status, 405);
  assert.equal((await call(await seeded(), FONT)).status, 404);
});

test('the app loads the shared type stylesheet first; every font it names is one the Worker serves', async () => {
  const env = await envWithFonts();
  const page = (await call(env, '/')).text;
  const typeAt = page.search(/<link rel="stylesheet" href="\/yondr-type\.css\?v=[0-9a-f]{16}">/);
  assert.ok(typeAt > 0 && typeAt < page.indexOf('href="/app.css'), 'yondr-type.css before app.css');
  const css = await call(env, '/yondr-type.css');
  assert.equal(css.status, 200);
  assert.match(css.res.headers.get('content-type'), /text\/css/);
  const urls = [...css.text.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(urls.length >= 10);
  for (const u of urls) assert.ok(YONDR_FONT_FILES.includes(u), u);
  for (const m of page.matchAll(/<link rel="preload" href="([^"]+)" as="font"/g)) assert.ok(YONDR_FONT_FILES.includes(m[1]), m[1]);
  // Fonts are same-origin, so the CSP's font-src 'self' covers them.
  assert.match(readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'), /font-src 'self';/);
});

test('the sign-in page (signed out) keeps the open-licence fonts', async () => {
  const env = await envWithFonts();
  const r = await call(env, '/signin', { as: null });
  assert.equal(r.status, 200);
  assert.doesNotMatch(r.text, /["(]\/fonts\/|yondr-type\.css/);
  assert.doesNotMatch((await call(env, '/pages.css', { as: null })).text, /\(\/fonts\/|Yondr (Exposure|Milling)/);
});
