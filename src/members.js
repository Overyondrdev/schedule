// Who can open the schedule (Editor only, everything audited in History with scope "access"):
//   GET  /api/members                     members, guest devices and pending sign-in links
//   POST /api/members                     { email, name?, role: contributor|viewer, lane? }
//   PATCH /api/members/<email>            { name?, role?, lane? }
//   POST /api/members/<email>/remove      also ends their guest devices and unused links
//   POST /api/members/<email>/restore
//   POST /api/members/<email>/link        guests only: a personal sign-in link (never expires; shown once; replaces the
//                                         previous one). Treat it like a password.
//   POST /api/members/<email>/link/revoke switch their personal link off
//   POST /api/devices/<id>/revoke         end one guest device
// OWNER_EMAILS people are Editors from the secret: they can't be changed or removed here.
import { owners } from './auth.js';
import { createPersonalLink, EMAIL_LINK_MINUTES, IDLE_DAYS, mailTransport, revokePersonalLinks } from './guest.js';
import { bad, forbidden, json, notFound, readJson } from './http.js';
import { isStaging } from './staging.js';
import { record } from './store.js';
import { EMAIL_RE, isStaffEmail, nowIso, str } from './util.js';

/** People with access, for names and @mentions (everyone signed in sees these). */
export async function membersForUser(env) {
  const { results } = await env.DB.prepare('SELECT email, name, role, lane, kind FROM members WHERE removed_at IS NULL ORDER BY added_at').all();
  const own = new Set(owners(env));
  const list = results.map((m) => ({ ...m, role: own.has(m.email) ? 'editor' : m.role === 'editor' && !isStaging(env) ? 'viewer' : m.role }));
  for (const e of own) if (!list.some((m) => m.email === e)) list.unshift({ email: e, name: null, role: 'editor', lane: null, kind: 'staff' });
  return list;
}

const decodeEmail = (s) => { try { return decodeURIComponent(s).toLowerCase(); } catch { return ''; } };

