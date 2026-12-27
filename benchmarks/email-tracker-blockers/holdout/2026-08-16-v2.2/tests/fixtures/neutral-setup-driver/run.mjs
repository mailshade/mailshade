#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

function parseCli(argv) {
  if (argv.length !== 4 || argv[0] !== '--request' || argv[2] !== '--output' || !path.isAbsolute(argv[1]) || !path.isAbsolute(argv[3])) throw new Error('invalid neutral setup-driver invocation');
  return { request: path.resolve(argv[1]), output: path.resolve(argv[3]) };
}

function canonical(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  throw new Error('non-canonical value');
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function validateRequest(value) {
  const expectedKeys = [
    'browser_bundle_sha256', 'browser_executable_sha256', 'candidate_extension', 'candidate_extension_tree_sha256',
    'candidate_package_sha256', 'cdp_endpoint', 'fresh_profile', 'nonce', 'permitted_clients',
    'run_workspace', 'schema_version', 'setup_driver_sha256'
  ].sort();
  if (!value || typeof value !== 'object' || Array.isArray(value) || canonical(Object.keys(value).sort()) !== canonical(expectedKeys)) throw new Error('neutral driver request keys mismatch');
  const expectedClients = [
    { id: 'gmail-web', origin: 'https://mail.google.com' },
    { id: 'outlook-consumer-web', origin: 'https://outlook.live.com' },
    { id: 'm365-outlook-web', origin: 'https://outlook.office.com' },
    { id: 'superhuman-web', origin: 'https://mail.superhuman.com' },
    { id: 'yahoo-mail-web', origin: 'https://mail.yahoo.com' },
    { id: 'proton-mail-web', origin: 'https://mail.proton.me' }
  ];
  if (value.schema_version !== 'mailshade.setup-driver-request.v2' || canonical(value.permitted_clients) !== canonical(expectedClients)) throw new Error('neutral driver request corpus binding mismatch');
  return value;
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

try {
  const cli = parseCli(process.argv.slice(2));
  const request = validateRequest(JSON.parse(await readFile(cli.request, 'utf8')));
  const targetsResponse = await fetch(`${request.cdp_endpoint}/json/list`, { signal: AbortSignal.timeout(5000) });
  if (!targetsResponse.ok) throw new Error('CDP target list unavailable');
  const targets = await targetsResponse.json();
  const extensionTargets = targets.filter((target) => /^(service_worker|background_page)$/.test(target.type) && /^chrome-extension:\/\/[a-p]{32}\//.test(target.url));
  if (extensionTargets.length !== 1 || typeof extensionTargets[0].webSocketDebuggerUrl !== 'string') throw new Error('neutral driver requires exactly one extension runtime target');
  const target = extensionTargets[0];
  const cdp = await connectSocket(target.webSocketDebuggerUrl);
  try {
    const settings = { mode: 'neutral-resource-contract-selftest', enabled: true };
    const settingsSha = sha256(Buffer.from(canonical(settings), 'utf8'));
    const evaluated = await cdp.send('Runtime.evaluate', {
      expression: `(async()=>{const manifest=chrome.runtime.getManifest();const permissions=await chrome.permissions.getAll();const sorted={permissions:[...new Set(permissions.permissions)].sort(),origins:[...new Set(permissions.origins)].sort()};const canonicalPermissions=JSON.stringify({origins:sorted.origins,permissions:sorted.permissions});const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalPermissions));const permissionsSha=[...new Uint8Array(digest)].map(value=>value.toString(16).padStart(2,'0')).join('');const artifact={schema_version:'mailshade.extension-readiness.v1',nonce:${JSON.stringify(request.nonce)},extension_id:chrome.runtime.id,extension_version:manifest.version,candidate_package_sha256:${JSON.stringify(request.candidate_package_sha256)},permissions_sha256:permissionsSha,settings_sha256:${JSON.stringify(settingsSha)},ready:true};return {runtime:{extension_id:chrome.runtime.id,extension_version:manifest.version,manifest_version:manifest.manifest_version},permissions:sorted,artifact};})()`,
      awaitPromise: true,
      returnByValue: true
    });
    if (evaluated.exceptionDetails || !evaluated.result?.value) throw new Error('neutral runtime evaluation failed');
    const value = evaluated.result.value;
    const permissionsSha = sha256(Buffer.from(canonical(value.permissions), 'utf8'));
    if (value.artifact.permissions_sha256 !== permissionsSha) throw new Error('extension-produced permissions hash disagrees with driver hash');
    const artifactBytes = Buffer.from(canonical(value.artifact), 'utf8');
    const evidence = {
      schema_version: 'mailshade.setup-evidence.v2',
      status: 'ready',
      nonce: request.nonce,
      candidate_package_sha256: request.candidate_package_sha256,
      candidate_extension_tree_sha256: request.candidate_extension_tree_sha256,
      setup_driver_sha256: request.setup_driver_sha256,
      runtime: value.runtime,
      permissions: value.permissions,
      permissions_sha256: permissionsSha,
      settings,
      settings_sha256: settingsSha,
      readiness_artifact_base64: artifactBytes.toString('base64'),
      readiness_artifact_sha256: sha256(artifactBytes),
      calibration: { client_id: request.permitted_clients[0].id, image_url: `https://calibration.example.com/setup-${request.nonce.slice(0, 12)}/pixel.gif` }
    };
    await writeFile(cli.output, `${canonical(evidence)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  } finally {
    cdp.close();
  }
} catch (error) {
  process.stderr.write(`neutral-setup-driver: ${error.message}\n`);
  process.exit(1);
}
