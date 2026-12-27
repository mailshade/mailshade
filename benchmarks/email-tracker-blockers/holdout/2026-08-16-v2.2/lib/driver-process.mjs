import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { sha256Bytes } from './canonical.mjs';

export const SETUP_DRIVER_TIMEOUT_MS = 90000;
export const SETUP_DRIVER_MAX_OUTPUT_BYTES = 65536;

export async function runSetupDriver(entrypoint, driverRoot, requestPath, evidencePath, sandboxProfile, environment) {
  if (process.platform !== 'darwin') throw new Error('setup driver requires the package-defined macOS loopback-only sandbox');
  const stdout = [];
  const stderr = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let overflow = false;
  const child = spawn('/usr/bin/sandbox-exec', ['-p', sandboxProfile, entrypoint, '--request', requestPath, '--output', evidencePath], {
    cwd: driverRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
    env: environment
  });
  const collect = (destination, chunk, which) => {
    if (which === 'stdout') stdoutBytes += chunk.length;
    else stderrBytes += chunk.length;
    const total = which === 'stdout' ? stdoutBytes : stderrBytes;
    if (total <= SETUP_DRIVER_MAX_OUTPUT_BYTES) destination.push(chunk);
    else overflow = true;
  };
  child.stdout.on('data', (chunk) => collect(stdout, chunk, 'stdout'));
  child.stderr.on('data', (chunk) => collect(stderr, chunk, 'stderr'));
  const started = Date.now();
  const outcome = await new Promise((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }, SETUP_DRIVER_TIMEOUT_MS);
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal, timed_out: timedOut }); });
  });
  try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
  const stdoutBuffer = Buffer.concat(stdout);
  const stderrBuffer = Buffer.concat(stderr);
  return {
    ...outcome,
    elapsed_ms: Date.now() - started,
    output_overflow: overflow,
    stdout_bytes: stdoutBytes,
    stderr_bytes: stderrBytes,
    stdout_sha256: sha256Bytes(stdoutBuffer),
    stderr_sha256: sha256Bytes(stderrBuffer)
  };
}
