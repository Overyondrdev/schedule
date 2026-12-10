// Files attached to a round (private R2 bucket FILES, key files/<task>/<id>). Only people with access can download
// them, always as an attachment, under a sandboxing CSP. Stored files are never deleted (scripts/check.mjs).
import { bad, COMMON, notFound } from './http.js';
import { newId, nowIso } from './util.js';

export const MAX_BYTES = 50 * 1024 * 1024;
const SAFE_NAME = (s) => String(s || 'file').replace(/[^\w .()+-]/g, '_').slice(0, 120) || 'file';

export async function uploadFile(request, env, taskId, by) {
  const u = new URL(request.url);
  const name = SAFE_NAME(u.searchParams.get('name'));
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BYTES) throw bad('Files can be up to 50 MB. For bigger files, add a link instead.');
  const body = await request.arrayBuffer();
  if (!body.byteLength) throw bad('That file is empty.');
  if (body.byteLength > MAX_BYTES) throw bad('Files can be up to 50 MB. For bigger files, add a link instead.');
  const type = (request.headers.get('content-type') || 'application/octet-stream').split(';')[0].slice(0, 100);
  const id = newId();
  const key = `files/${taskId}/${id}`;
  await env.FILES.put(key, body, { httpMetadata: { contentType: type } });
  await env.DB.prepare('INSERT INTO files (id, task_id, r2_key, name, type, size, by_email, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(id, taskId, key, name, type, body.byteLength, by, nowIso()).run();
  return { id, name, size: body.byteLength, type };
}

export async function serveFile(env, id) {
  const f = await env.DB.prepare('SELECT * FROM files WHERE id = ?').bind(id).first();
  if (!f) throw notFound();
  const obj = await env.FILES.get(f.r2_key);
  if (!obj) throw notFound();
  return new Response(obj.body, {
    headers: {
      ...COMMON, 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${SAFE_NAME(f.name)}"`,
      'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'private, no-store', 'content-length': String(f.size),
    },
  });
}
