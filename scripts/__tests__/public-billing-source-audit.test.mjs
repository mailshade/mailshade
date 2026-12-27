// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const auditSource = new URL('../launch/repo-public-preflight.sh', import.meta.url);
const publicBilling = readFileSync(new URL('../../.env.production', import.meta.url), 'utf8');
const fixtures = [];

function git(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  expect(result.status, `git ${args[0]} fixture setup`).toBe(0);
}

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mailshade-public-billing-audit-'));
  fixtures.push(root);
  mkdirSync(path.join(root, 'scripts/launch'), { recursive: true });
  copyFileSync(auditSource, path.join(root, 'scripts/launch/repo-public-preflight.sh'));
  git(root, 'init', '--quiet');
  return root;
}

function stageEnv(root, name, contents) {
  const file = path.join(root, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, contents);
  git(root, 'add', '--', name);
}

function audit(root) {
  const result = spawnSync('bash', ['scripts/launch/repo-public-preflight.sh'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15_000,
  });
  expect(result.error).toBeUndefined();
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

afterEach(() => {
  for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('public billing corresponding-source audit', () => {
  it('allows the exact reviewed tracked root production file through Pass B', () => {
    const root = fixture();
    stageEnv(root, '.env.production', publicBilling);
    const result = audit(root);
    expect(result.status).toBe(0);
    expect(result.output).toMatch(/pass B \(\.env\* ignore audit\):\s+PASS/);
    expect(result.output).toContain('exact reviewed public billing configuration (ok)');
  });

  it.each([
    ['additional token', (contents) => `${contents}TOKEN=synthetic_offline_fixture\n`],
    ['additional comment', (contents) => `${contents}# not part of the reviewed bytes\n`],
    ['changed value', (contents) => contents.replace('b824d739', 'b824d738')],
  ])('rejects a root file with an %s without printing its content', (_, change) => {
    const root = fixture();
    stageEnv(root, '.env.production', change(publicBilling));
    const result = audit(root);
    expect(result.status).toBe(1);
    expect(result.output).toMatch(/pass B \(\.env\* ignore audit\):\s+FAIL/);
    expect(result.output).toContain('does not match reviewed public billing bytes');
    expect(result.output.includes('synthetic_offline_fixture')).toBe(false);
  });

  it('does not allow an identical tracked nested production file', () => {
    const root = fixture();
    stageEnv(root, '.env.production', publicBilling);
    stageEnv(root, 'apps/example/.env.production', publicBilling);
    const result = audit(root);
    expect(result.status).toBe(1);
    expect(result.output).toMatch(/pass B \(\.env\* ignore audit\):\s+FAIL/);
    expect(result.output).toContain('apps/example/.env.production: TRACKED');
  });

  it('rejects altered staged bytes even when the working file is restored', () => {
    const root = fixture();
    stageEnv(root, '.env.production', `${publicBilling}TOKEN=synthetic_offline_fixture\n`);
    writeFileSync(path.join(root, '.env.production'), publicBilling);
    const result = audit(root);
    expect(result.status).toBe(1);
    expect(result.output).toMatch(/pass B \(\.env\* ignore audit\):\s+FAIL/);
    expect(result.output.includes('synthetic_offline_fixture')).toBe(false);
  });
});
