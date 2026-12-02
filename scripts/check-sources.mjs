#!/usr/bin/env node
// Checks that every source cited in counseling/must-cover.md and counseling/briefs/*.md exists in the local knowledge build
// (data/build/medicareguide.sqlite). Run after `npm run data -- build` or `docs`, before releasing.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const DB = 'data/build/medicareguide.sqlite';
if (!existsSync(DB)) { console.error(`${DB} not found; build the data first (npm run data -- build).`); process.exit(2); }
const db = new DatabaseSync(DB, { readOnly: true });
const known = new Set(db.prepare('SELECT id FROM source').all().map((r) => r.id));
const text = readFileSync('counseling/must-cover.md', 'utf8').replace(/<!--[\s\S]*?-->/g, '');
const missing = [];
let item = '';
for (const line of text.split(/\r?\n/)) {
  const h = /^### ([\w-]+)/.exec(line);
  if (h) item = h[1];
  const m = /^Sources(?: \(es\))?:\s*(.*)$/.exec(line);
  if (m) for (const id of m[1].split(',').map((s) => s.trim()).filter(Boolean)) if (!known.has(id)) missing.push(`${item}: ${id}`);
}
for (const f of readdirSync('counseling/briefs').filter((n) => n.endsWith('.md'))) {
  for (const [, ids] of readFileSync(`counseling/briefs/${f}`, 'utf8').matchAll(/\[src:\s*([^\]]+)\]/g)) {
    for (const id of ids.split(',').map((s) => s.trim())) if (!known.has(id)) missing.push(`briefs/${f}: ${id}`);
  }
}
if (missing.length) { console.error(`Sources not in the knowledge build:\n  ${[...new Set(missing)].join('\n  ')}`); process.exit(1); }
console.log('All must-cover and brief sources exist in the knowledge build.');
