// yondr-schedule: the Yondr Brand Schedule, a private brand-asset delivery schedule, on https://schedule.overyondrdev.com.
//   /, /today, /table, /v2, /questions, /history, /members …  the app (one page, public/app.js); sign-in + access
//   /api/*                 the JSON API (./api.js; CSRF in ./http.js; roles in ./auth.js and ./api.js)
//   /files/<id>            files attached to rounds (people with access only; always downloaded)
//   GET /api/ops/health    Yondr Ops' deep check, X-Ops-Token header (no session, no personal data)
//   /signin                the sign-in page (./guest.js): Yondr staff → Google; guests enter their email address
//   /signin/<token>        an emailed one-time link (only with the optional email-confirmation setting)
//   POST /signout, /signed-out   end a guest device's sign-in (staff sign out at auth.overyondrdev.com)
//   /robots.txt, /brand/*, /pages.css   public static files (open-licence fonts, logos, the small pages' styles; no data)
//   /fonts/*               the licensed brand fonts (Exposure, Milling) from R2, people with access only (./yondr-fonts.js)
//   /__staging/*           the staging twin's tools (./staging.js); a plain 404 in production
// Static files are bundled into the script (src/static.generated.js, from public/), so sign-in is checked first.
import { setToday } from './clock.js';
import { handleApi } from './api.js';
import { accessFor, identify } from './auth.js';
import { serveFile } from './files.js';
import { guestEndedPage, hasGuestCookie, linkPage, requestSignIn, signedOutPage, signInPage, signOutGuest, useLink } from './guest.js';
import { COMMON, csrfProblem, HttpError, json } from './http.js';
import { notifyEditors } from './inbox.js';
import { opsHealth } from './ops.js';
import { noAccessPage } from './pages.js';
import { ensureSchema } from './schema.js';
import { isStaging, stagingRoute, withRibbon } from './staging.js';
import { FILES } from './static.generated.js';
import { record } from './store.js';
import { retry } from './util.js';
import { HUB_PREFIX } from './hub.js';
// The Yondr home's hub API (src/hub.js) lives on the binding-only entrypoint `Hub`: only a Worker with a service binding
// { entrypoint: "Hub" } reaches it; on the public host /api/hub/* is a plain 404.
export { Hub } from './hub.js';
import { serveFont } from './yondr-fonts.js';

