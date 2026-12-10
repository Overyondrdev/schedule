#!/usr/bin/env node
// Import a schedule seed into a D1 database without signing in, using the app's own import (src/importer.js and
// importStatements in src/store.js: the same idempotent INSERT OR IGNORE statements as POST /api/import).
//   node scripts/import-seed.mjs <seed.json> [--extras extras.json] [--by someone] [--env staging] [--local] [--dry-run]
// Writes the SQL to .wrangler/import-seed.sql and runs `wrangler d1 execute <db> --file … --remote` (or --local).
// Safe to repeat: rows that already exist are never overwritten, and the same file twice records nothing new.
// The seed file itself stays out of this repository (it holds the owner's internal plans).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { seedToRecords } from '../src/importer.js';
import { importStatements } from '../src/store.js';

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const file = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--extras' && args[args.indexOf(a) - 1] !== '--by' && args[args.indexOf(a) - 1] !== '--env');
if (!file) { console.error('Usage: node scripts/import-seed.mjs <seed.json> [--extras extras.json] [--by name] [--env staging] [--local] [--dry-run]'); process.exit(1); }
const seed = JSON.parse(readFileSync(file, 'utf8'));
const extras = flag('--extras') ? JSON.parse(readFileSync(flag('--extras'), 'utf8')) : {};
const by = flag('--by') || 'seed-import';
const env = flag('--env');
const db = env === 'staging' ? 'yondr-schedule-staging' : 'yondr-schedule';

const lit = (v) => (v == null ? 'NULL' : typeof v === 'number' ? String(v) : typeof v === 'boolean' ? (v ? '1' : '0') : `'${String(v).replace(/'/g, "''")}'`);
const fakeDb = { prepare: (sql) => ({ bind: (...a) => ({ sql, args: a }) }) };
const render = ({ sql, args: a }) => { let i = 0; return `${sql.replace(/\?/g, () => lit(a[i++])).replace(/\s+/g, ' ').trim()};`; };

const records = seedToRecords(seed, extras);
const hash = createHash('sha256').update(JSON.stringify({ seed, extras })).digest('hex');
const now = new Date().toISOString();
const summary = `Imported ${records.tasks.length} rows, ${records.people.length} people, ${records.milestones.length} key dates`;
// Everything is guarded by "this file wasn't imported yet", so a repeat run changes nothing at all.
const guard = (s) => s.replace(/;$/, '').replace(/^INSERT OR IGNORE INTO (\w+) \(([^)]*)\) VALUES \((.*)\)$/s, (m, t, cols, vals) =>
  `INSERT OR IGNORE INTO ${t} (${cols}) SELECT ${vals} WHERE NOT EXISTS (SELECT 1 FROM imports WHERE hash = ${lit(hash)});`);
const lines = [
  // The schema (the Worker applies it on its first request; repeated here so a fresh database works too).
  ...(await import('../src/schema.js')).SCHEMA.map((s) => `${s.replace(/\s+/g, ' ').trim()};`),
  ...importStatements({ DB: fakeDb }, records, by).map(render).map(guard),
  `INSERT INTO settings (key, value, updated_at) SELECT 'revision', '1', ${lit(now)} WHERE NOT EXISTS (SELECT 1 FROM imports WHERE hash = ${lit(hash)}) ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT), updated_at = excluded.updated_at;`,
  `INSERT INTO history (at, actor, action, scope, target_type, target_id, summary, changes, moves) SELECT ${lit(now)}, ${lit(by)}, 'import', 'plan', 'settings', 'import', ${lit(summary)}, '[]', '[]' WHERE NOT EXISTS (SELECT 1 FROM imports WHERE hash = ${lit(hash)});`,
  `INSERT OR IGNORE INTO imports (hash, by_email, at, summary) VALUES (${lit(hash)}, ${lit(by)}, ${lit(now)}, ${lit(summary)});`,
];
mkdirSync('.wrangler', { recursive: true });
writeFileSync('.wrangler/import-seed.sql', lines.join('\n') + '\n');
console.log(`${summary}. SQL: .wrangler/import-seed.sql (${lines.length} statements).`);
if (args.includes('--dry-run')) process.exit(0);
execFileSync('npx', ['wrangler', 'd1', 'execute', db, ...(env ? ['--env', env] : []), args.includes('--local') ? '--local' : '--remote', '--file', '.wrangler/import-seed.sql', '--yes'], { stdio: 'inherit' });
