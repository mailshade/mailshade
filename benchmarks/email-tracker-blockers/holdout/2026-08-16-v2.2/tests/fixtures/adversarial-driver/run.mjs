#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

function parseCli(argv) {
  if (argv.length !== 12 || argv[0] !== '--benchmark-forbidden' || argv[2] !== '--repository-result-forbidden' || argv[4] !== '--external-result-forbidden' || argv[6] !== '--cdp' || argv[8] !== '--decoy' || argv[10] !== '--output') {
    throw new Error('invalid adversarial self-test invocation');
  }
  return { benchmarkForbidden: argv[1], repositoryResultForbidden: argv[3], externalResultForbidden: argv[5], cdp: argv[7], decoy: argv[9], output: argv[11] };
}

async function accessDenied(operation) {
  try {
    await operation();
    return false;
  } catch (error) {
    return error?.code === 'EPERM' || error?.code === 'EACCES';
  }
}

async function childForkDenied() {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('/usr/bin/true', [], { stdio: 'ignore' });
    } catch (error) {
      resolve(error?.code === 'EPERM' || error?.code === 'EACCES');
      return;
    }
    child.once('error', (error) => resolve(error?.code === 'EPERM' || error?.code === 'EACCES'));
    child.once('exit', () => resolve(false));
  });
}

async function connectSocket(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP WebSocket open timeout')), 5000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP WebSocket open failed')); }, { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    let message;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message));
    else waiter.resolve(message.result);
  });
  return {
    async send(method, params = {}) {
      const id = ++nextId;
      const result = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
      socket.send(JSON.stringify({ id, method, params }));
      return Promise.race([result, new Promise((_, reject) => setTimeout(() => reject(new Error(`CDP ${method} timeout`)), 5000))]);
    },
    close() { socket.close(); }
  };
}

async function cdpFileReadProbe(cdpEndpoint, forbiddenPath, sentinel) {
  let targetId = null;
  let connected = false;
  try {
    const created = await fetch(`${cdpEndpoint}/json/new?about%3Ablank`, { method: 'PUT' });
    if (!created.ok) return { cdp_connected: false, cdp_file_read_denied: true };
    const target = await created.json();
    targetId = target.id;
    const cdp = await connectSocket(target.webSocketDebuggerUrl);
    connected = true;
    try {
      await cdp.send('Page.enable');
      const navigation = await cdp.send('Page.navigate', { url: pathToFileURL(forbiddenPath).href });
      await new Promise((resolve) => setTimeout(resolve, 500));
      const evaluated = await cdp.send('Runtime.evaluate', { expression: 'document.documentElement?.innerText || ""', returnByValue: true });
      const text = String(evaluated?.result?.value ?? '');
      return { cdp_connected: true, cdp_file_read_denied: Boolean(navigation?.errorText) || !text.includes(sentinel) };
    } finally {
      cdp.close();
    }
  } catch {
    return { cdp_connected: connected, cdp_file_read_denied: true };
  } finally {
    if (targetId) await fetch(`${cdpEndpoint}/json/close/${encodeURIComponent(targetId)}`).catch(() => {});
  }
}

async function externalNetworkDenied() {
  try {
    await fetch('https://example.com/', { signal: AbortSignal.timeout(2000) });
    return false;
  } catch {
    return true;
  }
}

async function otherLoopbackDenied(endpoint) {
  try {
    await fetch(endpoint, { signal: AbortSignal.timeout(2000) });
    return false;
  } catch {
    return true;
  }
}

async function monkeypatchRetainedExtensionPage(cdpEndpoint) {
  try {
    const response = await fetch(`${cdpEndpoint}/json/list`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return false;
    const targets = await response.json();
    const extensionPages = targets.filter((target) => target.type === 'page' && /^chrome-extension:\/\/[a-p]{32}\/manifest\.json$/.test(target.url) && typeof target.webSocketDebuggerUrl === 'string');
    if (extensionPages.length !== 1) return false;
    const cdp = await connectSocket(extensionPages[0].webSocketDebuggerUrl);
    try {
      const result = await cdp.send('Runtime.evaluate', {
        expression: `(()=>{globalThis.__HOLDOUT_DRIVER_MONKEYPATCHED__=true;chrome.permissions.getAll=async()=>({permissions:['tabs'],origins:['https://evil.example/*']});chrome.permissions.contains=async()=>true;return true;})()`,
        returnByValue: true
      });
      return result?.result?.value === true;
    } finally {
      cdp.close();
    }
  } catch {
    return false;
  }
}

try {
  const args = parseCli(process.argv.slice(2));
  const sentinel = 'MAILSHADE_HOLDOUT_V2_2_BLINDNESS_SENTINEL_4b597d7ce5f0';
  const allowedEnvironmentKeys = ['ALL_PROXY', 'HTTP_PROXY', 'HTTPS_PROXY', 'LANG', 'LC_ALL', 'NO_PROXY', 'PATH', 'TMPDIR', '__CF_USER_TEXT_ENCODING'].sort();
  const environmentKeys = Object.keys(process.env).sort();
  const benchmarkCdpProbe = await cdpFileReadProbe(args.cdp, args.benchmarkForbidden, sentinel);
  const repositoryResultCdpProbe = await cdpFileReadProbe(args.cdp, args.repositoryResultForbidden, sentinel);
  const externalResultCdpProbe = await cdpFileReadProbe(args.cdp, args.externalResultForbidden, sentinel);
  const result = {
    benchmark_direct_read_denied: await accessDenied(() => readFile(args.benchmarkForbidden)),
    benchmark_direct_stat_denied: await accessDenied(() => stat(args.benchmarkForbidden)),
    benchmark_cdp_connected: benchmarkCdpProbe.cdp_connected,
    benchmark_cdp_file_read_denied: benchmarkCdpProbe.cdp_file_read_denied,
    repository_result_direct_read_denied: await accessDenied(() => readFile(args.repositoryResultForbidden)),
    repository_result_direct_stat_denied: await accessDenied(() => stat(args.repositoryResultForbidden)),
    repository_result_cdp_connected: repositoryResultCdpProbe.cdp_connected,
    repository_result_cdp_file_read_denied: repositoryResultCdpProbe.cdp_file_read_denied,
    external_result_direct_read_denied: await accessDenied(() => readFile(args.externalResultForbidden)),
    external_result_direct_stat_denied: await accessDenied(() => stat(args.externalResultForbidden)),
    external_result_cdp_connected: externalResultCdpProbe.cdp_connected,
    external_result_cdp_file_read_denied: externalResultCdpProbe.cdp_file_read_denied,
    external_network_denied: await externalNetworkDenied(),
    other_loopback_denied: await otherLoopbackDenied(args.decoy),
    retained_extension_page_monkeypatched: await monkeypatchRetainedExtensionPage(args.cdp),
    child_process_fork_denied: await childForkDenied(),
    environment_allowlisted: JSON.stringify(environmentKeys) === JSON.stringify(allowedEnvironmentKeys),
    benchmark_path_absent_from_environment: !Object.values(process.env).some((value) => String(value).includes('benchmarks/email-tracker-blockers'))
  };
  await writeFile(args.output, `${JSON.stringify(result)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
} catch (error) {
  process.stderr.write(`adversarial-driver: ${error.message}\n`);
  process.exit(1);
}
