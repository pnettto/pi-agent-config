import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { executeLocal, hostSession, registerGondolinRuntime, registerRuntime, requestRuntime, workerArgs } from './runtime.mjs';
import { MAX_OUTPUT } from './core.mjs';

function bus() {
 const listeners = new Map(), hooks = [];
 return { events: { on(name, fn) { listeners.set(name, fn); return () => listeners.delete(name); }, emit(name, value) { listeners.get(name)?.(value); } }, on(name, fn) { if (name === 'session_shutdown') hooks.push(fn); }, shutdown() { hooks.forEach(fn => fn()); } };
}
const request = { operation: 'identity', scope: 'full', cwd: process.cwd() };

test('missing VM and invalid path never fall back to host', async () => {
 const pi = bus(); registerGondolinRuntime(pi, () => undefined, process.cwd());
 await assert.rejects(requestRuntime(pi, request), /No host fallback/); pi.shutdown();
 assert.throws(() => workerArgs({ ...request, scope: 'files', paths: ['../outside.ts'] }), /verification paths/);
 assert.equal(hostSession(['node', '--no-vm'], {}), true);
 assert.equal(hostSession([], {}), false);
 assert.equal(hostSession([], { PI_NO_GONDOLIN: 'true' }), true);
});
test('pre-abort, timeout and shutdown propagate cancellation', async () => {
 const pi = bus(); let executed = false;
 registerRuntime(pi, 'gondolin', async (_req, signal) => {
  executed = true;
  return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('worker aborted')), { once: true }));
 });
 await assert.rejects(requestRuntime(pi, request, AbortSignal.abort()), /abort/i); assert.equal(executed, false);
 await assert.rejects(requestRuntime(pi, { ...request, limits: { seconds: 1 } }), /worker aborted/);
 const pending = requestRuntime(pi, request);
 await new Promise(resolve => setImmediate(resolve)); pi.shutdown();
 await assert.rejects(pending, /worker aborted/);
});
test('overflow aborts VM subprocess and malformed/nonzero responses fail', async () => {
 let signal;
 const pi = bus();
 const vm = { exec(_argv, options) {
  signal = options.signal;
  return { then(resolve, reject) { return Promise.resolve({ exitCode: 0 }).then(resolve, reject); }, async *output() { yield { stream: 'stdout', data: Buffer.alloc(MAX_OUTPUT + 1) }; } };
 } };
 registerGondolinRuntime(pi, () => vm, process.cwd());
 await assert.rejects(requestRuntime(pi, request), /output limit/); assert.equal(signal.aborted, true); pi.shutdown();
 for (const [body, code, pattern] of [['not JSON', 0, /Invalid analyzer/], ['{"error":"rebuild image"}', 2, /rebuild image/], ['{}', 1, /process failed/]]) {
  const p = bus();
  registerGondolinRuntime(p, () => ({ exec() { return { then(resolve, reject) { return Promise.resolve({ exitCode: code }).then(resolve, reject); }, async *output() { yield { stream: 'stdout', data: Buffer.from(body) }; } }; } }), process.cwd());
  await assert.rejects(requestRuntime(p, request), pattern); p.shutdown();
 }
});
test('nested launch below worktree refuses a reduced mount scope', async () => {
 const dir = mkdtempSync(join(tmpdir(), 'audit-mount-'));
 try {
  mkdirSync(join(dir, '.git')); mkdirSync(join(dir, 'nested'));
  const pi = bus(); registerGondolinRuntime(pi, () => ({ exec() { throw new Error('must not execute'); } }), join(dir, 'nested'));
  await assert.rejects(requestRuntime(pi, { ...request, cwd: join(dir, 'nested') }), /restart Pi at the worktree root/); pi.shutdown();
 } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('host worker respects explicit sandbox argv and safe argument transport', async () => {
 let invoked;
 const pi = { async exec(command, args, options) { invoked = { command, args, options }; return { code: 0, stdout: '{"root":"/tmp","git":false}' }; } };
 await executeLocal(pi, request, AbortSignal.timeout(10000), ['/usr/bin/sandbox-exec', '-p', '(version 1)']);
 assert.equal(invoked.command, '/usr/bin/sandbox-exec');
 assert.deepEqual(invoked.args.slice(0, 3), ['-p', '(version 1)', process.env.PI_AUDIT_PYTHON || '/usr/bin/python3']);
 assert.equal(invoked.args[3], '-I'); assert.equal(invoked.options.maxBuffer, MAX_OUTPUT);
 const decoded = JSON.parse(Buffer.from(invoked.args.at(-1), 'base64'));
 assert.equal(decoded.operation, 'identity'); assert.equal(decoded.cwd, process.cwd());
});
