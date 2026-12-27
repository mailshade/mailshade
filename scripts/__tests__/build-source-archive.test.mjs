import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixtures = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    rmSync(fixture, { recursive: true, force: true });
  }
});

describe('build-source-archive CLI', () => {
  it('accepts the separator forwarded by pnpm before an explicit Git ref', () => {
    const fixture = mkdtempSync(path.join(tmpdir(), 'mailshade-source-archive-'));
    fixtures.push(fixture);
    mkdirSync(path.join(fixture, 'scripts'));
    copyFileSync(
      path.join(projectRoot, 'scripts', 'build-source-archive.mjs'),
      path.join(fixture, 'scripts', 'build-source-archive.mjs'),
    );
    writeFileSync(
      path.join(fixture, 'package.json'),
      `${JSON.stringify(
        {
          name: 'source-archive-fixture',
          version: '1.2.3',
          private: true,
          type: 'module',
          scripts: { 'build:source-archive': 'node scripts/build-source-archive.mjs' },
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    writeFileSync(path.join(fixture, 'README.md'), 'release fixture\n', 'utf8');
    writeFileSync(
      path.join(fixture, '.gitignore'),
      'node_modules/\npnpm-lock.yaml\nsite/downloads/\n',
      'utf8',
    );

    execFileSync('git', ['init', '--quiet'], { cwd: fixture });
    execFileSync('git', ['config', 'user.name', 'Mailshade Test'], { cwd: fixture });
    execFileSync('git', ['config', 'user.email', 'test@mailshade.invalid'], { cwd: fixture });
    execFileSync('git', ['add', '.'], { cwd: fixture });
    execFileSync('git', ['commit', '--quiet', '-m', 'fixture'], { cwd: fixture });
    execFileSync('git', ['tag', '-a', 'v1.2.3', '-m', 'Release v1.2.3'], { cwd: fixture });

    execFileSync('pnpm', ['build:source-archive', '--', 'v1.2.3'], {
      cwd: fixture,
      stdio: 'pipe',
    });

    const downloads = path.join(fixture, 'site', 'downloads');
    const versionedName = 'mailshade-v1.2.3-source.tar.gz';
    expect(existsSync(path.join(downloads, versionedName))).toBe(true);
    expect(existsSync(path.join(downloads, 'mailshade-source.tar.gz'))).toBe(true);
    expect(readFileSync(path.join(downloads, `${versionedName}.sha256`), 'utf8')).toMatch(
      new RegExp(`^[a-f0-9]{64}  ${versionedName}\\n$`),
    );
  });
});