const PUBLIC_FILE = /^\/(robots\.txt|pages\.css|brand\/[\w./-]+)$/;
const APP_FILE = /^\/(app\.(js|css)|yondr-(type|tour)\.css|yondr-tour\.js|js\/[a-z-]+\.js|manifest\.webmanifest|icon\.svg)$/;
// auth.overyondrdev.com: the shared people picker (Members → add someone). Nothing else from another host.
const PEOPLE = 'https://auth.overyondrdev.com';
const CSP = `default-src 'none'; script-src 'self' ${PEOPLE}; style-src 'self'; img-src 'self' data:; font-src 'self'; ` +
  `connect-src 'self' ${PEOPLE}; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;

function cacheControl(path, versioned) {
  if (path.startsWith('/brand/')) return 'public, max-age=2592000';
  if (path === '/index.html') return 'no-cache';
  if (APP_FILE.test(path)) return versioned ? 'private, max-age=31536000, immutable' : 'private, no-cache';
  return 'public, max-age=3600';
}
const bytesCache = new Map();
function fileBody(path, f) {
  if (f.text != null) return f.text;
  if (!bytesCache.has(path)) bytesCache.set(path, Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0)));
  return bytesCache.get(path);
}
function serveStatic(request, path) {
  const f = FILES[path];
  if (!f) return notFound();
  const headers = { ...COMMON, 'content-type': f.type, 'cache-control': cacheControl(path, new URL(request.url).searchParams.has('v')), etag: f.etag };
  if (path.endsWith('.html')) { headers['content-security-policy'] = CSP; headers['x-frame-options'] = 'DENY'; }
  if (request.headers.get('if-none-match') === f.etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === 'HEAD' ? null : fileBody(path, f), { headers });
}
function notFound() {
  return new Response('Not found', { status: 404, headers: { ...COMMON, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
}
const APP_ROUTE = /^\/(?:[a-z0-9-]+(?:\/[\w%.-]*)*)?$/i;
const asError = (e) => json({ error: e.message, ...e.extra }, e.status);

export default {
  async fetch(request, env, ctx) {
    // Staging only: the end-to-end tests pin "today" so the sample library's fixed dates don't expire (they failed on
    // 25 Dec 2026 once the sample's December dates had passed). Production ignores the header (STAGING is never set there).
    if (isStaging(env)) { const pin = request.headers.get('x-staging-today'); setToday(/^\d{4}-\d{2}-\d{2}$/.test(pin || '') ? pin : null); }
    const out = { renew: null };
    const res = await handle(request, env, ctx, out);
    // A guest's rolling session was renewed: the cookie's lifetime moves on with it.
    if (!out.renew) return res;
    const headers = new Headers(res.headers);
    headers.append('set-cookie', out.renew);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  },
};

async function handle(request, env, ctx, out) {
  {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const isApi = path.startsWith('/api/');
    const read = method === 'GET' || method === 'HEAD';
    try {
      if (read && PUBLIC_FILE.test(path)) return serveStatic(request, path);
      if (path.startsWith(HUB_PREFIX)) return notFound();
      await ensureSchema(env.DB);
      if (method === 'GET' && path === '/api/ops/health') return await opsHealth(request, env);

      // Guest sign-in (./guest.js): no session needed.
      const guestRecord = ({ email, summary }) => record(env, email, { action: 'guest.signin', scope: 'access', target_type: 'member', target_id: email, summary });
      const guestNotify = ({ email, name, device, how, id }) => notifyEditors(env, { kind: 'device', text: `${name || email} signed in with ${how} on a new device (${device}). Not expected? Sign the device out in Members.`, target_type: 'member', target_id: email, actor: email, comment_id: id });
      if (path === '/signin') {
        if (read) return await signInPage(request, env);
        if (method === 'POST') return await requestSignIn(request, env, ctx, { record: guestRecord, notify: guestNotify });
      }
      const link = path.match(/^\/signin\/([A-Za-z0-9_-]{20,80})$/);
      if (link) {
        if (read) return await linkPage(request, env, link[1]);
        if (method === 'POST') return await useLink(request, env, link[1], { record: guestRecord, notify: guestNotify });
        return notFound();
      }
      if (path === '/signout' && method === 'POST') return await signOutGuest(request, env);
      if (path === '/signed-out' && read) return await signedOutPage(request, env);

      const who = await identify(request, env).catch(() => null);
      if (who && who.renew) out.renew = who.renew;
      if (path === '/__staging' || path.startsWith('/__staging/')) return await stagingRoute(request, env, url, who ? who.email : null);

      if (!who) {
        if (hasGuestCookie(request) && !isApi) return await guestEndedPage(request, env);
        // Signed out: our sign-in page, which offers the Yondr Google sign-in (loginUrl) and the guest email box.
        if (!isApi && read) return new Response(null, { status: 302, headers: { location: `/signin?return=${encodeURIComponent(path + url.search)}`, 'cache-control': 'no-store' } });
        return json({ error: 'Please sign in.', login: 'https://auth.overyondrdev.com/login' }, 401);
      }
      const user = await retry(() => accessFor(env, who), { label: 'access' });
      if (!user) {
        if (isApi) return json({ error: 'You don’t have access to this schedule.' }, 403);
        return noAccessPage(who.email, { guest: who.via === 'guest' });
      }

      if (isApi) {
        const problem = csrfProblem(request, env);
        if (problem) return json({ error: problem }, 403);
        try {
          return read ? await retry(() => handleApi(request, env, path.slice(5), user), { label: `${method} ${path}` }) : await handleApi(request, env, path.slice(5), user);
        } catch (e) {
          if (e instanceof HttpError) return asError(e);
          throw e;
        }
      }
      if (!read) return json({ error: 'Method not allowed' }, 405);
      const file = path.match(/^\/files\/([\w-]{6,40})$/);
      if (file) {
        try { return await serveFile(env, file[1]); } catch (e) {
          if (e instanceof HttpError) return new Response(e.message, { status: e.status, headers: { ...COMMON, 'content-type': 'text/plain; charset=utf-8' } });
          throw e;
        }
      }
      // The brand fonts: only here, after the access check (members and guests); never on the signed-out pages
      // (/signin, /signed-out, no access), never a download (handbook 13 "Brand type").
      if (path.startsWith('/fonts/')) return (await serveFont(request, env, { signedIn: !!user })) || notFound();
      if (APP_FILE.test(path)) return serveStatic(request, path);
      if (path === '/index.html' || APP_ROUTE.test(path)) {
        const page = serveStatic(request, '/index.html');
        return isStaging(env) ? await withRibbon(page) : page;
      }
      return notFound();
    } catch (e) {
      console.error('request failed', method, path, e && e.stack);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  }
}
