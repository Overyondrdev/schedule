// Repository checks (CI and before deploy): syntax, Wrangler safety rules, additive-only SQL, nothing hard-deleted,
// CSP-clean front end, no personal email addresses (this repository is public), no secrets. Exits non-zero with a list.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanRepo } from './secret-scan.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const problems = [];
const SKIP = new Set(['node_modules', '.git', '.wrangler', 'test-results', 'playwright-report', 'shots']);
function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    if (SKIP.has(n)) return [];
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const files = walk(ROOT).map((p) => relative(ROOT, p)).filter((p) => p !== 'src/static.generated.js' && p !== 'package-lock.json' && !p.startsWith('.dev.vars'));

// 1. Syntax
for (const f of files.filter((f) => /\.(m?js)$/.test(f))) {
  try { execFileSync(process.execPath, ['--check', join(ROOT, f)], { stdio: 'pipe' }); } catch (e) { problems.push(`${f}: syntax error\n${e.stderr}`); }
}

// 2. Wrangler config
const wr = readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8');
const wrCode = wr.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
if ((wr.match(/"workers_dev":\s*false/g) || []).length < 2) problems.push('wrangler.jsonc: workers_dev must be false (production and staging)');
if ((wr.match(/"preview_urls":\s*false/g) || []).length < 2) problems.push('wrangler.jsonc: preview_urls must be false (production and staging)');
if (/DEV_EMAIL/.test(wr)) problems.push('wrangler.jsonc: DEV_EMAIL must never be configured (local .dev.vars only)');
if (/(OWNER_EMAILS|ACCESS_EMAILS)"\s*:/.test(wr)) problems.push('wrangler.jsonc: OWNER_EMAILS and ACCESS_EMAILS are secrets, never variables');
for (const m of wrCode.matchAll(/"pattern":\s*"([^"]+)"/g)) {
  if (!/^(staging-)?schedule\.overyondrdev\.com$/.test(m[1])) problems.push(`wrangler.jsonc: unexpected route ${m[1]} (schedule / staging-schedule .overyondrdev.com only)`);
}
if (!/"YONDR_AUTH_PUBLIC_JWK"/.test(wr) || !/"ALLOWED_EMAIL_DOMAINS":\s*"overyondr\.com"/.test(wr)) problems.push('wrangler.jsonc: YONDR_AUTH_PUBLIC_JWK and ALLOWED_EMAIL_DOMAINS="overyondr.com" are required');
if (/"assets"\s*:\s*\{/.test(wr)) problems.push('wrangler.jsonc: no Workers static assets (files are bundled so the sign-in check runs first)');

// 3. The session verifier is an unchanged copy (CI also compares it byte for byte with the source of truth).
if (!readFileSync(join(ROOT, 'src/yondr-session.js'), 'utf8').includes('Source of truth: overyondr-website-v1/auth/src/session.js')) {
  problems.push('src/yondr-session.js: must be an unchanged copy of overyondr-website-v1/auth/src/session.js');
}

// 4. Additive-only data; nothing hard-deleted (archive / remove / revoke instead). DELETE only on the deps link table
//    and the sign-in rate-limit counters (old rows).
const DELETE_OK = new Set(['deps', 'signin_requests']);
const STAGING_ONLY_FILE = 'src/staging.js';
for (const f of files.filter((f) => f.startsWith('src/') && f.endsWith('.js') && f !== STAGING_ONLY_FILE)) {
  readFileSync(join(ROOT, f), 'utf8').split('\n').forEach((line, i) => {
    if (/^\s*\/\//.test(line)) return;
    if (/\bDROP\s+(TABLE|VIEW|INDEX|TRIGGER|COLUMN)/i.test(line)) problems.push(`${f}:${i + 1}: DROP is not allowed (schema changes are additive only)`);
    if (/\bALTER\s+TABLE\s+\w+\s+(RENAME|DROP)/i.test(line)) problems.push(`${f}:${i + 1}: renaming/dropping columns is not allowed`);
    for (const m of line.matchAll(/\bDELETE\s+FROM\s+([\w"]+)/gi)) {
      if (!DELETE_OK.has(m[1].replace(/"/g, ''))) problems.push(`${f}:${i + 1}: DELETE FROM ${m[1]} is not allowed (allowed: ${[...DELETE_OK].join(', ')})`);
    }
    if (/env\.FILES\.delete\(/.test(line)) problems.push(`${f}:${i + 1}: stored files are never deleted`);
  });
}
{
  const st = readFileSync(join(ROOT, STAGING_ONLY_FILE), 'utf8');
  if (!/export async function resetStaging\([^)]*\) \{\n\s*if \(!isStaging\(env\)\) throw/.test(st)) problems.push(`${STAGING_ONLY_FILE}: resetStaging must start with "if (!isStaging(env)) throw"`);
  if (!/export async function stagingRoute\([^)]*\) \{\n\s*if \(!isStaging\(env\)\) return/.test(st)) problems.push(`${STAGING_ONLY_FILE}: stagingRoute must start with "if (!isStaging(env)) return"`);
}
for (const f of files.filter((f) => f.startsWith('src/') && f.endsWith('.js') && f !== STAGING_ONLY_FILE && f !== 'src/sample.js')) {
  if (/from '\.\/sample\.js'/.test(readFileSync(join(ROOT, f), 'utf8'))) problems.push(`${f}: only src/staging.js may load the sample data`);
}
// The guest cookie is host-only (__Host- prefix, no Domain): no other overyondrdev.com site may ever receive it.
{
  const g = readFileSync(join(ROOT, 'src/guest.js'), 'utf8');
  if (!/GUEST_COOKIE = '__Host-/.test(g) || /Domain=/i.test(g)) problems.push('src/guest.js: the guest cookie must be __Host- prefixed with no Domain attribute');
}

// 5. Browser code: no inline scripts or style attributes (strict CSP); markup only through render().
const html = readFileSync(join(ROOT, 'public/index.html'), 'utf8');
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) problems.push('public/index.html: no inline <script> (CSP)');
if (/\sstyle=/i.test(html)) problems.push('public/index.html: no style="" attributes (CSP)');
for (const f of files.filter((f) => f.startsWith('public/') && f.endsWith('.js'))) {
  const t = readFileSync(join(ROOT, f), 'utf8');
  if (/\sstyle="/i.test(t)) problems.push(`${f}: no style="" attributes in rendered markup (CSP); set el.style from code instead`);
  // public/yondr-tour.js is the platform's tour (an unchanged copy, CI compares): its one innerHTML is a fixed template; text goes in with textContent.
  if (/\.innerHTML\s*=(?!=)/.test(t) && f !== 'public/js/core.js' && f !== 'public/yondr-tour.js') problems.push(`${f}: set markup with render() and the escaping html\`\` template (public/js/core.js)`);
  if (/\beval\(|new Function\(/.test(t)) problems.push(`${f}: no eval / new Function (CSP)`);
}

// 6. No personal email addresses anywhere (this repository is public): only the fictional people and placeholders.
const FICTIONAL = new Set(['schedule@overyondrdev.com', 'you@overyondr.com', 'name@overyondr.com', 'someone@overyondr.com', 'noreply@anthropic.com',
  'olive.owner@overyondr.com', 'mae.maker@overyondr.com', 'cy.staff@overyondr.com', 'out.sider@overyondr.com', 'gail.guest@example.com',
  'ada.owner@overyondr.com', 'ben.viewer@overyondr.com', 'dee.designer@overyondr.com', 'gus.guest@example.com', 'nob.ody@overyondr.com']);
const SQUARESPACE = /(squarespace-cdn\.com|static1\.squarespace\.com|assets\.squarespace\.com|sqspcdn\.com)/;
for (const f of files.filter((f) => /\.(m?js|json|jsonc|md|html|css|sql|yml|yaml|txt|toml|webmanifest|svg)$|CODEOWNERS$/.test(f))) {
  const text = readFileSync(join(ROOT, f), 'utf8');
  for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
    const e = m[0].toLowerCase();
    if (/@(example\.(com|org)|[\w-]+\.test)$/.test(e) && /^(someone|name|you|guest|designer)@/.test(e)) continue;
    if (!FICTIONAL.has(e) && !/^[\w.-]+@\d/.test(e) && !/\.(png|svg|js|woff2?)$/.test(e)) problems.push(`${f}: personal email address? ${e} (use a fictional one from scripts/check.mjs)`);
  }
  if (SQUARESPACE.test(text) && f !== 'scripts/check.mjs') problems.push(`${f}: references a Squarespace host`);
}

// 8. The licensed brand fonts (Exposure, Milling; 205TF) are served from R2 by src/yondr-fonts.js, never kept here:
// no 205TF font file anywhere in the repository or public/ (the repository is public). Both shared copies must be
// unchanged copies of overyondr-website-v1 scripts/shared (CI also compares them byte for byte).
for (const f of files) if (/(milling|205tf|exposure)[^/]*\.(otf|ttf|woff2?|eot)$/i.test(f)) problems.push(`${f}: licensed 205TF font files must never be in the repository (they are served from R2)`);
for (const [f, src] of [['src/yondr-fonts.js', 'fonts.js'], ['public/yondr-type.css', 'yondr-type.css'], ['public/yondr-tour.js', 'yondr-tour.js'], ['public/yondr-tour.css', 'yondr-tour.css']]) {
  if (!readFileSync(join(ROOT, f), 'utf8').includes(`Source of truth: overyondr-website-v1/scripts/shared/${src}`)) problems.push(`${f}: must be an unchanged copy of overyondr-website-v1/scripts/shared/${src}`);
}
// The signed-out pages (sign in, signed out, no access) keep the open-licence fonts: they must never name /fonts/.
for (const f of ['public/pages.css', 'src/guest.js', 'src/pages.js']) {
  if (/[("']\/fonts\/|yondr-type\.css/.test(readFileSync(join(ROOT, f), 'utf8'))) problems.push(`${f}: the signed-out pages must not load the licensed brand fonts`);
}

// 7. Secrets in tracked files.
problems.push(...scanRepo(ROOT).problems);

// One name, one meaning (25 Dec 2026, platform-wide after two real bugs: a reused CSS class laid the Asset Library's
// comments out side by side, and a second `function approveDialog` in Ops replaced the first so "Approve more spend"
// opened the wrong dialog). (a) A bare CSS class may not get two different `display` values in one stylesheet and
// @media context (scripts/css-conflicts.mjs). (b) A browser script may not declare the same top-level function twice
// (the later one silently replaces the earlier).
{
  const { layoutConflicts } = await import('./css-conflicts.mjs');
  const { readdirSync: rd, readFileSync: rf, statSync: st } = await import('node:fs');
  const { join: jn } = await import('node:path');
  const files = (d) => { const out = []; let names = []; try { names = rd(d); } catch { return out; } for (const n of names) { if (/node_modules|squarespace|vendor|generated/.test(n)) continue; const p = jn(d, n); if (st(p).isDirectory()) out.push(...files(p)); else out.push(p); } return out; };
  for (const f of files('public')) {
    if (f.endsWith('.css')) for (const c of layoutConflicts(rf(f, 'utf8'))) problems.push(`${f}:${c.second.line}: ${c.cls} is already "display: ${c.first.display}" at line ${c.first.line}${c.ctx ? ` (${c.ctx})` : ''}; this makes it "${c.second.display}" everywhere. Give the new component its own class, or scope the rule.`);
    if (/\.m?js$/.test(f)) {
      const seen = new Map();
      rf(f, 'utf8').split('\n').forEach((line, n) => {
        const m = /^( {2})function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(line);
        if (!m) return;
        if (seen.has(m[2])) problems.push(`${f}:${n + 1}: function ${m[2]} is already declared at line ${seen.get(m[2])}; the later one silently replaces it. Rename one.`);
        else seen.set(m[2], n + 1);
      });
    }
  }
}

if (problems.length) {
  console.error(problems.map((p) => '✗ ' + p).join('\n'));
  process.exit(1);
}
console.log(`check: ${files.length} files OK`);
