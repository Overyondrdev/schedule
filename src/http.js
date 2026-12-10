// Request rules. The app is same-origin only: no CORS header is ever sent, so other sites can't read anything.
//   CSRF  every state-changing request (anything but GET/HEAD/OPTIONS) to /api/ must carry X-Yondr-Schedule: 1 (a
//         custom header a cross-site form can't send) AND an Origin equal to this site's own origin
//         (http://localhost / 127.0.0.1 also allowed while running locally with DEV_EMAIL).
//   Forms outside /api/ (redeeming an invite, signing out a guest device) need the same-origin Origin header.
export const CSRF_HEADER = 'x-yondr-schedule';
export const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const LOCAL_ORIGIN_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

export function isAllowedOrigin(origin, request, env = {}) {
  if (!origin || typeof origin !== 'string') return false;
  if (origin === new URL(request.url).origin && origin.startsWith('https://')) return true;
  return !!env.DEV_EMAIL && LOCAL_ORIGIN_RE.test(origin) && LOCAL_ORIGIN_RE.test(new URL(request.url).origin);
}

/** null if the request may change state, otherwise the reason it may not. */
export function csrfProblem(request, env, { header = true } = {}) {
  if (SAFE_METHODS.has(request.method)) return null;
  if (header && request.headers.get(CSRF_HEADER) !== '1') return 'Missing X-Yondr-Schedule header.';
  if (!isAllowedOrigin(request.headers.get('origin'), request, env)) return 'Origin not allowed.';
  return null;
}

export const COMMON = {
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

export function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status, headers: { ...COMMON, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });
}

export class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.name = 'HttpError'; this.status = status; this.extra = extra; }
}
export const bad = (msg, extra) => new HttpError(400, msg, extra);
export const forbidden = (msg = 'Only the schedule owner can change the schedule.') => new HttpError(403, msg);
export const notFound = (msg = 'Not found.') => new HttpError(404, msg);
export const conflict = (msg, extra) => new HttpError(409, msg, extra);

export async function readJson(request) {
  const b = await request.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw bad('Send a JSON object.');
  return b;
}
