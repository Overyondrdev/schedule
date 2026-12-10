// Small server-rendered pages (no access, guest invite, signed out). Same look as the app (public/pages.css), no inline
// styles or scripts (strict CSP).
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const PAGE_CSP = "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

/** A calm one-card page. `body` is trusted markup (callers escape what they interpolate). */
export function page({ title, heading, body, status = 200, headers = {} }) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow"><meta name="color-scheme" content="light dark"><title>${esc(title)} · Yondr Brand Schedule</title>
<link rel="stylesheet" href="/pages.css"></head>
<body class="pg"><main class="pg-card"><img class="pg-logo" src="/brand/yondr-dark-green.svg" alt="Yondr" width="104" height="25">
<p class="pg-eb">Brand Schedule</p><h1>${esc(heading)}</h1>${body}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': PAGE_CSP,
      'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'same-origin',
      ...headers,
    },
  });
}

/** Signed in, but not one of the people this schedule is shared with. */
export function noAccessPage(email, { guest = false } = {}) {
  const out = guest ? '<form method="post" action="/signout"><button class="pg-btn alt" type="submit">Sign out</button></form>'
    : '<a class="pg-btn alt" href="https://auth.overyondrdev.com/logout?return=https%3A%2F%2Foveryondrdev.com%2F">Sign out</a>';
  return page({
    title: 'No access', heading: 'You don’t have access to this page', status: 403,
    body: `<p>The Brand Schedule is shared with a small group, and <b>${esc(email)}</b> isn’t one of them.</p>
<p class="pg-muted">If you think you should have access, ask the VP of Brand to add you.</p>
<div class="pg-row"><a class="pg-btn" href="https://overyondrdev.com/">Go to the Dev Portal</a>${out}</div>`,
  });
}
