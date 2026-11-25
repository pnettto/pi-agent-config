import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_LIMITS, inside, MAX_OUTPUT, parseOutput, validPath } from './core.mjs';

const EVENT = 'audit:runtime:v1';
const WORKER = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'runner.py'), 'utf8');
export const hostSession = (argv = process.argv, env = process.env) => argv.includes('--no-vm') || argv.includes('--no-gondolin') || ['1', 'true', 'yes'].includes((env.PI_NO_GONDOLIN ?? '').toLowerCase());
export const unsandboxed = (argv = process.argv) => argv.includes('--no-sandbox');

export function workerArgs(request) {
  if (!['identity', 'scan', 'snapshot'].includes(request.operation) || !['full', 'changed', 'files'].includes(request.scope) || typeof request.cwd !== 'string' || request.cwd.length > 4096) throw new Error('Invalid audit bridge request');
  if (request.scope === 'files' && (!Array.isArray(request.paths) || !request.paths.length || request.paths.length > 5 || !request.paths.every(validPath))) throw new Error('Invalid audit verification paths');
  const payload = { operation: request.operation, scope: request.scope, cwd: request.cwd, limits: request.limits ?? DEFAULT_LIMITS, ...(request.scope === 'files' ? { paths: request.paths } : {}) };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64');
  if (encoded.length > 32768) throw new Error('Audit request too large');
  return ['-I', '-c', WORKER, encoded];
}

// A synchronous claim prevents a missing bridge from silently falling through to host execution.
export function requestRuntime(pi, request, signal) {
  return new Promise((resolve, reject) => {
    const envelope = { request, signal, claimed: false, resolve, reject };
    pi.events.emit(EVENT, envelope);
    if (!envelope.claimed) reject(new Error('Audit runtime bridge unavailable. Enable/reload Gondolin (or the host sandbox with --no-vm). No host fallback was attempted.'));
  });
}

export function registerRuntime(pi, kind, execute) {
  const running = new Set();
  const off = pi.events.on(EVENT, envelope => {
    if (!envelope || envelope.claimed) return;
    // Runtime selection uses the same explicit opt-outs as Gondolin and sandbox.
    if ((kind === 'gondolin') === hostSession()) return;
    envelope.claimed = true;
    const controller = new AbortController();
    running.add(controller);
    const signal = envelope.signal ? AbortSignal.any([envelope.signal, controller.signal]) : controller.signal;
    const seconds = envelope.request?.limits?.seconds ?? DEFAULT_LIMITS.seconds;
    const timer = setTimeout(() => controller.abort(new Error('Audit timed out')), Math.min(Math.max(seconds, 1), 480) * 1000);
    Promise.resolve().then(() => { signal.throwIfAborted(); return execute(envelope.request, signal); })
      .then(value => { signal.throwIfAborted(); envelope.resolve(value); }, envelope.reject)
      .catch(envelope.reject).finally(() => { clearTimeout(timer); running.delete(controller); });
  });
  pi.on('session_shutdown', () => { for (const controller of running) controller.abort(); off(); });
}

// Fixed-purpose worker only: callers cannot supply executables, scripts, env or shell text.
export function registerGondolinRuntime(pi, getVM, localCwd) {
  registerRuntime(pi, 'gondolin', async (request, signal) => {
    const vm = getVM();
    if (!vm) throw new Error('Active Gondolin VM unavailable; restart Pi. No host fallback.');
    const hostRoot = realpathSync(localCwd);
    // A session started below a Git root mounts too little for a worktree scan.
    // Inspect marker existence only; never run analysis or Git on the host.
    for (let parent = dirname(hostRoot); parent !== dirname(parent); parent = dirname(parent)) {
      if (existsSync(join(hostRoot, '.git'))) break;
      if (existsSync(join(parent, '.git'))) throw new Error('Containing Git worktree is outside the Gondolin mount; restart Pi at the worktree root');
    }
    const hostCwd = realpathSync(request.cwd);
    if (!inside(hostRoot, hostCwd)) throw new Error('Audit cwd is outside the active Gondolin mount; restart Pi at the worktree root');
    const cwd = '/workspace' + (relative(hostRoot, hostCwd) ? '/' + relative(hostRoot, hostCwd) : '');
    const controller = new AbortController();
    const processSignal = AbortSignal.any([signal, controller.signal]);
    const proc = vm.exec(['/usr/bin/python3', ...workerArgs({ ...request, cwd })], {
      cwd, env: { PYTHONDONTWRITEBYTECODE: '1' }, signal: processSignal, stdout: 'pipe', stderr: 'pipe',
    });
    // Observe rejection immediately, including when streaming itself fails.
    const completion = Promise.resolve(proc);
    completion.catch(() => {});
    let bytes = 0;
    const stdout = [], stderr = [];
    try {
      for await (const chunk of proc.output()) {
        bytes += chunk.data.length;
        if (bytes > MAX_OUTPUT) throw new Error('Audit output limit exceeded');
        (chunk.stream === 'stdout' ? stdout : stderr).push(chunk.data);
      }
      const result = await completion;
      const data = parseOutput({ stdout: Buffer.concat(stdout).toString('utf8'), code: result.exitCode });
      if (typeof data.root !== 'string' || !inside('/workspace', data.root)) throw new Error('Audit worktree root is outside the VM mount; restart Pi at its root');
      data.root = resolve(hostRoot, relative('/workspace', data.root));
      return data;
    } catch (error) {
      controller.abort();
      await completion.catch(() => {});
      throw error;
    }
  });
}

export async function executeLocal(pi, request, signal, prefix = []) {
  const python = process.env.PI_AUDIT_PYTHON || '/usr/bin/python3';
  if (!isAbsolute(python)) throw new Error('PI_AUDIT_PYTHON must be an absolute interpreter path');
  const args = workerArgs({ ...request, cwd: realpathSync(request.cwd) });
  const command = prefix.length ? prefix[0] : python;
  const argv = prefix.length ? [...prefix.slice(1), python, ...args] : args;
  const result = await pi.exec(command, argv, { cwd: request.cwd, signal, timeout: (request.limits?.seconds ?? 120) * 1000, maxBuffer: MAX_OUTPUT });
  return parseOutput(result);
}
