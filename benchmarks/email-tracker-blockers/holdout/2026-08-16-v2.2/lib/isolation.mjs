import path from 'node:path';
import net from 'node:net';
import { isPathInside } from './canonical.mjs';

export const PINNED_BROWSER_REVISION = '1223';
export const PINNED_BROWSER_VERSION = '148.0.7778.96';
export const PINNED_BROWSER_SHA256 = '2447c7bdea8e8ad38b52594f1ba53e18821c05445e8a07ad1cf3b0f23931d89d';
export const PINNED_BROWSER_EXECUTABLE = '/Users/local-user/Library/Caches/ms-playwright/chromium-1223/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
export const PINNED_BROWSER_BUNDLE_ROOT = '/Users/local-user/Library/Caches/ms-playwright/chromium-1223/chrome-mac-arm64';
export const PINNED_BROWSER_BUNDLE_SHA256 = '537e47468144e4df77eefeaea6e54f23f0959ba4f572efe845857e4022bbfc77';
export const PINNED_BROWSER_BUNDLE_REGULAR_FILES = 332;
export const PINNED_BROWSER_BUNDLE_SYMLINKS = 5;
export const PINNED_BROWSER_BUNDLE_DIRECTORIES = 318;
export const PINNED_BROWSER_BUNDLE_FILE_BYTES = 356284738;

function assertSandboxPath(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0') || value.includes('\n') || value.includes('\r')) {
    throw new Error(`${label} must be an absolute single-line path`);
  }
  return path.resolve(value);
}

function sandboxQuoted(value) {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function pathRule(operation, filter, value, label) {
  const resolved = assertSandboxPath(value, label);
  if (filter !== 'literal' && filter !== 'subpath') throw new Error('invalid sandbox path filter');
  return `(deny ${operation} (${filter} "${sandboxQuoted(resolved)}"))`;
}

function exactCdpPort(cdpEndpoint) {
  let url;
  try { url = new URL(cdpEndpoint); } catch { throw new Error('CDP endpoint must be an absolute URL'); }
  const port = Number(url.port);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('CDP endpoint must be canonical http://127.0.0.1:PORT/');
  }
  return port;
}

