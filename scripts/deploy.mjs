#!/usr/bin/env node
// Build and deploy a Worker environment.
//   npm run deploy:preview
//   npm run deploy:production -- --confirm-launch
// Runs typecheck and tests first; applies D1 migrations; then deploys the built Worker and assets.

import { spawnSync } from 'node:child_process';

const env = process.argv[2];
if (env !== 'preview' && env !== 'production') { console.error('usage: node scripts/deploy.mjs preview|production'); process.exit(2); }
if (env === 'production' && !process.argv.includes('--confirm-launch')) {
  console.error('Refusing: production is deployed only at launch (see docs/LAUNCH_CHECKLIST.md). Re-run with --confirm-launch.');
  process.exit(1);
}

const run = (cmd, args, extraEnv = {}) => {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, ...extraEnv } });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

if (env === 'production') delete process.env.CLOUDFLARE_ENV;
const cfEnv = env === 'preview' ? { CLOUDFLARE_ENV: 'preview' } : {};
run('npx', ['tsc', '--noEmit']);
run('npx', ['vitest', 'run']);
run('npx', ['wrangler', 'd1', 'migrations', 'apply', 'DB', '--remote', ...(env === 'preview' ? ['--env', 'preview'] : [])]);
run('npx', ['vite', 'build'], cfEnv);
run('npx', ['wrangler', 'deploy'], cfEnv);
