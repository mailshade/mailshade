import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

// Offline shell-contract tests, not Docker/production acceptance. Docker, curl,
// timeout and every historical remote/lifecycle entrypoint are local fakes.
// Only tar, jq and hashing use the installed ordinary command implementations.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const source = '1'.repeat(40);
const previousImage = 'sha256:760bd13eafb5521f39eed53a01e4ceac61d57ab2a4031f6cb947ad2cbff1f513';
const otherImage = `sha256:${'b'.repeat(64)}`;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('static-only publication validates scope, preserves unrelated files, and rolls back failures', () => {
  const python = String.raw`import hashlib, io, tarfile, tempfile, unittest, types
from pathlib import Path
from unittest.mock import patch
import sys
code = Path(sys.argv[1]).read_text().split("<<'PY_SEO'\n", 1)[1].split("\nPY_SEO", 1)[0]
namespace = {}
exec(code.split("\ntry:\n    count = publish_seo", 1)[0], namespace)
deploy = types.SimpleNamespace(**namespace)
COMMIT = "a" * 40
class SeoPublicationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.root = self.base / "live"
        self.root.mkdir()
        (self.root / "guide").mkdir()
        (self.root / "guide/old.html").write_bytes(b"old page")
        (self.root / "index.html").write_bytes(b"homepage unchanged")
        self.prefix = deploy.SEO_PREFIXES[0].split("/")[0]
        self.entries = [
            ("deployment-scope.txt", b"seo-only\n", tarfile.REGTYPE),
            ("source-commit.txt", (COMMIT + "\n").encode(), tarfile.REGTYPE),
            (self.prefix + "/guide/old.html", b"new page", tarfile.REGTYPE),
            (self.prefix + "/guide/new.html", b"new route", tarfile.REGTYPE),
        ]

    def payload(self, entries=None):
        output = io.BytesIO()
        with tarfile.open(fileobj=output, mode="w") as archive:
            for name, data, kind in self.entries if entries is None else entries:
                info = tarfile.TarInfo(name)
                info.type, info.size = kind, len(data) if kind == tarfile.REGTYPE else 0
                if kind == tarfile.SYMTYPE:
                    info.linkname = "/outside"
                archive.addfile(info, io.BytesIO(data) if info.isfile() else None)
        data = output.getvalue()
        path = self.base / "payload.tar"
        path.write_bytes(data)
        return path, hashlib.sha256(data).hexdigest()

    def publish(self, entries=None, checksum=None, check_only=False):
        path, digest = self.payload(entries)
        return deploy.publish_seo(path, checksum or digest, COMMIT, self.root, check_only=check_only)

    def test_seo_publishes_only_selected_files_and_readable_modes(self):
        self.assertEqual(self.publish(), 2)
        self.assertEqual((self.root / "guide/old.html").read_bytes(), b"new page")
        self.assertEqual((self.root / "guide/new.html").read_bytes(), b"new route")
        self.assertEqual((self.root / "index.html").read_bytes(), b"homepage unchanged")
        self.assertEqual((self.root / "guide/new.html").stat().st_mode & 0o777, 0o644)

    def test_seo_check_only_has_no_writes(self):
        self.assertEqual(self.publish(check_only=True), 2)
        self.assertEqual((self.root / "guide/old.html").read_bytes(), b"old page")
        self.assertFalse((self.root / "guide/new.html").exists())

    def test_seo_rejects_wrong_hash_before_writes(self):
        with self.assertRaisesRegex(ValueError, "SHA256"):
            self.publish(checksum="0" * 64)
        self.assertEqual((self.root / "guide/old.html").read_bytes(), b"old page")

    def test_seo_rejects_unsafe_or_foreign_entries_before_writes(self):
        for name in [self.prefix + "/guide/../../secret", self.prefix + "/index.html",
                     "/absolute", self.prefix + "/guide//bad", self.prefix + "/guide/.env"]:
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.publish(self.entries + [(name, b"x", tarfile.REGTYPE)])
        self.assertEqual((self.root / "guide/old.html").read_bytes(), b"old page")

    def test_seo_rejects_archive_file_as_parent_before_any_writes(self):
        entries = self.entries + [
            (self.prefix + "/guide/collision", b"file", tarfile.REGTYPE),
            (self.prefix + "/guide/collision/child.html", b"page", tarfile.REGTYPE),
        ]
        for check_only in [True, False]:
            with self.subTest(check_only=check_only), self.assertRaisesRegex(ValueError, "parent"):
                self.publish(entries, check_only=check_only)
        self.assertEqual((self.root / "guide/old.html").read_bytes(), b"old page")
        self.assertFalse((self.root / "guide/collision").exists())

    def test_seo_rejects_links_and_duplicates(self):
        for extra in [(self.prefix + "/guide/link", b"", tarfile.SYMTYPE), self.entries[-1]]:
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                self.publish(self.entries + [extra])

    def test_seo_rejects_wrong_scope_or_source(self):
        for i in [0, 1]:
            entries = list(self.entries)
            entries[i] = (entries[i][0], b"wrong\n", tarfile.REGTYPE)
            with self.subTest(i=i), self.assertRaises(ValueError):
                self.publish(entries)

    def test_seo_refuses_live_symlink_before_writes(self):
        (self.root / "guide/new.html").symlink_to(self.root / "index.html")
        with self.assertRaisesRegex(ValueError, "symlink"):
            self.publish()
        self.assertEqual((self.root / "index.html").read_bytes(), b"homepage unchanged")

    def test_seo_rolls_back_partial_write_failure(self):
        original = deploy.os.replace
        calls = []
        def fail_once(source, target):
            calls.append(target)
            if len(calls) == 2:
                raise OSError("injected write failure")
            return original(source, target)
        with patch.object(deploy.os, "replace", side_effect=fail_once):
            with self.assertRaisesRegex(OSError, "injected"):
                self.publish()
        self.assertEqual((self.root / "guide/old.html").read_bytes(), b"old page")
        self.assertFalse((self.root / "guide/new.html").exists())
        self.assertFalse(list(self.root.rglob(".seo-*")))

unittest.main(argv=["seo-tests"])
`;
  const result = spawnSync(
    'python3',
    ['-c', python, path.join(root, 'scripts/deploy/source-publication.sh')],
    { encoding: 'utf8', timeout: 15000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('existing Jenkins wrapper publishes SEO without Docker, env reads, or service mutations', (t) => {
  const f = fixture(t);
  const stage = path.join(f.dir, 'seo-payload');
  const site = path.join(f.dir, 'site');
  mkdirSync(path.join(stage, 'site/guide/example'), { recursive: true });
  mkdirSync(site);
  writeFileSync(path.join(site, 'index.html'), 'preserved homepage');
  writeFileSync(path.join(stage, 'deployment-scope.txt'), 'seo-only\n');
  writeFileSync(path.join(stage, 'source-commit.txt'), source + '\n');
  writeFileSync(path.join(stage, 'site/guide/example/index.html'), '<h1>SEO page</h1>');
  const payload = path.join(f.dir, 'seo.tar');
  execFileSync(
    'tar',
    [
      '--format=ustar',
      '-cf',
      payload,
      '-C',
      stage,
      'deployment-scope.txt',
      'source-commit.txt',
      'site/guide/example/index.html',
    ],
    { env: { ...process.env, COPYFILE_DISABLE: '1' } },
  );
  const before = f.snapshot();
  const result = f.run([payload, sha256(readFileSync(payload)), source], { wrapper: true });
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /seo-only=verified/);
  assert.equal(
    readFileSync(path.join(site, 'guide/example/index.html'), 'utf8'),
    '<h1>SEO page</h1>',
  );
  assert.equal(readFileSync(path.join(site, 'index.html'), 'utf8'), 'preserved homepage');
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(f.calls(), []);
});

const fakeTool = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const tool = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const opts = JSON.parse(fs.readFileSync(process.env.FAKE_OPTIONS, 'utf8'));
let state = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, 'utf8'));
fs.appendFileSync(process.env.FAKE_CALLS, JSON.stringify({ tool, args, cwd: process.cwd(), phase: state.phase, candidateReady: state.candidateReady }) + '\n');
const out = (value) => process.stdout.write(String(value) + '\n');
const stop = (message, code = 97) => { process.stderr.write(message + '\n'); process.exit(code); };
const save = () => fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(state));
if (tool === 'timeout') {
  while (args[0] && args[0].startsWith('--')) args.shift();
  if (!/^\d+[smh]?$/.test(args.shift() || '')) stop('fake timeout: unexpected duration');
  if (!['docker', 'nginx'].includes(args[0])) stop('fake timeout: unapproved child command');
  const child = spawnSync(args.shift(), args, { env: process.env, stdio: 'inherit', timeout: 15000 });
  if (child.error) stop('fake timeout child error: ' + child.error.message);
  process.exit(child.status === null ? 98 : child.status);
}
if (tool === 'curl') {
  const publicUrl = args.find(arg => arg.startsWith('https://'));
  if (publicUrl) {
    if (!publicUrl.startsWith('https://mailshade.org/') || !opts.siteDir) stop('unexpected public source URL');
    if (opts.sourcePublicFailure) stop('fake source public HTTP503', 22);
    const relative = publicUrl.slice('https://mailshade.org/'.length).replace(/^(source|upgrade-success|privacy|terms|refund)\/$/, '$1/index.html') || 'index.html';
    const destination = args[args.indexOf('-o') + 1];
    if (!destination || args.indexOf('-o') < 0) stop('source curl output missing');
    let data = fs.readFileSync(path.join(opts.siteDir, relative));
    if (opts.sourcePublicCorrupt === relative) data = Buffer.from('corrupt public source');
    if (opts.sourcePublicAppend === relative) data = Buffer.concat([data, Buffer.from('extra conflicting line\n')]);
    fs.writeFileSync(destination, data);
    process.exit(0);
  }
  const url = args.at(-1);
  const candidate = state.phase === 'candidate';
  if (url === 'http://127.0.0.1:3010/healthz') {
    if ((candidate && opts.candidateHealthzHttpFailure) || (state.phase === 'predecessor' && opts.predecessorHealthzFailure)) {
      stop('fake HTTP 503', 22);
    }
    if (state.phase === 'rollback' && opts.rollbackHealthzFailure) stop('fake rollback HTTP 503', 22);
    out(JSON.stringify({ status: candidate && opts.candidateHealthzInvalid ? 'not-ok' : 'ok' }));
  } else if (url === 'http://127.0.0.1:3010/polar/founder-quota') {
    if ((candidate && opts.candidateQuotaHttpFailure) || (state.phase === 'predecessor' && opts.predecessorQuotaFailure)) {
      stop('fake ledger unavailable', 22);
    }
    // Truthful response shape from FounderCounter.snapshot(), not its raw file.
    out(JSON.stringify(candidate && opts.candidateQuotaInvalid
      ? { used: 'invalid', limit: 1000, remaining: 999 }
      : { used: 1, limit: 1000, remaining: 999 }));
    if (candidate && !opts.candidateQuotaInvalid) { state.candidateReady = true; save(); }
  } else stop('fake curl refuses unexpected URL: ' + url);
  process.exit(0);
}
if (tool === 'install') {
  if (opts.sourceInstallFailure && args.at(-1).includes('mailshade-source.tar.gz')) stop('fake source install failure', 73);
  const child = spawnSync(opts.realInstall, args, { stdio: 'inherit' });
  process.exit(child.status === null ? 98 : child.status);
}
if (tool === 'nginx') {
  if (state.phase !== 'candidate' || !state.candidateReady) stop('nginx before candidate readiness');
  if (JSON.stringify(args) === JSON.stringify(['-t'])) {
    state.nginxTests = (state.nginxTests || 0) + 1; save();
    if (opts.nginxSyntaxFailure && state.nginxTests === 1) stop('fake own vhost syntax failure', 1);
  } else if (JSON.stringify(args) === JSON.stringify(['-s', 'reload'])) {
    state.nginxReloads = (state.nginxReloads || 0) + 1; save();
    if (opts.nginxReloadFailure && state.nginxReloads === 1) stop('fake own vhost reload failure', 1);
  } else stop('unexpected nginx operation');
  process.exit(0);
}
if (tool !== 'docker') stop('forbidden historical entrypoint invoked: ' + tool, 96);
if (args[0] === 'container' && args[1] === 'inspect') {
  if (args.at(-1) !== 'mailshade-webhook') stop('unexpected container inspected');
  if (opts.predecessorMissing && state.phase === 'predecessor') stop('fake no such container', 1);
  const format = args[args.indexOf('--format') + 1];
  if (format === '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Type}} {{.Source}} {{.RW}}{{end}}{{end}}') {
    out(opts.wrongMount ? 'bind /foreign/data true' : 'bind ' + opts.deployDir + '/data true');
  } else if (format === '{{json .Config.Env}}') {
    out(JSON.stringify(opts.previousLemonEnv || ['FIXTURE_SECRET=must-not-be-printed']));
  } else if (format === '{{json (index .NetworkSettings.Ports "3001/tcp")}}') {
    out(JSON.stringify([{ HostIp: opts.publicPort ? '0.0.0.0' : '127.0.0.1', HostPort: '3010' }]));
  } else if (format.startsWith('{{.Image}} {{.State.Status}} ')) {
    const candidate = state.phase === 'candidate';
    const image = candidate ? (opts.candidateWrongImage ? opts.otherImage : opts.imageId) : opts.previousImage;
    const status = !candidate && opts.predecessorStopped ? 'exited' : 'running';
    const health = (candidate && opts.candidateUnhealthy) || (!candidate && opts.predecessorUnhealthy) ? 'unhealthy' : 'healthy';
    out([image, status, health, opts.wrongProject ? 'foreign' : 'mailshade', opts.wrongService ? 'foreign-webhook' : 'mailshade-webhook', opts.wrongCwd ? '/foreign' : opts.deployDir].join(' '));
  } else stop('unsupported inspect format in fake: ' + format);
  process.exit(0);
}
if (args[0] === 'image' && args[1] === 'inspect') {
  if (args[2] === opts.previousImage) {
    if (opts.predecessorImageMissing) stop('fake predecessor image missing', 1);
    out(opts.previousImage);
  } else if (args[2] === 'mailshade/webhook:jenkins-' + opts.source) {
    out(opts.loadedWrongImage ? opts.otherImage : opts.imageId);
  } else stop('unexpected image inspected: ' + args[2]);
  process.exit(0);
}
if (args[0] === 'image' && args[1] === 'load') {
  if (opts.loadFailure) stop('fake docker load failure', 23);
  out('Loaded image: mailshade/webhook:jenkins-' + opts.source);
  process.exit(0);
}
if (args[0] === 'compose') {
  const files = args.flatMap((arg, i) => arg === '-f' ? [args[i + 1]] : []);
  const override = files.at(-1);
  const match = fs.readFileSync(override, 'utf8').match(/image: (sha256:[0-9a-f]{64})/);
  if (!match) stop('fake Compose: no image-only override');
  state.phase = match[1] === opts.previousImage ? 'rollback' : 'candidate';
  save();
  if (state.phase === 'rollback' && opts.rollbackFailure) stop('fake rollback failed', 31);
  if (state.phase === 'candidate' && opts.waitFailure) stop('fake Compose wait failed', 17);
  if (state.phase === 'candidate' && opts.waitTimeout) stop('fake Compose wait timed out', 124);
  if (state.phase === 'rollback' && opts.rollbackGate) {
    // Deterministic handshake: the test sends signals only after rollback has
    // started, and this fake cannot finish until the explicit stdin release.
    out('fake Compose rollback waiting for release');
    const token = Buffer.alloc(128);
    const size = fs.readSync(0, token, 0, token.length, null);
    if (token.subarray(0, size).toString().trim() !== 'release-rollback') stop('fake rollback gate not released');
    state.rollbackCompleted = true;
    save();
    out('fake Compose rollback completed after release');
  }
  out('fake Compose healthy: ' + state.phase);
  process.exit(0);
}
stop('unexpected Docker operation: ' + args.join(' '));
`;

function fixture(t, { archive = {}, faults = {} } = {}) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'mailshade-foreground-test-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const deployDir = path.join(dir, 'webhook');
  const bin = path.join(dir, 'bin');
  const repo = path.join(dir, 'repo');
  const members = path.join(dir, 'archive');
  for (const child of [
    deployDir,
    bin,
    members,
    path.join(deployDir, 'data'),
    path.join(repo, 'scripts/deploy'),
  ]) {
    mkdirSync(child, { recursive: true });
  }
  copyFileSync(
    path.join(root, 'scripts/deploy/webhook-compose.yml'),
    path.join(deployDir, 'docker-compose.deploy.yml'),
  );
  writeFileSync(path.join(deployDir, '.env.production'), 'FIXTURE_SECRET=must-not-be-printed\n', {
    mode: 0o600,
  });
  writeFileSync(
    path.join(deployDir, 'data/founder-counter.json'),
    '{"version":2,"legacyBaseline":1,"count":1,"lastUpdated":1,"ledger":[]}\n',
  );
  copyFileSync(path.join(root, 'scripts/deploy.sh'), path.join(repo, 'scripts/deploy.sh'));
  const nginxFile = path.join(dir, 'auth.mailshade.org.conf');
  writeFileSync(nginxFile, '# Existing own auth vhost\n', { mode: 0o644 });
  mkdirSync(path.join(repo, 'infra/nginx'), { recursive: true });
  copyFileSync(
    path.join(root, 'infra/nginx/auth.mailshade.org.conf'),
    path.join(repo, 'infra/nginx/auth.mailshade.org.conf'),
  );
  const deployHelper = readFileSync(
    path.join(root, 'scripts/deploy/webhook-foreground.sh'),
    'utf8',
  );
  const nginxLiteral =
    "readonly MAILSHADE_AUTH_NGINX='/etc/nginx/mailshade/auth.mailshade.org.conf'";
  assert.equal(deployHelper.split(nginxLiteral).length, 2);
  writeFileSync(
    path.join(repo, 'scripts/deploy/webhook-foreground.sh'),
    deployHelper.replace(nginxLiteral, `readonly MAILSHADE_AUTH_NGINX='${nginxFile}'`),
  );
  if (existsSync(path.join(root, 'scripts/deploy/source-publication.sh'))) {
    const helper = readFileSync(path.join(root, 'scripts/deploy/source-publication.sh'), 'utf8');
    const literal = "readonly MAILSHADE_SOURCE_SITE_ROOT='/opt/mailshade/site'";
    assert.equal(helper.split(literal).length, 2, 'one fixed root literal for isolated test copy');
    writeFileSync(
      path.join(repo, 'scripts/deploy/source-publication.sh'),
      helper.replace(literal, `readonly MAILSHADE_SOURCE_SITE_ROOT='${path.join(dir, 'site')}'`),
    );
  }
  const envSentinel = path.join(dir, 'env-was-sourced');
  writeFileSync(path.join(repo, '.env.local'), `printf forbidden > '${envSentinel}'\nexit 88\n`);

  const config = JSON.stringify({
    architecture: archive.platform ?? 'amd64',
    os: archive.os ?? 'linux',
    config: { Labels: { 'org.opencontainers.image.revision': archive.revision ?? source } },
    rootfs: { type: 'layers', diff_ids: [] },
    history: [],
  });
  const configSha = sha256(config);
  const configName = archive.badConfigHash
    ? `${'c'.repeat(64)}.json`
    : archive.nativeIndex
      ? `blobs/sha256/${configSha}`
      : `${configSha}.json`;
  mkdirSync(path.dirname(path.join(members, configName)), { recursive: true });
  writeFileSync(path.join(members, configName), config);
  const manifestEntry = {
    Config: archive.configPath ?? configName,
    RepoTags: archive.tags ?? [`mailshade/webhook:jenkins-${source}`],
    Layers: [],
  };
  const manifest = archive.multipleImages ? [manifestEntry, manifestEntry] : [manifestEntry];
  writeFileSync(path.join(members, 'manifest.json'), JSON.stringify(manifest));
  const entryNames = ['manifest.json', configName];
  let nativeManifestDigest;
  if (archive.nativeIndex) {
    const imageManifest = JSON.stringify({
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      config: {
        mediaType: 'application/vnd.oci.image.config.v1+json',
        digest: archive.nativeIndexWrongConfig ? otherImage : `sha256:${configSha}`,
        size: Buffer.byteLength(config),
      },
      layers: archive.nativeIndexWrongLayers ? [{ digest: otherImage }] : [],
    });
    nativeManifestDigest = `sha256:${sha256(imageManifest)}`;
    const manifestPath = `blobs/sha256/${nativeManifestDigest.slice(7)}`;
    mkdirSync(path.dirname(path.join(members, manifestPath)), { recursive: true });
    writeFileSync(path.join(members, manifestPath), imageManifest);
    writeFileSync(
      path.join(members, 'index.json'),
      JSON.stringify({
        schemaVersion: 2,
        manifests: [
          {
            mediaType: 'application/vnd.oci.image.manifest.v1+json',
            digest: nativeManifestDigest,
            size: Buffer.byteLength(imageManifest),
            annotations: {
              'io.containerd.image.name': archive.nativeIndexForeignTag
                ? 'docker.io/foreign/service:latest'
                : `docker.io/mailshade/webhook:jenkins-${source}`,
              'org.opencontainers.image.ref.name': `jenkins-${source}`,
            },
          },
        ],
      }),
    );
    entryNames.push('index.json', manifestPath);
  }
  if (archive.oci) {
    writeFileSync(path.join(members, 'index.json'), '{}');
    entryNames.push('index.json');
  }
  if (archive.repositories) {
    writeFileSync(path.join(members, 'repositories'), JSON.stringify(archive.repositories));
    entryNames.push('repositories');
  }
  const artifact = path.join(dir, 'image.tar');
  execFileSync('tar', ['-cf', artifact, '-C', members, ...entryNames], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    stdio: 'pipe',
  });
  const artifactSha = sha256(readFileSync(artifact));
  const callsFile = path.join(dir, 'calls.jsonl');
  const stateFile = path.join(dir, 'state.json');
  const optionsFile = path.join(dir, 'options.json');
  writeFileSync(callsFile, '');
  writeFileSync(stateFile, JSON.stringify({ phase: 'predecessor' }));
  writeFileSync(
    optionsFile,
    JSON.stringify({
      ...faults,
      source,
      deployDir,
      previousImage,
      otherImage,
      siteDir: path.join(dir, 'site'),
      realInstall: execFileSync('/usr/bin/which', ['install'], { encoding: 'utf8' }).trim(),
      imageId: faults.containerdImageId ? nativeManifestDigest : `sha256:${configSha}`,
    }),
  );
  for (const tool of ['docker', 'curl', 'timeout', 'ssh', 'rsync', 'sudo', 'nginx', 'install']) {
    const executable = path.join(bin, tool);
    writeFileSync(executable, `#!${process.execPath}\n${fakeTool}`);
    chmodSync(executable, 0o755);
  }
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    MAILSHADE_WEBHOOK_DIR: deployDir,
    FAKE_OPTIONS: optionsFile,
    FAKE_STATE: stateFile,
    FAKE_CALLS: callsFile,
  };
  const calls = () =>
    readFileSync(callsFile, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const snapshot = () =>
    Object.fromEntries(
      ['docker-compose.deploy.yml', '.env.production', 'data/founder-counter.json'].map((name) => [
        name,
        {
          bytes: readFileSync(path.join(deployDir, name), 'utf8'),
          mode: statSync(path.join(deployDir, name)).mode & 0o777,
        },
      ]),
    );
  return {
    dir,
    deployDir,
    artifact,
    artifactSha,
    calls,
    snapshot,
    envSentinel,
    nativeManifestDigest,
    nginxFile,
    configId: `sha256:${configSha}`,
    start() {
      return spawn(
        '/bin/bash',
        [path.join(repo, 'scripts/deploy/webhook-foreground.sh'), artifact, artifactSha, source],
        {
          env,
          cwd: repo,
          detached: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
    },
    run(args = [artifact, artifactSha, source], { wrapper = false } = {}) {
      const script = wrapper
        ? path.join(repo, 'scripts/deploy.sh')
        : path.join(repo, 'scripts/deploy/webhook-foreground.sh');
      const result = spawnSync(
        '/bin/bash',
        [script, ...(wrapper ? ['--webhook-artifact'] : []), ...args],
        {
          env,
          cwd: repo,
          encoding: 'utf8',
          timeout: 20000,
        },
      );
      assert.equal(result.error, undefined, result.error?.message);
      assert.equal(result.signal, null);
      return { ...result, output: result.stdout + result.stderr };
    },
  };
}

const dockerCalls = (f) => f.calls().filter((call) => call.tool === 'docker');
const composeCalls = (f) => dockerCalls(f).filter((call) => call.args[0] === 'compose');
const loadCalls = (f) =>
  dockerCalls(f).filter((call) => call.args[0] === 'image' && call.args[1] === 'load');
const sourceRequests = (f) =>
  f
    .calls()
    .filter((call) => call.tool === 'curl' && call.args.some((arg) => arg.startsWith('https://')));
const sourceInstalls = (f) => f.calls().filter((call) => call.tool === 'install');
const sourceVersioned = 'mailshade-v1.2.5-source.tar.gz';
const sourceCurrent = 'mailshade-source.tar.gz';

// Python's ordinary tarfile writer creates only isolated fixture archives. It
// also lets negative tests express links/duplicates without shell extraction.
const writeOuterArchive = String.raw`
import base64, io, json, sys, tarfile
spec = json.load(sys.stdin)
with tarfile.open(sys.argv[1], spec.get('mode', 'w'), format=tarfile.PAX_FORMAT if spec.get('pax') else tarfile.USTAR_FORMAT) as archive:
    for entry in spec['entries']:
        info = tarfile.TarInfo(entry['name'])
        info.type = {'file': tarfile.REGTYPE, 'symlink': tarfile.SYMTYPE, 'hardlink': tarfile.LNKTYPE, 'directory': tarfile.DIRTYPE, 'device': tarfile.CHRTYPE}[entry.get('type', 'file')]
        info.linkname = entry.get('linkname', '')
        info.pax_headers = entry.get('pax', {})
        data = base64.b64decode(entry.get('data', ''))
        info.size = entry.get('size', len(data))
        archive.addfile(info, io.BytesIO(data) if info.isreg() else None)
if spec.get('trailing'):
    with open(sys.argv[1], 'ab') as output: output.write(b'unexpected trailer')
`;

function combinedFixture(t, { archive, faults, publication = {} } = {}) {
  const f = fixture(t, { archive, faults });
  const site = path.join(f.dir, 'site');
  mkdirSync(path.join(site, 'downloads'), { recursive: true });
  mkdirSync(path.join(site, 'source'), { recursive: true });
  writeFileSync(path.join(site, 'downloads/unrelated.txt'), 'leave unrelated download untouched\n');
  writeFileSync(path.join(site, 'other.html'), 'leave other page untouched\n');
  const sourceBytes = Buffer.from('fixture corresponding source archive bytes\n');
  const digest = sha256(sourceBytes);
  const files = {
    'site/source/index.html': Buffer.from(
      '<a href="/downloads/mailshade-source.tar.gz">Corresponding source</a>\n',
    ),
    [`site/downloads/${sourceVersioned}`]: sourceBytes,
    [`site/downloads/${sourceVersioned}.sha256`]: Buffer.from(`${digest}  ${sourceVersioned}\n`),
    [`site/downloads/${sourceCurrent}`]: sourceBytes,
    [`site/downloads/${sourceCurrent}.sha256`]: Buffer.from(`${digest}  ${sourceCurrent}\n`),
    ...(publication.pages || {}),
  };
  for (const name of Object.keys(files))
    mkdirSync(path.dirname(path.join(site, name.slice(5))), { recursive: true });
  let entries = Object.entries({
    'image.tar': readFileSync(f.artifact),
    ...files,
    ...(publication.billingEnv ? { 'billing.env': Buffer.from(publication.billingEnv) } : {}),
  }).map(([name, bytes]) => ({ name, data: bytes.toString('base64') }));
  if (publication.transform) entries = publication.transform(entries);
  const artifact = path.join(f.dir, 'release.tar');
  execFileSync('python3', ['-c', writeOuterArchive, artifact], {
    input: JSON.stringify({
      entries,
      pax: publication.pax,
      mode: publication.mode,
      trailing: publication.trailing,
    }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const artifactSha = sha256(readFileSync(artifact));
  return {
    ...f,
    site,
    files,
    digest,
    combinedArtifact: artifact,
    combinedSha: artifactSha,
    runCombined(options) {
      return f.run([artifact, artifactSha, source], options);
    },
    siteSnapshot() {
      return Object.fromEntries(
        [
          ...Object.keys(files).map((name) => name.slice(5)),
          'downloads/unrelated.txt',
          'other.html',
        ].map((name) => {
          const file = path.join(site, name);
          return [
            name,
            existsSync(file)
              ? { digest: sha256(readFileSync(file)), mode: statSync(file).mode & 0o777 }
              : null,
          ];
        }),
      );
    },
  };
}

function assertSourceUntouched(f, before) {
  assert.equal(sourceInstalls(f).length, 0);
  assert.equal(sourceRequests(f).length, 0);
  assert.deepEqual(f.siteSnapshot(), before);
  assert.equal(existsSync(f.envSentinel), false);
}

function assertPublishedSource(f, expected = f.files) {
  for (const [name, bytes] of Object.entries(expected)) {
    const target = path.join(f.site, name.slice(5));
    assert.deepEqual(readFileSync(target), bytes, name);
    assert.equal(statSync(target).mode & 0o777, 0o644, name);
  }
  assert.equal(
    readFileSync(path.join(f.site, 'downloads/unrelated.txt'), 'utf8'),
    'leave unrelated download untouched\n',
  );
  assert.equal(
    readFileSync(path.join(f.site, 'other.html'), 'utf8'),
    'leave other page untouched\n',
  );
  assert.ok(
    sourceInstalls(f).every((call) => call.phase === 'candidate' && call.candidateReady === true),
    'no source installation before accepted candidate readiness',
  );
  assert.ok(
    sourceRequests(f).every((call) => call.phase === 'candidate' && call.candidateReady === true),
    'no public readback before accepted candidate readiness',
  );
  assert.equal(sourceRequests(f).length, 5);
  const deadlines = sourceRequests(f).map((call) =>
    Number(call.args[call.args.indexOf('--max-time') + 1]),
  );
  assert.deepEqual(deadlines, [20, 30, 15, 30, 15]);
  assert.equal(
    deadlines.reduce((a, b) => a + b, 0),
    110,
  );
  assert.equal(existsSync(f.envSentinel), false);
  assert.equal(
    f.calls().some((call) => ['ssh', 'rsync', 'sudo', 'nginx'].includes(call.tool)),
    false,
  );
}

function assertNoReplacement(f) {
  assert.equal(composeCalls(f).length, 0);
  assert.equal(
    f.calls().some((call) => ['ssh', 'rsync', 'sudo', 'nginx'].includes(call.tool)),
    false,
  );
}

function assertScopedCompose(f, expectedCount) {
  const calls = composeCalls(f);
  assert.equal(calls.length, expectedCount);
  for (const { args } of calls) {
    assert.equal(args[args.indexOf('--project-directory') + 1], f.deployDir);
    assert.equal(args[args.indexOf('-p') + 1], 'mailshade');
    assert.equal(args.at(-1), 'mailshade-webhook');
    assert.ok(args.includes('--no-deps'));
    assert.ok(args.includes('--no-build'));
    assert.ok(args.includes('--wait'));
    assert.equal(args[args.indexOf('--pull') + 1], 'never');
    assert.equal(args[args.indexOf('--wait-timeout') + 1], '60');
    assert.equal(args[args.indexOf('--timeout') + 1], '20');
    assert.equal(
      args.some((arg) => ['--remove-orphans', 'down', 'prune', 'build'].includes(arg)),
      false,
    );
    const configPaths = args.flatMap((arg, index) => (arg === '-f' ? [args[index + 1]] : []));
    assert.equal(configPaths.length, 2);
    assert.equal(path.dirname(configPaths[0]), path.dirname(configPaths[1]));
    assert.equal(
      readFileSync(configPaths[0], 'utf8'),
      readFileSync(path.join(f.deployDir, 'docker-compose.deploy.yml'), 'utf8'),
    );
  }
}

function assertArchiveRetention(f, output, retained) {
  const evidenceDir = output.match(/evidence_dir=([^\s;]+)/)?.[1];
  assert.ok(evidenceDir, output);
  assert.equal(existsSync(path.join(evidenceDir, 'image.tar')), false);
  assert.equal(existsSync(path.join(evidenceDir, 'input.tar')), false);
  for (const name of [
    'manifest.json',
    'image-config.json',
    'predecessor.image',
    'compose.yml',
    'candidate.yml',
    'predecessor.yml',
  ]) {
    assert.equal(
      existsSync(path.join(evidenceDir, name)),
      true,
      `retained diagnostic metadata: ${name}`,
    );
  }
  assert.equal(existsSync(f.artifact), true, 'incoming artifact must remain untouched');
  assert.equal(sha256(readFileSync(f.artifact)), f.artifactSha);
}

describe('Mailshade foreground webhook deployment, offline contract', () => {
  test('success replaces only the exact service, waits for readiness and preserves persistent files', (t) => {
    const f = fixture(t);
    const before = f.snapshot();
    const result = f.run();
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /result=success/);
    assert.match(result.output, new RegExp(`predecessor=${previousImage}`));
    assert.equal(loadCalls(f).length, 1);
    assertScopedCompose(f, 1);
    assertArchiveRetention(f, result.output, false);
    assert.deepEqual(f.snapshot(), before);
    assert.doesNotMatch(result.output, /must-not-be-printed/);
    const requests = f.calls().filter((call) => call.tool === 'curl');
    assert.equal(requests.length, 4);
    assert.ok(
      requests.every((call) =>
        /^http:\/\/127\.0\.0\.1:3010\/(healthz|polar\/founder-quota)$/.test(call.args.at(-1)),
      ),
    );
    assert.equal(
      f.calls().some((call) => ['ssh', 'rsync', 'sudo', 'nginx'].includes(call.tool)),
      false,
    );
  });

  test('wrapper dispatch precedes local credential sourcing and every historical remote stage', (t) => {
    const f = fixture(t);
    const result = f.run(undefined, { wrapper: true });
    assert.equal(result.status, 0, result.output);
    assert.equal(existsSync(f.envSentinel), false);
    assertArchiveRetention(f, result.output, false);
    assert.equal(
      f.calls().some((call) => ['ssh', 'rsync', 'sudo', 'nginx'].includes(call.tool)),
      false,
    );
  });

  for (const containerdImageId of [false, true]) {
    test(`native single-image index accepts verified ${containerdImageId ? 'containerd manifest' : 'classic config'} ID`, (t) => {
      const f = fixture(t, { archive: { nativeIndex: true }, faults: { containerdImageId } });
      const result = f.run();
      assert.equal(result.status, 0, result.output);
      assertScopedCompose(f, 1);
      assertArchiveRetention(f, result.output, false);
      const expected = containerdImageId ? f.nativeManifestDigest : f.configId;
      const compose = composeCalls(f)[0].args;
      const override = compose[compose.lastIndexOf('-f') + 1];
      assert.equal(
        readFileSync(override, 'utf8'),
        `services:\n  mailshade-webhook:\n    image: ${expected}\n    mem_limit: 256m\n    memswap_limit: 384m\n`,
      );
      assert.ok(result.output.includes(`image=${expected}`));
      assert.ok(result.output.includes(`config=${f.configId}`));
    });
  }

  for (const [name, args] of [
    ['missing arguments', () => []],
    ['extra argument', (f) => [f.artifact, f.artifactSha, source, 'extra']],
    ['invalid hash shape', (f) => [f.artifact, 'bad', source]],
    ['mismatched artifact hash', (f) => [f.artifact, '0'.repeat(64), source]],
    ['invalid source commit', (f) => [f.artifact, f.artifactSha, 'release-latest']],
    ['relative archive path', (f) => ['image.tar', f.artifactSha, source]],
  ]) {
    test(`rejects ${name} before Docker or network fakes`, (t) => {
      const f = fixture(t);
      const result = f.run(args(f));
      assert.notEqual(result.status, 0);
      assert.equal(f.calls().length, 0, result.output);
    });
  }

  for (const [name, archive, expected] of [
    ['foreign tag', { tags: ['foreign/service:latest'] }, /exact Mailshade image tag/],
    [
      'additional tag',
      { tags: [`mailshade/webhook:jenkins-${source}`, 'mailshade/webhook:latest'] },
      /exact Mailshade image tag/,
    ],
    ['multiple images', { multipleImages: true }, /exact Mailshade image tag/],
    ['wrong architecture', { platform: 'arm64' }, /platform\/revision mismatch/],
    ['wrong operating system', { os: 'windows' }, /platform\/revision mismatch/],
    ['wrong revision label', { revision: '2'.repeat(40) }, /platform\/revision mismatch/],
    ['wrong config hash', { badConfigHash: true }, /config hash mismatch/],
    [
      'unsafe config path',
      { configPath: '../outside.json' },
      /unexpected Docker image config path/,
    ],
    [
      'malformed native index',
      { oci: true },
      /Docker index contains an unexpected image\/reference/,
    ],
    [
      'foreign native index tag',
      { nativeIndex: true, nativeIndexForeignTag: true },
      /Docker index contains an unexpected image\/reference/,
    ],
    [
      'native index config mismatch',
      { nativeIndex: true, nativeIndexWrongConfig: true },
      /Docker manifest disagrees/,
    ],
    [
      'native index layer mismatch',
      { nativeIndex: true, nativeIndexWrongLayers: true },
      /Docker manifest disagrees/,
    ],
    [
      'foreign legacy repositories tags',
      { repositories: { foreign: { latest: 'x' } } },
      /foreign legacy tags/,
    ],
  ]) {
    test(`rejects archive ${name} before Docker load`, (t) => {
      const f = fixture(t, { archive });
      const result = f.run();
      assert.notEqual(result.status, 0);
      assert.match(result.output, expected);
      assert.equal(dockerCalls(f).length, 0);
      assertNoReplacement(f);
    });
  }

  for (const name of ['.env.production', 'data/founder-counter.json']) {
    test(`rejects missing persistent ${name} without initializing anything`, (t) => {
      const f = fixture(t);
      rmSync(path.join(f.deployDir, name));
      const result = f.run();
      assert.notEqual(result.status, 0);
      assert.match(result.output, /missing\/nonregular existing file/);
      assert.equal(existsSync(path.join(f.deployDir, name)), false);
      assert.equal(dockerCalls(f).length, 0);
    });
  }

  test('rejects a symlinked ledger and leaves its target unchanged', (t) => {
    const f = fixture(t);
    const target = path.join(f.dir, 'untouched-ledger.json');
    writeFileSync(target, '{"sentinel":true}');
    rmSync(path.join(f.deployDir, 'data/founder-counter.json'));
    symlinkSync(target, path.join(f.deployDir, 'data/founder-counter.json'));
    const result = f.run();
    assert.notEqual(result.status, 0);
    assert.equal(readFileSync(target, 'utf8'), '{"sentinel":true}');
    assert.equal(dockerCalls(f).length, 0);
  });

  test('rejects malformed ledger JSON before image loading', (t) => {
    const f = fixture(t);
    writeFileSync(path.join(f.deployDir, 'data/founder-counter.json'), 'not-json');
    const result = f.run();
    assert.notEqual(result.status, 0);
    assert.match(result.output, /ledger is not JSON/);
    assert.equal(dockerCalls(f).length, 0);
  });

  test('refuses changed host Compose instead of expanding the image-only release', (t) => {
    const f = fixture(t);
    writeFileSync(path.join(f.deployDir, 'docker-compose.deploy.yml'), 'services: {}\n');
    const result = f.run();
    assert.notEqual(result.status, 0);
    assert.match(result.output, /Compose differs/);
    assert.equal(dockerCalls(f).length, 0);
  });

  for (const [name, fault] of [
    ['missing predecessor', 'predecessorMissing'],
    ['stopped predecessor', 'predecessorStopped'],
    ['unhealthy predecessor', 'predecessorUnhealthy'],
    ['foreign Compose project', 'wrongProject'],
    ['foreign Compose service', 'wrongService'],
    ['wrong Compose working directory', 'wrongCwd'],
    ['foreign data bind', 'wrongMount'],
    ['public host-port bind', 'publicPort'],
    ['unavailable predecessor image', 'predecessorImageMissing'],
    ['failed predecessor liveness', 'predecessorHealthzFailure'],
    ['unreadable predecessor ledger', 'predecessorQuotaFailure'],
  ]) {
    test(`refuses ${name} before loading or replacing`, (t) => {
      const f = fixture(t, { faults: { [fault]: true } });
      const result = f.run();
      assert.notEqual(result.status, 0);
      assert.equal(loadCalls(f).length, 0);
      assertNoReplacement(f);
    });
  }

  for (const [name, fault] of [
    ['failed Docker load', 'loadFailure'],
    ['wrong loaded config digest', 'loadedWrongImage'],
  ]) {
    test(`${name} does not unnecessarily restart the predecessor`, (t) => {
      const f = fixture(t, { faults: { [fault]: true } });
      const before = f.snapshot();
      const result = f.run();
      assert.notEqual(result.status, 0);
      assert.match(result.output, /result=failed-before-replace/);
      assert.equal(loadCalls(f).length, 1);
      assertNoReplacement(f);
      assertArchiveRetention(f, result.output, true);
      assert.deepEqual(f.snapshot(), before);
    });
  }

  for (const [name, fault] of [
    ['Compose wait failure', 'waitFailure'],
    ['Compose timeout', 'waitTimeout'],
    ['wrong running image', 'candidateWrongImage'],
    ['unhealthy running container', 'candidateUnhealthy'],
    ['HTTP liveness failure', 'candidateHealthzHttpFailure'],
    ['invalid liveness result', 'candidateHealthzInvalid'],
    ['HTTP ledger readiness failure', 'candidateQuotaHttpFailure'],
    ['invalid quota shape', 'candidateQuotaInvalid'],
  ]) {
    test(`${name} restores the exact predecessor but remains a failed deployment`, (t) => {
      const f = fixture(t, { faults: { [fault]: true } });
      const before = f.snapshot();
      const result = f.run();
      assert.equal(result.status, 70, result.output);
      assert.match(result.output, /result=failed-rolled-back/);
      assert.doesNotMatch(result.output, /result=success/);
      assertScopedCompose(f, 2);
      assertArchiveRetention(f, result.output, false);
      const rollback = composeCalls(f)[1].args;
      const override = rollback[rollback.lastIndexOf('-f') + 1];
      assert.equal(
        readFileSync(override, 'utf8'),
        `services:\n  mailshade-webhook:\n    image: ${previousImage}\n    mem_limit: 256m\n    memswap_limit: 384m\n`,
      );
      assert.deepEqual(f.snapshot(), before);
    });
  }

  test(
    'repeated SIGINT/SIGTERM during rollback cannot interrupt its bounded completion',
    { timeout: 20000 },
    async (t) => {
      const f = fixture(t, { faults: { waitFailure: true, rollbackGate: true } });
      const before = f.snapshot();
      const child = f.start();
      let output = '';
      let closed = false;
      let resolveRollback;
      let rejectRollback;
      const rollbackEntered = new Promise((resolve, reject) => {
        resolveRollback = resolve;
        rejectRollback = reject;
      });
      const collect = (chunk) => {
        output += chunk.toString();
        if (output.includes('fake Compose rollback waiting for release')) resolveRollback();
      };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
      const completed = new Promise((resolve, reject) => {
        child.once('error', (error) => {
          rejectRollback(error);
          reject(error);
        });
        child.once('close', (code, signal) => {
          closed = true;
          if (!output.includes('fake Compose rollback waiting for release')) {
            rejectRollback(
              new Error(`helper closed before rollback handshake: ${code}/${signal}\n${output}`),
            );
          }
          resolve({ code, signal });
        });
      });
      t.after(() => {
        if (!closed) {
          // The detached group contains this test's helper and local fakes only.
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch (error) {
            if (error.code !== 'ESRCH') throw error;
          }
        }
        child.stdin.destroy();
      });
      await rollbackEntered;
      assert.equal(child.kill('SIGINT'), true);
      assert.equal(child.kill('SIGTERM'), true);
      child.stdin.end('release-rollback\n');
      const result = await completed;
      assert.equal(result.signal, null, output);
      assert.equal(result.code, 70, output);
      assert.match(output, /fake Compose rollback completed after release/);
      assert.match(output, /result=failed-rolled-back/);
      assert.doesNotMatch(output, /result=success|result=recovery-required/);
      assertScopedCompose(f, 2);
      assertArchiveRetention(f, output, false);
      assert.deepEqual(f.snapshot(), before);
    },
  );

  for (const [name, fault] of [
    ['Compose rollback failure', 'rollbackFailure'],
    ['rollback readiness failure', 'rollbackHealthzFailure'],
  ]) {
    test(`${name} clearly requires recovery and preserves staging evidence`, (t) => {
      const f = fixture(t, { faults: { waitFailure: true, [fault]: true } });
      const result = f.run();
      assert.equal(result.status, 71, result.output);
      assert.match(result.output, /result=recovery-required/);
      assert.doesNotMatch(result.output, /result=success|result=failed-rolled-back/);
      assertScopedCompose(f, 2);
      assertArchiveRetention(f, result.output, true);
      const evidenceDir = result.output.match(/evidence_dir=([^\s;]+)/)?.[1];
      assert.ok(evidenceDir);
      assert.equal(existsSync(path.join(evidenceDir, 'predecessor.image')), true);
      assert.equal(existsSync(path.join(evidenceDir, 'image.tar')), false);
    });
  }
});

describe('Mailshade extension-only source publication, offline contract', () => {
  const sourceOnly = (entries) => [
    ...entries.filter((entry) => entry.name !== 'image.tar'),
    { name: 'deployment-scope.txt', data: Buffer.from('source-only\n').toString('base64') },
    { name: 'source-commit.txt', data: Buffer.from(source + '\n').toString('base64') },
  ];

  test('publishes exact five source files without inspecting or replacing Docker/billing/nginx', (t) => {
    const f = combinedFixture(t, { publication: { transform: sourceOnly } });
    const before = f.snapshot();
    const result = f.runCombined({ wrapper: true });
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /result=source-only-verified/);
    assert.equal(
      f.calls().filter((call) => ['docker', 'nginx', 'timeout'].includes(call.tool)).length,
      0,
    );
    assert.equal(sourceRequests(f).length, 5);
    for (const [name, bytes] of Object.entries(f.files)) {
      assert.deepEqual(readFileSync(path.join(f.site, name.slice(5))), bytes);
    }
    assert.deepEqual(f.snapshot(), before);
    assert.equal(existsSync(f.envSentinel), false);
    assert.equal(
      readdirSync(f.dir).filter((name) => name.startsWith('.mailshade-source-')).length,
      0,
    );
  });

  for (const [name, transform] of [
    [
      'foreign image',
      (entries) => sourceOnly(entries).concat(entries.find((entry) => entry.name === 'image.tar')),
    ],
    [
      'billing page',
      (entries) =>
        sourceOnly(entries).concat({
          name: 'site/index.html',
          data: Buffer.from('foreign').toString('base64'),
        }),
    ],
    [
      'wrong source',
      (entries) =>
        sourceOnly(entries).map((entry) =>
          entry.name === 'source-commit.txt'
            ? { ...entry, data: Buffer.from('b'.repeat(40) + '\n').toString('base64') }
            : entry,
        ),
    ],
  ])
    test(`rejects ${name} before source writes`, (t) => {
      const f = combinedFixture(t, { publication: { transform } });
      const before = f.siteSnapshot();
      const result = f.runCombined();
      assert.notEqual(result.status, 0, result.output);
      assertSourceUntouched(f, before);
      assert.equal(f.calls().filter((call) => call.tool === 'docker').length, 0);
      assert.equal(
        readdirSync(f.dir).filter((name) => name.startsWith('.mailshade-source-')).length,
        0,
      );
    });
});

describe('Mailshade combined webhook and corresponding-source release, offline contract', () => {
  test('six-file bundle uses existing wrapper and publishes only after healthy image acceptance', (t) => {
    const f = combinedFixture(t);
    const before = f.snapshot();
    const result = f.runCombined({ wrapper: true });
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /source-publication=verified/);
    assert.match(result.output, new RegExp(`source_sha256=${f.digest}`));
    assert.match(result.output, /result=success/);
    assert.equal(loadCalls(f).length, 1);
    assertScopedCompose(f, 1);
    assertPublishedSource(f);
    assert.deepEqual(f.snapshot(), before);
    assert.equal(sha256(readFileSync(f.combinedArtifact)), f.combinedSha);
    const evidence = result.output.match(/evidence_dir=([^\s;]+)/)?.[1];
    assert.ok(evidence);
    assert.equal(existsSync(path.join(evidence, 'input.tar')), false);
    assert.equal(existsSync(path.join(evidence, 'image.tar')), false);
    assert.equal(existsSync(path.join(evidence, 'source-public/index.html')), false);
  });

  test('matching immutable versioned files are retained, not rewritten', (t) => {
    const f = combinedFixture(t);
    const immutable = [sourceVersioned, `${sourceVersioned}.sha256`].map((name) => {
      const file = path.join(f.site, 'downloads', name);
      writeFileSync(file, f.files[`site/downloads/${name}`], { mode: 0o644 });
      return { file, stat: statSync(file) };
    });
    const result = f.runCombined();
    assert.equal(result.status, 0, result.output);
    assert.equal(sourceInstalls(f).length, 3);
    for (const entry of immutable) {
      const after = statSync(entry.file);
      assert.equal(after.ino, entry.stat.ino);
      assert.equal(after.mtimeMs, entry.stat.mtimeMs);
    }
    assertPublishedSource(f);
  });

  const invalidBundles = [
    ['missing source file', { transform: (entries) => entries.slice(0, -1) }],
    ['missing image', { transform: (entries) => entries.slice(1) }],
    [
      'extra file',
      { transform: (entries) => [...entries, { name: 'site/foreign.txt', data: 'eA==' }] },
    ],
    ['duplicate member', { transform: (entries) => [...entries, entries[0]] }],
    [
      'parent traversal',
      { transform: (entries) => [...entries, { name: '../outside', data: 'eA==' }] },
    ],
    [
      'absolute member',
      { transform: (entries) => [...entries, { name: '/tmp/foreign-source', data: 'eA==' }] },
    ],
    [
      'noncanonical dotted member',
      {
        transform: (entries) =>
          entries.map((entry, index) =>
            index === 1 ? { ...entry, name: './site/source/index.html' } : entry,
          ),
      },
    ],
    [
      'symlink member',
      {
        transform: (entries) =>
          entries.map((entry, index) =>
            index === 2 ? { ...entry, type: 'symlink', linkname: '/outside' } : entry,
          ),
      },
    ],
    [
      'hardlink member',
      {
        transform: (entries) =>
          entries.map((entry, index) =>
            index === 2 ? { ...entry, type: 'hardlink', linkname: 'image.tar' } : entry,
          ),
      },
    ],
    [
      'directory member',
      { transform: (entries) => [...entries, { name: 'site/', type: 'directory' }] },
    ],
    [
      'device member',
      {
        transform: (entries) =>
          entries.map((entry, index) => (index === 2 ? { ...entry, type: 'device' } : entry)),
      },
    ],
    [
      'PAX metadata',
      {
        pax: true,
        transform: (entries) =>
          entries.map((entry, index) =>
            index === 2 ? { ...entry, pax: { comment: 'unapproved metadata' } } : entry,
          ),
      },
    ],
    ['nonzero trailing data', { trailing: true }],
    ['compressed outer archive', { mode: 'w:gz' }],
    [
      'empty member',
      {
        transform: (entries) =>
          entries.map((entry, index) => (index === 2 ? { ...entry, data: '' } : entry)),
      },
    ],
    [
      'different source alias',
      {
        transform: (entries) =>
          entries.map((entry) =>
            entry.name === `site/downloads/${sourceCurrent}`
              ? { ...entry, data: Buffer.from('different alias').toString('base64') }
              : entry,
          ),
      },
    ],
    [
      'incorrect checksum digest',
      {
        transform: (entries) =>
          entries.map((entry) =>
            entry.name.endsWith('.sha256')
              ? {
                  ...entry,
                  data: Buffer.from(
                    `${'0'.repeat(64)}  ${path.basename(entry.name, '.sha256')}\n`,
                  ).toString('base64'),
                }
              : entry,
          ),
      },
    ],
    [
      'incorrect checksum filename',
      {
        transform: (entries) =>
          entries.map((entry) =>
            entry.name.endsWith('.sha256')
              ? {
                  ...entry,
                  data: Buffer.from(
                    Buffer.from(entry.data, 'base64').toString().replace('mailshade-', 'foreign-'),
                  ).toString('base64'),
                }
              : entry,
          ),
      },
    ],
    [
      'checksum second line',
      {
        transform: (entries) =>
          entries.map((entry) =>
            entry.name.endsWith('.sha256')
              ? {
                  ...entry,
                  data: Buffer.concat([
                    Buffer.from(entry.data, 'base64'),
                    Buffer.from('extra conflicting line\n'),
                  ]).toString('base64'),
                }
              : entry,
          ),
      },
    ],
    [
      'missing stable source link',
      {
        transform: (entries) =>
          entries.map((entry, index) =>
            index === 1
              ? { ...entry, data: Buffer.from('<h1>No download</h1>').toString('base64') }
              : entry,
          ),
      },
    ],
    [
      'oversized source page',
      {
        transform: (entries) =>
          entries.map((entry, index) =>
            index === 1
              ? { ...entry, data: Buffer.alloc(1024 * 1024 + 1, 65).toString('base64') }
              : entry,
          ),
      },
    ],
    [
      'oversized checksum',
      {
        transform: (entries) =>
          entries.map((entry) =>
            entry.name.endsWith('.sha256')
              ? { ...entry, data: Buffer.alloc(4097, 65).toString('base64') }
              : entry,
          ),
      },
    ],
  ];
  for (const [name, publication] of invalidBundles) {
    test(`${name} is rejected before any Docker call or publication`, (t) => {
      const f = combinedFixture(t, { publication });
      const before = f.snapshot();
      const siteBefore = f.siteSnapshot();
      const result = f.runCombined();
      assert.notEqual(result.status, 0, result.output);
      assert.equal(dockerCalls(f).length, 0, result.output);
      assertNoReplacement(f);
      assertSourceUntouched(f, siteBefore);
      assert.deepEqual(f.snapshot(), before);
      assert.doesNotMatch(result.output, /result=success|source-publication=verified/);
    });
  }

  for (const name of ['versioned archive conflict', 'immutable checksum second line']) {
    test(`${name} fails before Docker and leaves existing source intact`, (t) => {
      const f = combinedFixture(t);
      const filename =
        name === 'versioned archive conflict' ? sourceVersioned : `${sourceVersioned}.sha256`;
      const bytes =
        name === 'versioned archive conflict'
          ? Buffer.from('existing immutable source')
          : Buffer.concat([
              f.files[`site/downloads/${filename}`],
              Buffer.from('extra conflicting line\n'),
            ]);
      writeFileSync(path.join(f.site, 'downloads', filename), bytes);
      const before = f.siteSnapshot();
      const result = f.runCombined();
      assert.notEqual(result.status, 0, result.output);
      assert.match(result.output, /immutable versioned source .* conflicts/);
      assert.equal(dockerCalls(f).length, 0);
      assertSourceUntouched(f, before);
    });
  }

  for (const name of ['source directory', 'current archive target']) {
    test(`symlink ${name} is refused before Docker without modifying outside target`, (t) => {
      const f = combinedFixture(t);
      const outside = path.join(f.dir, 'outside');
      mkdirSync(outside);
      const sentinel = path.join(outside, 'sentinel');
      writeFileSync(sentinel, 'outside is unchanged');
      if (name === 'source directory') {
        rmSync(path.join(f.site, 'source'), { recursive: true });
        symlinkSync(outside, path.join(f.site, 'source'));
      } else symlinkSync(sentinel, path.join(f.site, 'downloads', sourceCurrent));
      const result = f.runCombined();
      assert.notEqual(result.status, 0, result.output);
      assert.equal(dockerCalls(f).length, 0);
      assert.equal(sourceInstalls(f).length, 0);
      assert.equal(readFileSync(sentinel, 'utf8'), 'outside is unchanged');
    });
  }

  for (const [faults, status] of [
    [{ candidateHealthzHttpFailure: true }, 70],
    [{ waitFailure: true, rollbackFailure: true }, 71],
  ]) {
    test(`candidate failure retains existing image recovery semantics (${status}) and never publishes source`, (t) => {
      const f = combinedFixture(t, { faults });
      const before = f.snapshot();
      const siteBefore = f.siteSnapshot();
      const result = f.runCombined();
      assert.equal(result.status, status, result.output);
      assertScopedCompose(f, 2);
      assertSourceUntouched(f, siteBefore);
      assert.deepEqual(f.snapshot(), before);
      assert.doesNotMatch(
        result.output,
        /result=success|source-publication=verified|stage=source-publication/,
      );
    });
  }

  for (const [name, faults] of [
    ['partial install failure', { sourceInstallFailure: true }],
    ['public HTTP failure', { sourcePublicFailure: true }],
    ['public source corruption', { sourcePublicCorrupt: `downloads/${sourceVersioned}` }],
    ['public checksum second line', { sourcePublicAppend: `downloads/${sourceVersioned}.sha256` }],
    [
      'public alias checksum second line',
      { sourcePublicAppend: `downloads/${sourceCurrent}.sha256` },
    ],
  ]) {
    test(`${name} returns 72 with healthy candidate retained and no automatic image rollback`, (t) => {
      const f = combinedFixture(t, { faults });
      const before = f.snapshot();
      const result = f.runCombined();
      assert.equal(result.status, 72, result.output);
      assert.match(result.output, /result=source-publication-failed healthy_image=/);
      assert.match(
        result.output,
        /source files may be partially installed; image retained, no automatic rollback or resubmission/,
      );
      assert.doesNotMatch(
        result.output,
        /result=success|result=failed-rolled-back|source-publication=verified/,
      );
      assertScopedCompose(f, 1);
      assert.deepEqual(f.snapshot(), before);
      assert.ok(sourceInstalls(f).every((call) => call.candidateReady === true));
      assert.ok(sourceRequests(f).length <= 5, 'public readback does not retry');
      assert.equal(
        readFileSync(path.join(f.site, 'downloads', sourceVersioned), 'utf8'),
        f.files[`site/downloads/${sourceVersioned}`].toString(),
      );
      const evidence = result.output.match(/evidence_dir=([^\s;]+)/)?.[1];
      assert.ok(evidence);
      assert.equal(existsSync(path.join(evidence, 'input.tar')), false);
      assert.equal(existsSync(path.join(evidence, 'image.tar')), false);
    });
  }

  const realArtifact = path.join(root, '.output/combined-release/mailshade-1.2.3-release.tar');
  test(
    'exact real 1.2.3 combined bundle passes with all external effects replaced by offline fakes',
    {
      skip:
        !existsSync(realArtifact) &&
        'local release bundle not present; synthetic contract cases still run',
    },
    (t) => {
      assert.equal(statSync(realArtifact).size, 82638336);
      const digest = sha256(readFileSync(realArtifact));
      assert.equal(digest, '0fab9b34278b39f1e8a98439a840d7b3d777bd85d408ddf84f43cba2e5ca86db');
      const f = combinedFixture(t);
      const realImage = path.join(f.dir, 'real-image.tar');
      writeFileSync(
        realImage,
        execFileSync('tar', ['-xOf', realArtifact, 'image.tar'], { maxBuffer: 128 * 1024 * 1024 }),
      );
      const manifest = JSON.parse(
        execFileSync('tar', ['-xOf', realImage, 'manifest.json'], { encoding: 'utf8' }),
      );
      const config = execFileSync('tar', ['-xOf', realImage, manifest[0].Config]);
      const revision = JSON.parse(config).config.Labels['org.opencontainers.image.revision'];
      assert.equal(revision, 'efba61b42e3b494e625045d21c65229613e46d64');
      const optionsFile = path.join(f.dir, 'options.json');
      writeFileSync(
        optionsFile,
        JSON.stringify({
          ...JSON.parse(readFileSync(optionsFile, 'utf8')),
          source: revision,
          imageId: `sha256:${sha256(config)}`,
        }),
      );
      const expected = Object.fromEntries(
        Object.keys(f.files).map((name) => [
          name,
          execFileSync('tar', ['-xOf', realArtifact, name], { maxBuffer: 64 * 1024 * 1024 }),
        ]),
      );
      const before = f.snapshot();
      const result = f.run([realArtifact, digest, revision], { wrapper: true });
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, /result=success/);
      assert.match(
        result.output,
        /source_sha256=a9cfaad3ac59fc0578620e6f0627e50557bf12073518fa7800c2e24988fa291a/,
      );
      assertScopedCompose(f, 1);
      assertPublishedSource(f, expected);
      assert.deepEqual(f.snapshot(), before);
      assert.equal(sha256(readFileSync(realArtifact)), digest, 'release input remains untouched');
    },
  );
});

const liveBilling = {
  LEMON_API_KEY: 'eyJ' + 'x'.repeat(120),
  LEMON_STORE_ID: '493219',
  LEMON_WEBHOOK_SECRET: 'a'.repeat(40),
  LEMON_TEST_MODE: 'false',
  LEMON_CHECKOUT_ENABLED: 'true',
  ...Object.fromEntries(
    ['MONTHLY', 'ANNUAL', 'LIFETIME', 'FOUNDERS'].flatMap((plan, index) => [
      ['LEMON_' + plan + '_PRODUCT_ID', String(100 + index)],
      ['LEMON_' + plan + '_VARIANT_ID', String(200 + index)],
    ]),
  ),
};
const billingText = (settings = liveBilling) =>
  Object.entries(settings)
    .map(([key, value]) => `${key}=${value}\n`)
    .join('');

describe('Mailshade live billing deployment through existing Compose command', () => {
  test('publishes only the own auth vhost after backend health and preserves its mode', (t) => {
    const f = combinedFixture(t, { publication: { billingEnv: billingText() } });
    const result = f.runCombined();
    assert.equal(result.status, 0, result.output);
    assert.deepEqual(
      readFileSync(f.nginxFile),
      readFileSync(path.join(root, 'infra/nginx/auth.mailshade.org.conf')),
    );
    assert.equal(statSync(f.nginxFile).mode & 0o777, 0o644);
    assert.deepEqual(
      f
        .calls()
        .filter((call) => call.tool === 'nginx')
        .map((call) => call.args),
      [['-t'], ['-s', 'reload']],
    );
    assert.equal(
      f.calls().some((call) => ['ssh', 'rsync', 'sudo'].includes(call.tool)),
      false,
    );
  });

  for (const fault of ['nginxSyntaxFailure', 'nginxReloadFailure']) {
    test(`${fault} restores the exact old auth vhost and retains the healthy backend`, (t) => {
      const f = combinedFixture(t, {
        publication: { billingEnv: billingText() },
        faults: { [fault]: true },
      });
      const before = readFileSync(f.nginxFile);
      const siteBefore = f.siteSnapshot();
      const result = f.runCombined();
      assert.equal(result.status, 72, result.output);
      assert.deepEqual(readFileSync(f.nginxFile), before);
      assert.equal(statSync(f.nginxFile).mode & 0o777, 0o644);
      assert.equal(composeCalls(f).length, 1);
      assertSourceUntouched(f, siteBefore);
      assert.match(result.output, /own auth vhost restored/);
      assert.deepEqual(
        f
          .calls()
          .filter((call) => call.tool === 'nginx')
          .at(-1).args,
        ['-s', 'reload'],
      );
    });
  }

  test('an already current auth vhost is not rewritten or reloaded', (t) => {
    const f = combinedFixture(t, { publication: { billingEnv: billingText() } });
    copyFileSync(path.join(root, 'infra/nginx/auth.mailshade.org.conf'), f.nginxFile);
    const result = f.runCombined();
    assert.equal(result.status, 0, result.output);
    assert.equal(f.calls().filter((call) => call.tool === 'nginx').length, 0);
  });

  test('live config layers onto untouched Polar env, publishes billing pages and removes payload copies', (t) => {
    const pages = Object.fromEntries(
      [
        'index.html',
        'upgrade-success/index.html',
        'assets/upgrade-success.js',
        'privacy/index.html',
        'terms/index.html',
        'refund/index.html',
      ].map((name) => ['site/' + name, Buffer.from('billing page ' + name + '\n')]),
    );
    const f = combinedFixture(t, { publication: { billingEnv: billingText(), pages } });
    const before = f.snapshot();
    const result = f.runCombined();
    assert.equal(result.status, 0, result.output);
    assert.deepEqual(f.snapshot(), before);
    const work = result.output.match(/evidence_dir=([^\s;]+)/)[1];
    assert.equal(readFileSync(path.join(work, 'billing.env'), 'utf8'), billingText());
    assert.equal(statSync(path.join(work, 'billing.env')).mode & 0o777, 0o600);
    assert.match(
      readFileSync(path.join(work, 'candidate.yml'), 'utf8'),
      new RegExp('env_file:\\n      - "' + work + '/billing.env"'),
    );
    assert.doesNotMatch(readFileSync(path.join(work, 'predecessor.yml'), 'utf8'), /env_file/);
    for (const [name, bytes] of Object.entries(f.files))
      assert.deepEqual(readFileSync(path.join(f.site, name.slice(5))), bytes);
    assert.equal(sourceRequests(f).length, 11);
    for (const name of ['input.tar', 'image.tar', 'site', 'source-public', 'runtime-env.json'])
      assert.equal(existsSync(path.join(work, name)), false, name);
    assert.doesNotMatch(
      result.output,
      new RegExp(liveBilling.LEMON_API_KEY + '|' + liveBilling.LEMON_WEBHOOK_SECRET),
    );
  });

  for (const [name, settings] of [
    ['foreign store', { ...liveBilling, LEMON_STORE_ID: '493234' }],
    ['test mode', { ...liveBilling, LEMON_TEST_MODE: 'true' }],
    ['foreign setting', { ...liveBilling, HOST: '0.0.0.0' }],
    ['shell expression', { ...liveBilling, LEMON_API_KEY: '$(touch should-not-run)' }],
    [
      'missing key',
      Object.fromEntries(Object.entries(liveBilling).filter(([key]) => key !== 'LEMON_API_KEY')),
    ],
  ])
    test(`rejects ${name} before loading/replacing image and removes private staging`, (t) => {
      const f = combinedFixture(t, { publication: { billingEnv: billingText(settings) } });
      const before = f.snapshot();
      const result = f.runCombined();
      assert.notEqual(result.status, 0, result.output);
      assert.equal(loadCalls(f).length, 0);
      assertNoReplacement(f);
      assert.deepEqual(f.snapshot(), before);
      const work = result.output.match(/evidence_dir=([^\s;]+)/)[1];
      for (const name of ['input.tar', 'image.tar', 'billing.env', 'runtime-env.json', 'site'])
        assert.equal(existsSync(path.join(work, name)), false, name);
    });

  test('failed replacement restores predecessor Lemon env and preserves the host env unchanged', (t) => {
    const previous = [
      'POLAR_ACCESS_TOKEN=placeholder',
      'LEMON_API_KEY=old-live-key',
      'LEMON_STORE_ID=493219',
      'LEMON_TEST_MODE=false',
    ];
    const f = combinedFixture(t, {
      publication: { billingEnv: billingText() },
      faults: { waitFailure: true, previousLemonEnv: previous },
    });
    const before = f.snapshot();
    const result = f.runCombined();
    assert.equal(result.status, 70, result.output);
    assert.deepEqual(f.snapshot(), before);
    const work = result.output.match(/evidence_dir=([^\s;]+)/)[1];
    const predecessorFile = path.join(work, 'predecessor-billing.env');
    assert.equal(
      readFileSync(predecessorFile, 'utf8'),
      previous.filter((x) => x.startsWith('LEMON_')).join('\n') + '\n',
    );
    assert.equal(statSync(predecessorFile).mode & 0o777, 0o600);
    assert.match(
      readFileSync(path.join(work, 'predecessor.yml'), 'utf8'),
      /predecessor-billing\.env/,
    );
    assert.equal(existsSync(path.join(work, 'billing.env')), false);
    assertScopedCompose(f, 2);
    assert.doesNotMatch(result.output, /old-live-key|placeholder/);
  });
});
