// Comments and questions on a specific item: an asset (or one of its rounds / feedback windows), a manual row, a
// milestone, a Website V2 phase or an open item. Threaded one level (replies), @mentions among the people with access,
// resolvable. Everyone with access comments; the Editor (or the question's author) resolves.
//   GET  /api/comments?target_type=&target_id=   threads on one item
//   POST /api/comments                           { target_type, target_id, part?, parent_id?, body, mentions? }
//   PATCH /api/comments/<id>                     { body } (own comment)
//   POST /api/comments/<id>/remove               own comment (or the Editor); the text is hidden, the thread stays
//   POST /api/comments/<id>/resolve | reopen     { history_id? } (a root comment)
//   GET  /api/questions                          the Editor's "Open questions": unresolved threads + open items
//   GET  /api/inbox, POST /api/inbox/read        { ids? } (all when no ids)
import { bad, forbidden, json, notFound, readJson } from './http.js';
import { notifyEditors, notifyPeople } from './inbox.js';
import { membersForUser } from './members.js';
import { newId, nowIso, parseJson, str } from './util.js';

const TARGETS = new Set(['task', 'milestone', 'v2', 'open_item']);
const PARTS = new Set(['round1', 'feedback1', 'round2', 'feedback2', 'final']);
const TABLE = { task: 'tasks', milestone: 'milestones', v2: 'v2_phases', open_item: 'open_items' };
const NAME_COL = { task: 'name', milestone: 'name', v2: 'phase', open_item: 'title' };
const PART_LABEL = { round1: 'Round 1', feedback1: 'Feedback 1', round2: 'Round 2', feedback2: 'Feedback 2', final: 'Final' };

async function targetName(env, type, id) {
  const row = await env.DB.prepare(`SELECT ${NAME_COL[type]} AS n FROM ${TABLE[type]} WHERE id = ?`).bind(id).first();
  return row ? row.n : null;
}
const shape = (c, user) => ({
  ...c, mentions: parseJson(c.mentions, []), body: c.removed_at ? '' : c.body,
  mine: c.author === user.email, can_resolve: !c.parent_id && (user.editor || c.author === user.email),
});

