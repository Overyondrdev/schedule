// Yondr Ops' deep check: GET /api/ops/health with X-Ops-Token = the OPS_HEALTH_TOKEN secret. One read; { ok, db_ms }
// only (no personal data); otherwise 401. No session.
import { json } from './http.js';

async function sameToken(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const p = new Uint8Array(x); const q = new Uint8Array(y);
  let d = 0;
  for (let i = 0; i < p.length; i++) d |= p[i] ^ q[i];
  return d === 0;
}

export async function opsHealth(request, env) {
  const token = request.headers.get('x-ops-token') || '';
  if (!env.OPS_HEALTH_TOKEN || token.length < 16 || !(await sameToken(token, env.OPS_HEALTH_TOKEN))) return json({ error: 'Unauthorized' }, 401);
  const t = Date.now();
  try {
    await env.DB.prepare('SELECT COUNT(*) AS n FROM tasks').first();
    return json({ ok: true, db_ms: Date.now() - t });
  } catch {
    return json({ ok: false, db_ms: Date.now() - t }, 503);
  }
}
