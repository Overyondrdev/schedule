// The staging guard rails as pure functions (no Node imports), shared by scripts/check-staging.mjs and the tests.
// `cfg` is the RAW wrangler.jsonc, parsed (production at the top level, the twin under env.staging).
export const STAGING_ONLY = ['STAGING', 'STAGING_TEST_JWK', 'STAGING_TEST_PRIVATE_JWK'];
// The licensed brand fonts (read only, shared by every signed-in tool; src/yondr-fonts.js).
export const SHARED_FONTS = { binding: 'YONDR_FONTS', bucket_name: 'yondr-v1-licensed-fonts' };

/** Problems with a parsed wrangler config: string[] (empty = fine). */
export function stagingProblems(cfg) {
  const p = [];
  const vars = cfg.vars || {};
  for (const k of STAGING_ONLY) if (k in vars) p.push(`production vars must not contain ${k} (it turns on the staging test sign-in)`);
  if ('DEV_EMAIL' in vars) p.push('production vars must not contain DEV_EMAIL');
  if (cfg.workers_dev !== false || cfg.preview_urls !== false) p.push('production needs workers_dev = false and preview_urls = false');
  const st = cfg.env && cfg.env.staging;
  if (!st) return [...p, 'env.staging is missing'];
  const sv = st.vars || {};
  if (sv.STAGING !== '1') p.push('env.staging.vars.STAGING must be "1"');
  if ('DEV_EMAIL' in sv) p.push('env.staging vars must not contain DEV_EMAIL (local .dev.vars only)');
  if (!sv.STAGING_TEST_JWK) p.push('env.staging.vars.STAGING_TEST_JWK (public key) is missing: run node scripts/make-staging-key.mjs');
  else if (/"d"\s*:/.test(sv.STAGING_TEST_JWK)) p.push('env.staging.vars.STAGING_TEST_JWK must be the PUBLIC key (it has "d")');
  else if (sv.YONDR_AUTH_PUBLIC_JWK && JSON.parse(sv.STAGING_TEST_JWK).kid === JSON.parse(sv.YONDR_AUTH_PUBLIC_JWK).kid) p.push('the staging test key must have its own kid');
  if (!sv.YONDR_AUTH_PUBLIC_JWK || sv.YONDR_AUTH_PUBLIC_JWK !== vars.YONDR_AUTH_PUBLIC_JWK) p.push('env.staging.vars.YONDR_AUTH_PUBLIC_JWK must be the real sign-in key (as in production)');
  if (sv.EMAIL_ENABLED === 'on') p.push('env.staging must not send email (EMAIL_ENABLED off; the Outbox keeps messages)');
  if ('RESEND_API_KEY' in sv) p.push('env.staging must not have a Resend key');
  if (st.workers_dev !== false || st.preview_urls !== false) p.push('env.staging needs workers_dev = false and preview_urls = false');
  if (!st.name || st.name === cfg.name) p.push('env.staging needs its own Worker name');
  const hosts = (r) => (r || []).map((x) => (typeof x === 'string' ? x : x.pattern));
  for (const h of hosts(st.routes)) {
    if (hosts(cfg.routes).includes(h)) p.push(`env.staging must not use the production host ${h}`);
    if (!/^staging-[a-z0-9-]+\.overyondrdev\.com$/.test(h)) p.push(`env.staging host ${h} must be staging-<name>.overyondrdev.com`);
  }
  const dbs = (c) => (c.d1_databases || []).flatMap((d) => [d.database_name, d.database_id]);
  if (!(st.d1_databases || []).length) p.push('env.staging needs its own database');
  for (const d of dbs(st)) if (dbs(cfg).includes(d)) p.push(`env.staging must not use the production database ${d}`);
  // The brand fonts bucket is the one bucket both may bind: fonts only, read only, as YONDR_FONTS (handbook 13 "Brand type").
  const shared = (b) => b.binding === SHARED_FONTS.binding && b.bucket_name === SHARED_FONTS.bucket_name;
  const buckets = (c) => (c.r2_buckets || []).filter((b) => !shared(b)).map((b) => b.bucket_name);
  if (!buckets(st).length) p.push('env.staging needs its own bucket');
  for (const b of buckets(st)) if (buckets(cfg).includes(b)) p.push(`env.staging must not use the production bucket ${b}`);
  for (const b of [...(cfg.r2_buckets || []), ...(st.r2_buckets || [])]) {
    if (b.bucket_name === SHARED_FONTS.bucket_name && !shared(b)) p.push(`${SHARED_FONTS.bucket_name} may only be bound as ${SHARED_FONTS.binding}`);
  }
  if (st.triggers && (st.triggers.crons || []).length) p.push('env.staging must have no cron triggers');
  return p;
}
