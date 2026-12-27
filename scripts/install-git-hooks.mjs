#!/usr/bin/env node
/* global console, process */
// Idempotent git-hook installer. Runs simple-git-hooks unless:
//   - CI=true (CI uses `pnpm format:check` directly — no hook needed)
//   - .git/ is missing (npm tarball install, sandboxed CI shadow)
// Exits 0 in both skip paths so `pnpm install` never breaks for downstream.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

if (process.env.CI === 'true' || process.env.CI === '1') {
  console.log('[install-git-hooks] CI detected — skipping hook install.');
  process.exit(0);
}

if (!existsSync('.git')) {
  console.log('[install-git-hooks] no .git directory — skipping hook install.');
  process.exit(0);
}

const result = spawnSync('node', ['node_modules/simple-git-hooks/cli.js'], {
  stdio: 'inherit',
});

// Non-fatal: a missing simple-git-hooks (e.g. partial install) should not
// break the whole `pnpm install`. The hook is a dev convenience, not a
// correctness gate — CI's `pnpm format:check` is the authoritative gate.
if (result.status !== 0) {
  console.warn(
    '[install-git-hooks] simple-git-hooks did not install cleanly (non-fatal).',
  );
}

process.exit(0);
