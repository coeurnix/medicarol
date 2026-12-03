#!/usr/bin/env node
// Sets Worker secrets from the local .env (never printed, never written to the repo).
//
//   npm run secrets:preview      preview Worker: OPENAI_API_KEY = OPENAI_PRIVATE_DATA_API_KEY.
//                                Also writes .dev.vars for local development.
//                                Add --access-code to gate the preview behind a shared code (off by default).
//   npm run secrets:production -- --confirm-launch
//                                production Worker: OPENAI_API_KEY = OPENAI_PRIVATE_DATA_API_KEY. Refuses to run
//                                without --confirm-launch (see docs/LAUNCH_CHECKLIST.md).
//
// Every deployment uses only the private-data key (owner decision, 2026-12-01). The data-sharing development key
// (OPENAI_UNPROTECTED_API_KEY) is retired: this script refuses to configure it anywhere.

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const env = process.argv[2];
if (env !== 'preview' && env !== 'production') {
  console.error('usage: node scripts/secrets.mjs preview|production [--confirm-launch]');
  process.exit(2);
}

function readDotEnv(path) {
  const out = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

if (!existsSync('.env')) { console.error('.env not found'); process.exit(1); }
const dotenv = readDotEnv('.env');

if (env === 'production' && !process.argv.includes('--confirm-launch')) {
  console.error('Refusing: production secrets are set only at launch. Re-run with --confirm-launch after completing docs/LAUNCH_CHECKLIST.md.');
  process.exit(1);
}
const key = dotenv.OPENAI_PRIVATE_DATA_API_KEY;
if (!key) { console.error('OPENAI_PRIVATE_DATA_API_KEY missing from .env'); process.exit(1); }
if (key === dotenv.OPENAI_UNPROTECTED_API_KEY) { console.error('Refusing: the private key equals the retired development key.'); process.exit(1); }

// Optional access code: three short words are easy to share and type.
const WORDS = ['maple', 'river', 'cedar', 'harbor', 'meadow', 'summit', 'willow', 'canyon', 'orchard', 'prairie', 'lantern', 'compass',
  'garden', 'island', 'pebble', 'thistle', 'juniper', 'falcon', 'otter', 'heron', 'aspen', 'basalt', 'cascade', 'tidepool'];
const pick = () => WORDS[randomBytes(1)[0] % WORDS.length];
const accessFile = '.env.preview-access';
const wantCode = env === 'preview' && process.argv.includes('--access-code');
const accessCode = wantCode
  ? (existsSync(accessFile) ? readFileSync(accessFile, 'utf8').trim() : `${pick()}-${pick()}-${pick()}-${randomBytes(2).readUInt16BE() % 100}`)
  : undefined;

const secrets = {
  OPENAI_API_KEY: key,
  HASH_SALT: randomBytes(24).toString('base64url'),
  ...(dotenv.TURNSTILE_SECRET ? { TURNSTILE_SECRET: dotenv.TURNSTILE_SECRET } : {}),
  ...(dotenv.SERVICE_TOKEN ? { SERVICE_TOKEN: dotenv.SERVICE_TOKEN } : {}),
  // Gemini voice (VOICE_BACKEND=gemini). Must belong to a billed Google project (paid tier: not used to improve
  // Google's products).
  ...(dotenv.GEMINI_API_KEY ? { GEMINI_API_KEY: dotenv.GEMINI_API_KEY } : {}),
  ...(accessCode ? { PREVIEW_ACCESS_CODE: accessCode } : {}),
};

// --only NAME[,NAME]: set just these (for example `--only SERVICE_TOKEN`), keeping the others as they are.
// (A full run makes a new HASH_SALT, which ends open visits and older email signatures.)
const onlyArg = process.argv.indexOf('--only');
if (onlyArg > 0) {
  const keep = new Set((process.argv[onlyArg + 1] ?? '').split(','));
  for (const name of Object.keys(secrets)) if (!keep.has(name)) delete secrets[name];
  if (!Object.keys(secrets).length) { console.error('Nothing to set: check the names and that they are in .env.'); process.exit(1); }
}

for (const [name, value] of Object.entries(secrets)) {
  const args = ['wrangler', 'secret', 'put', name, ...(env === 'preview' ? ['--env', 'preview'] : [])];
  const r = spawnSync('npx', args, { input: value, stdio: ['pipe', 'pipe', 'pipe'], shell: process.platform === 'win32', encoding: 'utf8' });
  if (r.status !== 0) {
    console.error(`Failed to set ${name}:`, (r.stderr || r.stdout).split('\n').filter((l) => !l.includes(value)).slice(-5).join('\n'));
    process.exit(1);
  }
  console.log(`set ${name} on ${env}`);
}
if (onlyArg > 0) process.exit(0);

if (env === 'preview') {
  if (!accessCode) {
    // No gate: remove a code left from an earlier run.
    spawnSync('npx', ['wrangler', 'secret', 'delete', 'PREVIEW_ACCESS_CODE', '--env', 'preview'], { stdio: 'ignore', shell: process.platform === 'win32' });
    if (existsSync(accessFile)) rmSync(accessFile);
  } else {
    writeFileSync(accessFile, `${accessCode}\n`);
    console.log(`Preview access code saved to ${accessFile} (git-ignored).`);
  }
  // Local development uses the same key.
  writeFileSync('.dev.vars', [
    `OPENAI_API_KEY=${key}`,
    `HASH_SALT=${randomBytes(24).toString('base64url')}`,
    ...(accessCode ? [`PREVIEW_ACCESS_CODE=${accessCode}`] : []),
    '',
  ].join('\n'));
  console.log('Local .dev.vars written.');
}