export async function membersRoute(request, env, path, user) {
  const method = request.method;
  if (!/^(members|devices)(\/|$)/.test(path)) return null;
  if (!user.editor) throw forbidden('Only the schedule owner manages who has access.');
  const origin = new URL(request.url).origin;
  let r;
  const people = (await env.DB.prepare('SELECT id FROM people').all()).results.map((p) => p.id);
  const audit = (action, target, summary) => record(env, user.email, { action, scope: 'access', target_type: 'member', target_id: target, summary });

  if (path === 'members' && method === 'GET') {
    const [m, d, i] = await env.DB.batch([
      env.DB.prepare('SELECT * FROM members ORDER BY removed_at IS NOT NULL, added_at'),
      env.DB.prepare('SELECT id, email, device, via, created_at, last_seen_at, expires_at, revoked_at FROM guest_sessions ORDER BY created_at DESC LIMIT 100'),
      env.DB.prepare("SELECT email, created_by, created_at, last_used_at, uses FROM signin_links WHERE kind = 'personal' AND revoked_at IS NULL ORDER BY created_at DESC"),
    ]);
    const own = new Set(owners(env));
    return json({
      members: m.results.map((x) => ({ ...x, owner: own.has(x.email), role: own.has(x.email) ? 'editor' : x.role })),
      devices: d.results.map((x) => ({ ...x, active: !x.revoked_at && x.expires_at > nowIso() })),
      links: i.results, email_transport: mailTransport(env), email_link_minutes: EMAIL_LINK_MINUTES, idle_days: IDLE_DAYS,
    });
  }
  if (path === 'members' && method === 'POST') {
    const b = await readJson(request);
    const email = str(b.email, 200).toLowerCase();
    if (!EMAIL_RE.test(email)) throw bad('Enter an email address.');
    const role = b.role === 'contributor' ? 'contributor' : b.role === 'editor' && isStaging(env) ? 'editor' : 'viewer';
    const lane = role === 'contributor' ? str(b.lane, 60) : null;
    if (role === 'contributor' && !people.includes(lane)) throw bad('Pick the lane this designer works on.');
    const ex = await env.DB.prepare('SELECT email, removed_at FROM members WHERE email = ?').bind(email).first();
    if (ex && !ex.removed_at) throw bad('They already have access.');
    const kind = isStaffEmail(email, env) ? 'staff' : 'guest';
    if (ex) await env.DB.prepare('UPDATE members SET name = ?, role = ?, lane = ?, kind = ?, removed_at = NULL, removed_by = NULL, added_by = ?, added_at = ? WHERE email = ?').bind(str(b.name, 80) || null, role, lane, kind, user.email, nowIso(), email).run();
    else await env.DB.prepare('INSERT INTO members (email, name, role, lane, kind, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(email, str(b.name, 80) || null, role, lane, kind, user.email, nowIso()).run();
    await audit('member.add', email, `Gave ${str(b.name, 80) || email} access (${role}${lane ? `, lane ${lane}` : ''}${kind === 'guest' ? ', guest' : ''})`);
    return json({ ok: true, email, kind }, 201);
  }
  let m;
  if ((m = path.match(/^members\/([^/]{3,200})(?:\/(remove|restore|link|link\/revoke))?$/))) {
    const email = decodeEmail(m[1]);
    const row = await env.DB.prepare('SELECT * FROM members WHERE email = ?').bind(email).first();
    if (!row) throw notFound('Not a member.');
    if (owners(env).includes(email)) throw bad('The schedule owner’s access comes from the OWNER_EMAILS secret and can’t be changed here.');
    const action = m[2] || (method === 'PATCH' ? 'edit' : null);
    if (action === 'edit' && method === 'PATCH') {
      const b = await readJson(request);
      const role = 'role' in b ? (b.role === 'contributor' ? 'contributor' : b.role === 'editor' && isStaging(env) ? 'editor' : 'viewer') : row.role;
      const lane = role === 'contributor' ? ('lane' in b ? str(b.lane, 60) : row.lane) : null;
      if (role === 'contributor' && !people.includes(lane)) throw bad('Pick the lane this designer works on.');
      const name = 'name' in b ? str(b.name, 80) || null : row.name;
      await env.DB.prepare('UPDATE members SET name = ?, role = ?, lane = ? WHERE email = ?').bind(name, role, lane, email).run();
      await audit('member.update', email, `Changed access for ${name || email}: ${role}${lane ? `, lane ${lane}` : ''}`);
      return json({ ok: true });
    }
    if (action === 'remove' && method === 'POST') {
      const now = nowIso();
      await env.DB.batch([
        env.DB.prepare('UPDATE members SET removed_at = ?, removed_by = ? WHERE email = ?').bind(now, user.email, email),
        env.DB.prepare('UPDATE guest_sessions SET revoked_at = ?, revoked_by = ? WHERE email = ? AND revoked_at IS NULL').bind(now, user.email, email),
        env.DB.prepare('UPDATE signin_links SET revoked_at = ?, revoked_by = ? WHERE email = ? AND revoked_at IS NULL').bind(now, user.email, email),
      ]);
      await audit('member.remove', email, `Removed access for ${row.name || email}`);
      return json({ ok: true });
    }
    if (action === 'restore' && method === 'POST') {
      await env.DB.prepare('UPDATE members SET removed_at = NULL, removed_by = NULL WHERE email = ?').bind(email).run();
      await audit('member.restore', email, `Restored access for ${row.name || email}`);
      return json({ ok: true });
    }
    if (action === 'link' && method === 'POST') {
      if (row.removed_at) throw bad('Restore their access first.');
      if (isStaffEmail(email, env)) throw bad('Yondr accounts sign in with Google; they don’t need a link.');
      const { token } = await createPersonalLink(env, email, user.email);
      await audit('member.link', email, `Made a new personal sign-in link for ${row.name || email} (the previous one, if any, stopped working)`);
      return json({ ok: true, link: `${origin}/k/${token}` }, 201);
    }
    if (action === 'link/revoke' && method === 'POST') {
      const n = await revokePersonalLinks(env, email, user.email);
      await audit('member.link_revoke', email, `Switched off ${row.name || email}’s personal sign-in link`);
      return json({ ok: true, revoked: n });
    }
  }
  if ((m = path.match(/^devices\/([\w-]{1,40})\/revoke$/)) && method === 'POST') {
    const d = await env.DB.prepare('SELECT * FROM guest_sessions WHERE id = ?').bind(m[1]).first();
    if (!d) throw notFound();
    await env.DB.prepare('UPDATE guest_sessions SET revoked_at = ?, revoked_by = ? WHERE id = ? AND revoked_at IS NULL').bind(nowIso(), user.email, d.id).run();
    await audit('device.revoke', d.email, `Signed out ${d.email}’s device (${d.device || 'a browser'})`);
    return json({ ok: true });
  }
  return json({ error: 'Not found' }, 404);
}
