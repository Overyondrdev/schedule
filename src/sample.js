// The staging twin's sample: the fictional copy of the seed (same structure, efforts, dates and dependencies as the
// real one, made-up names) and the fictional members. Loaded only by src/staging.js (scripts/check.mjs).
import seed from '../test/fixtures/seed-fictional.json' with { type: 'json' };
import { seedToRecords } from './importer.js';
import { bumpRevision, importStatements } from './store.js';
import { TEST_PEOPLE } from './test-people.js';
import { nowIso } from './util.js';

export const SAMPLE_EXTRAS = {
  done_segments: { fly: [['2026-12-01', 0, 4], ['2026-12-08', 0, 4]], deck: [['2026-12-07', 0, 5]] },
  section_order: ['tess', 'vp', 'website', 'windows', 'sr_designer', 'external'], // Website V1.5 before the target windows (owner, 11 Dec 2026)
};

export async function loadSample(env) {
  const records = seedToRecords(seed, SAMPLE_EXTRAS);
  const now = nowIso();
  const members = Object.values(TEST_PEOPLE).map((p) => env.DB.prepare(
    'INSERT OR IGNORE INTO members (email, name, role, lane, kind, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).bind(p.email, p.name, p.role, p.lane, p.kind, 'staging-sample', now));
  await env.DB.batch([...importStatements(env, records, 'staging-sample'), ...members, bumpRevision(env)]);
  return { tasks: records.tasks.length, members: members.length };
}
