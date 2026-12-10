// The in-app Inbox: mentions, replies, questions for the Editor, proposals to confirm, new guest devices.
// No email: this tool has no sending key yet (README "Follow-ups"). Writes never fail the change they follow.
import { owners } from './auth.js';
import { nowIso, quietly } from './util.js';

export async function notifyPeople(env, emails, { kind, text, target_type = null, target_id = null, comment_id = null, actor = null }) {
  const to = [...new Set(emails.filter((e) => e && e !== actor))];
  if (!to.length) return;
  await quietly('inbox', () => env.DB.batch(to.map((email) => env.DB.prepare(
    'INSERT INTO inbox (email, kind, text, target_type, target_id, comment_id, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(email, kind, String(text).slice(0, 400), target_type, target_id, comment_id, actor, nowIso()))));
}

/** The Editors: OWNER_EMAILS (and, on staging, fictional members with the editor role). */
export async function editorEmails(env) {
  const list = new Set(owners(env));
  if (env.STAGING === '1') {
    const { results } = await env.DB.prepare("SELECT email FROM members WHERE role = 'editor' AND removed_at IS NULL").all();
    for (const r of results) list.add(r.email);
  }
  return [...list];
}
export async function notifyEditors(env, note) { await notifyPeople(env, await editorEmails(env), note); }