export async function commentsRoute(request, env, path, user) {
  const method = request.method;
  let r;
  if (path === 'comments' && method === 'GET') {
    const u = new URL(request.url);
    const type = u.searchParams.get('target_type');
    const id = u.searchParams.get('target_id');
    if (!TARGETS.has(type) || !id) throw bad('Say which item.');
    const { results } = await env.DB.prepare('SELECT * FROM comments WHERE target_type = ? AND target_id = ? ORDER BY created_at').bind(type, id).all();
    return json({ items: results.map((c) => shape(c, user)) });
  }
  if (path === 'comments' && method === 'POST') {
    const b = await readJson(request);
    const type = str(b.target_type, 20);
    const id = str(b.target_id, 64);
    const text = str(b.body, 4000);
    if (!TARGETS.has(type) || !id) throw bad('Say which item the comment is about.');
    if (!text) throw bad('Write a comment first.');
    const name = await targetName(env, type, id);
    if (name == null) throw notFound('That item isn’t on the schedule.');
    const part = b.part && PARTS.has(b.part) ? b.part : null;
    let parent = null;
    if (b.parent_id) {
      parent = await env.DB.prepare('SELECT * FROM comments WHERE id = ? AND parent_id IS NULL').bind(str(b.parent_id, 40)).first();
      if (!parent || parent.target_type !== type || parent.target_id !== id) throw bad('That thread isn’t on this item.');
    }
    const members = await membersForUser(env);
    const known = new Set(members.map((m) => m.email));
    const mentions = [...new Set((Array.isArray(b.mentions) ? b.mentions : []).map((e) => String(e).toLowerCase()).filter((e) => known.has(e)))].slice(0, 10);
    const cid = newId();
    const now = nowIso();
    const stmts = [env.DB.prepare('INSERT INTO comments (id, target_type, target_id, part, parent_id, author, body, mentions, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(cid, type, id, parent ? parent.part : part, parent ? parent.id : null, user.email, text, JSON.stringify(mentions), now)];
    if (parent && parent.resolved_at) stmts.push(env.DB.prepare('UPDATE comments SET resolved_at = NULL, resolved_by = NULL WHERE id = ?').bind(parent.id)); // a reply reopens
    await env.DB.batch(stmts);
    const who = user.name || user.email;
    const where = `“${name}”${(parent ? parent.part : part) ? ` · ${PART_LABEL[parent ? parent.part : part]}` : ''}`;
    const note = { target_type: type, target_id: id, comment_id: parent ? parent.id : cid, actor: user.email };
    await notifyPeople(env, mentions, { ...note, kind: 'mention', text: `${who} mentioned you on ${where}: ${text.slice(0, 160)}` });
    if (parent) {
      const { results } = await env.DB.prepare('SELECT DISTINCT author FROM comments WHERE (id = ? OR parent_id = ?)').bind(parent.id, parent.id).all();
      await notifyPeople(env, results.map((x) => x.author).filter((e) => !mentions.includes(e)), { ...note, kind: 'reply', text: `${who} replied on ${where}: ${text.slice(0, 160)}` });
    } else if (!user.editor) {
      await notifyEditors(env, { ...note, kind: 'question', text: `${who} asked about ${where}: ${text.slice(0, 160)}` });
    }
    const row = await env.DB.prepare('SELECT * FROM comments WHERE id = ?').bind(cid).first();
    return json(shape(row, user), 201);
  }
  if ((r = path.match(/^comments\/([\w-]{1,40})(?:\/(resolve|reopen|remove))?$/)) && (method === 'PATCH' || method === 'POST')) {
    const c = await env.DB.prepare('SELECT * FROM comments WHERE id = ?').bind(r[1]).first();
    if (!c || c.removed_at) throw notFound();
    const action = r[2] || (method === 'PATCH' ? 'edit' : null);
    if (action === 'edit') {
      if (c.author !== user.email) throw forbidden('You can only edit your own comments.');
      const b = await readJson(request);
      const text = str(b.body, 4000);
      if (!text) throw bad('A comment can’t be empty.');
      await env.DB.prepare('UPDATE comments SET body = ?, edited_at = ? WHERE id = ?').bind(text, nowIso(), c.id).run();
    } else if (action === 'remove') {
      if (c.author !== user.email && !user.editor) throw forbidden('You can only remove your own comments.');
      await env.DB.prepare('UPDATE comments SET removed_at = ? WHERE id = ?').bind(nowIso(), c.id).run();
    } else if (action === 'resolve' || action === 'reopen') {
      if (c.parent_id) throw bad('Resolve the thread, not a reply.');
      if (!user.editor && c.author !== user.email) throw forbidden('The schedule owner (or whoever asked) resolves a question.');
      const b = await readJson(request).catch(() => ({}));
      if (action === 'resolve') {
        const hid = Number(b.history_id) || null;
        if (hid && !(await env.DB.prepare('SELECT id FROM history WHERE id = ?').bind(hid).first())) throw bad('Unknown change.');
        await env.DB.prepare('UPDATE comments SET resolved_at = ?, resolved_by = ?, resolution_history_id = COALESCE(?, resolution_history_id) WHERE id = ?').bind(nowIso(), user.email, hid, c.id).run();
        if (c.author !== user.email) await notifyPeople(env, [c.author], { kind: 'resolved', text: `${user.name || user.email} resolved your question.`, target_type: c.target_type, target_id: c.target_id, comment_id: c.id, actor: user.email });
      } else {
        await env.DB.prepare('UPDATE comments SET resolved_at = NULL, resolved_by = NULL WHERE id = ?').bind(c.id).run();
      }
    } else return null;
    return json(shape(await env.DB.prepare('SELECT * FROM comments WHERE id = ?').bind(c.id).first(), user));
  }
  if (path === 'questions' && method === 'GET') {
    const { results } = await env.DB.prepare(`SELECT c.*, (SELECT COUNT(*) FROM comments x WHERE x.parent_id = c.id AND x.removed_at IS NULL) AS replies,
      (SELECT MAX(created_at) FROM comments x WHERE x.parent_id = c.id) AS last_reply_at
      FROM comments c WHERE c.parent_id IS NULL AND c.resolved_at IS NULL AND c.removed_at IS NULL ORDER BY c.created_at DESC LIMIT 200`).all();
    const items = [];
    for (const c of results) items.push({ ...shape(c, user), target_name: await targetName(env, c.target_type, c.target_id) });
    const open = (await env.DB.prepare('SELECT * FROM open_items WHERE resolved_at IS NULL ORDER BY sort, id').all()).results;
    return json({ threads: items, open_items: open });
  }
  if (path === 'inbox' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM inbox WHERE email = ? ORDER BY id DESC LIMIT 100').bind(user.email).all();
    return json({ items: results });
  }
  if (path === 'inbox/read' && method === 'POST') {
    const b = await readJson(request).catch(() => ({}));
    const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter(Number.isInteger).slice(0, 200) : null;
    if (ids && ids.length) await env.DB.prepare(`UPDATE inbox SET read_at = ? WHERE email = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`).bind(nowIso(), user.email, ...ids).run();
    else await env.DB.prepare('UPDATE inbox SET read_at = ? WHERE email = ? AND read_at IS NULL').bind(nowIso(), user.email).run();
    return json({ ok: true });
  }
  return null;
}
