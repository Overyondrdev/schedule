// Sending email: only the optional guest email confirmation (owner setting guest_email_confirmation, off by default). Transport, in order:
//   resend      when the RESEND_API_KEY secret is set (the platform's usual email service; overyondrdev.com verified)
//   cloudflare  the `send_email` binding EMAIL (Cloudflare Email Routing on overyondrdev.com). It delivers ONLY to
//               destination addresses verified in Email Routing (Cloudflare emails the person once to confirm). The
//               binding has no address list in wrangler.jsonc (this repository is public); the schedule's own guest
//               allowlist decides who is ever sent anything.
//   off         nothing to send with (logged).
// Staging never sends: messages go to the staging Outbox (/__staging/outbox).
import { captureEmails, isStaging } from './staging.js';

const FROM = 'schedule@overyondrdev.com';
const FROM_NAME = 'Yondr Brand Schedule';

export function mailTransport(env) {
  if (isStaging(env)) return 'outbox';
  if (env.RESEND_API_KEY) return 'resend';
  if (env.EMAIL && typeof env.EMAIL.send === 'function') return 'cloudflare';
  return 'off';
}

/** Send one email. Never throws: { ok, transport, error? }. */
export async function sendMail(env, { to, subject, text, html, kind = null }) {
  const transport = mailTransport(env);
  try {
    if (transport === 'outbox') { await captureEmails(env, [{ to, subject, text, html, kind }]); return { ok: true, transport }; }
    if (transport === 'off') return { ok: false, transport, error: 'no email transport is set up' };
    if (transport === 'resend') {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: `${FROM_NAME} <${FROM}>`, to: [to], subject, text, html }),
      });
      if (!res.ok) return { ok: false, transport, error: `Resend answered ${res.status}` };
      return { ok: true, transport };
    }
    await env.EMAIL.send({ from: { email: FROM, name: FROM_NAME }, to, subject, text, html });
    return { ok: true, transport };
  } catch (e) {
    console.error('email failed', transport, String((e && e.message) || e));
    return { ok: false, transport, error: String((e && e.message) || e).slice(0, 200) };
  }
}