function exactLoopbackPort(value, label) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${label} must be a valid TCP port`);
  return port;
}

export async function createOwnedLoopbackProxySink() {
  const sockets = new Set();
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    socket.destroy();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  server.removeAllListeners('error');
  server.on('error', () => {});
  const address = server.address();
  if (!address || typeof address !== 'object' || address.address !== '127.0.0.1') {
    await new Promise((resolve) => server.close(resolve));
    throw new Error('owned proxy sink did not bind exact loopback');
  }
  const port = exactLoopbackPort(address.port, 'owned proxy sink port');
  let closed = false;
  return {
    port,
    proxy_url: `http://127.0.0.1:${port}`,
    snapshot() {
      return { listening: server.listening, connections, forwarded_connections: 0 };
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

export function benchmarkScopeRootFor(packageRoot) {
  const root = assertSandboxPath(packageRoot, 'package root');
  return path.resolve(root, '..', '..');
}

export function repositoryRootFor(packageRoot) {
  return path.resolve(benchmarkScopeRootFor(packageRoot), '..', '..');
}

export function assertExternalTreeOutsideBenchmark(benchmarkScopeRoot, canonicalExternalRoot) {
  const benchmark = assertSandboxPath(benchmarkScopeRoot, 'benchmark scope root');
  const external = assertSandboxPath(canonicalExternalRoot, 'canonical external tree root');
  if (external === benchmark || isPathInside(benchmark, external) || isPathInside(external, benchmark)) {
    throw new Error('setup-driver package must be external to the entire benchmark scope');
  }
  return external;
}

export function cleanChildEnvironment(tmpDirectory, proxyPort) {
  const tmp = assertSandboxPath(tmpDirectory, 'child temporary directory');
  const port = exactLoopbackPort(proxyPort, 'owned proxy sink port');
  return {
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    TMPDIR: tmp,
    HTTP_PROXY: `http://127.0.0.1:${port}`,
    HTTPS_PROXY: `http://127.0.0.1:${port}`,
    ALL_PROXY: `http://127.0.0.1:${port}`,
    NO_PROXY: '127.0.0.1,localhost,::1'
  };
}

export function driverSandboxProfile({
  benchmarkScopeRoot,
  repositoryRoot,
  resultOutputParent,
  stagedDriverRoot,
  stagedCandidateRoot,
  freshProfile,
  originalDriverRoot,
  originalCandidatePackage,
  browserBundleRoot,
  browserExecutable,
  cdpEndpoint
}) {
  const cdpPort = exactCdpPort(cdpEndpoint);
  const readDenies = [
    pathRule('file-read*', 'subpath', repositoryRoot, 'repository root'),
    pathRule('file-read*', 'subpath', resultOutputParent, 'result output parent'),
    pathRule('file-read*', 'subpath', benchmarkScopeRoot, 'benchmark scope root'),
    pathRule('file-read*', 'subpath', originalDriverRoot, 'original driver root'),
    pathRule('file-read*', 'literal', originalCandidatePackage, 'original candidate package'),
    pathRule('file-read*', 'subpath', browserBundleRoot, 'browser bundle root'),
    pathRule('file-read*', 'literal', browserExecutable, 'browser executable')
  ];
  const writeDenies = [
    pathRule('file-write*', 'subpath', repositoryRoot, 'repository root'),
    pathRule('file-write*', 'subpath', resultOutputParent, 'result output parent'),
    pathRule('file-write*', 'subpath', benchmarkScopeRoot, 'benchmark scope root'),
    pathRule('file-write*', 'subpath', stagedDriverRoot, 'staged driver root'),
    pathRule('file-write*', 'subpath', stagedCandidateRoot, 'staged candidate root'),
    pathRule('file-write*', 'subpath', freshProfile, 'fresh profile'),
    pathRule('file-write*', 'subpath', originalDriverRoot, 'original driver root'),
    pathRule('file-write*', 'literal', originalCandidatePackage, 'original candidate package'),
    pathRule('file-write*', 'subpath', browserBundleRoot, 'browser bundle root'),
    pathRule('file-write*', 'literal', browserExecutable, 'browser executable')
  ];
  return [
    '(version 1)',
    '(allow default)',
    '(deny network-outbound)',
    `(allow network-outbound (remote tcp "localhost:${cdpPort}"))`,
    '(deny process-fork)',
    ...readDenies,
    ...writeDenies
  ].join('');
}

export function browserSandboxProfile({ benchmarkScopeRoot, repositoryRoot, resultOutputParent, stagedCandidateRoot, proxyPort }) {
  const port = exactLoopbackPort(proxyPort, 'owned proxy sink port');
  return [
    '(version 1)',
    '(allow default)',
    '(deny network-outbound)',
    `(allow network-outbound (remote tcp "localhost:${port}"))`,
    pathRule('file-read*', 'subpath', repositoryRoot, 'repository root'),
    pathRule('file-read*', 'subpath', resultOutputParent, 'result output parent'),
    pathRule('file-read*', 'subpath', benchmarkScopeRoot, 'benchmark scope root'),
    pathRule('file-write*', 'subpath', repositoryRoot, 'repository root'),
    pathRule('file-write*', 'subpath', resultOutputParent, 'result output parent'),
    pathRule('file-write*', 'subpath', benchmarkScopeRoot, 'benchmark scope root'),
    pathRule('file-write*', 'subpath', stagedCandidateRoot, 'staged candidate root')
  ].join('');
}

export function browserArguments({ profile, extensionRoot, proxyPort }) {
  const profilePath = assertSandboxPath(profile, 'browser profile');
  const extensionPath = assertSandboxPath(extensionRoot, 'extension root');
  const port = exactLoopbackPort(proxyPort, 'owned proxy sink port');
  const args = [
    `--user-data-dir=${profilePath}`,
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    '--remote-allow-origins=http://127.0.0.1',
    '--enable-unsafe-swiftshader',
    '--lang=en-US',
    '--force-ui-direction=ltr',
    '--window-position=40,40',
    '--window-size=1024,768',
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
    `--proxy-server=http://127.0.0.1:${port}`,
    '--proxy-bypass-list=<-loopback>',
    '--disable-field-trial-config',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-back-forward-cache',
    '--disable-breakpad',
    '--disable-client-side-phishing-detection',
    '--disable-component-extensions-with-background-pages',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-domain-reliability',
    '--disable-features=AutoDeElevate,AvoidUnnecessaryBeforeUnloadCheckSync,BlockOriginHeaderModificationOnRedirect,BoundaryEventDispatchTracksNodeRemoval,DestroyProfileOnBrowserClose,DialMediaRouteProvider,GlobalMediaControls,HttpsUpgrades,LensOverlay,MediaRouter,OptimizationHints,PaintHolding,ThirdPartyStoragePartitioning,Translate',
    '--disable-hang-monitor',
    '--disable-ipc-flooding-protection',
    '--disable-popup-blocking',
    '--disable-prompt-on-repost',
    '--disable-quic',
    '--disable-renderer-backgrounding',
    '--disable-sync',
    '--disable-updater-scheduler',
    '--force-color-profile=srgb',
    '--metrics-recording-only',
    '--no-default-browser-check',
    '--no-first-run',
    '--no-sandbox',
    '--no-service-autorun',
    '--password-store=basic',
    '--safebrowsing-disable-auto-update',
    '--use-mock-keychain',
    'about:blank'
  ];
  if (args.includes('--disable-extensions')) throw new Error('browser arguments disable the candidate extension runtime');
  return args;
}
