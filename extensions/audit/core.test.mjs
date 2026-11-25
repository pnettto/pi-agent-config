import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, symlinkSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { rank, THRESHOLDS, VERSIONS, Store, stale, validateResult, parseOutput, safe } from './core.mjs';
import { workerArgs, requestRuntime } from './runtime.mjs';
const python = process.env.PI_AUDIT_TEST_PYTHON;
const fn = { path: 'a.ts', name: 'many', start: 1, end: 2, complexity: 15, nloc: 80, parameters: 5 };
const report = root => ({ schema: 1, root, scope: 'full', status: 'complete', analyzer: VERSIONS, thresholds: THRESHOLDS, fingerprints: { 'a.ts': 'a'.repeat(64) }, functions: [fn], counts: { analyzed: 1, eligible: 1, unsupported: 0, excluded: 0 }, issues: [], issueCount: 0, timestamp: new Date().toISOString() });
test('thresholds are strict, combined and deterministic', () => {
 assert.equal(rank([fn]).length, 0);
 const ranked = rank([{ ...fn, parameters: 6 }, { ...fn, path: 'b.ts', complexity: 30, nloc: 160 }]);
 assert.equal(ranked[0].path, 'b.ts'); assert.equal(ranked[0].triggered.length, 2);
 assert.equal(rank([{ ...fn, parameters: 6 }, { ...fn, path: 'b.ts', parameters: 6 }])[0].path, 'a.ts');
});
test('safe parsing, schema, output failure and bridge fail closed', async () => {
 assert.equal(safe('\x1b[31m\n'), '?[31m?');
 assert.throws(() => parseOutput({ stdout: '{}', code: 1 }));
 assert.throws(() => parseOutput({ stdout: '{}', code: 0, truncated: true }));
 assert.throws(() => validateResult({ ...report('/tmp/example'), schema: 2 }));
 assert.throws(() => workerArgs({ cwd: '/tmp', operation: 'shell', scope: 'full' }));
 await assert.rejects(requestRuntime({ events: { emit() {} } }, {}), /bridge unavailable/);
 assert.equal(stale(report('/tmp/example'), { ...report('/tmp/example'), fingerprints: {} }), true);
});
test('private atomic reports, project isolation, partial preservation, lock exclusion', async () => {
 const base = mkdtempSync(join(tmpdir(), 'audit-store-'));
 try {
  const store = new Store(join(base, 'private')); const r = report(join(base, 'project'));
  const unlock = await store.lock(r.root); await assert.rejects(store.lock(r.root), /already running/);
  const saved = await store.save(r); assert.equal(statSync(saved).mode & 0o777, 0o600); assert.equal(statSync(store.dir(r.root)).mode & 0o777, 0o700); await store.save({ ...r, status: 'partial', issues: [{ path: 'a.ts', reason: 'race' }], issueCount: 1, functions: [] });
  assert.equal((await store.load(r.root, { completed: true })).functions.length, 1);
  assert.equal((await store.load(r.root)).status, 'partial');
  assert.equal(await store.load(join(base, 'other')), null); await unlock();
  assert.throws(() => new Store(join(r.root, 'reports')).dir(r.root), /outside/);
 } finally { rmSync(base, { recursive: true, force: true }); }
});
test('real pinned worker: TS/Python, changed/unborn, ignore, rename, delete, nested cwd, symlink', { skip: !python }, () => {
 const root = mkdtempSync(join(tmpdir(), 'audit-worker-'));
 const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' });
 const run = (scope = 'full', cwd = root) => {
  const result = spawnSync(python, workerArgs({ operation: 'scan', scope, cwd }), { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr); return validateResult(JSON.parse(result.stdout));
 };
 try {
  git('init'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'user.name', 'Fixture');
  writeFileSync(join(root, 'a.ts'), 'function many(a,b,c,d,e,f) { return a; }');
  writeFileSync(join(root, 'b.py'), 'def many(a,b,c,d,e,f):\n    return a\n');
  writeFileSync(join(root, '.gitignore'), 'ignored.py\n'); writeFileSync(join(root, 'ignored.py'), 'invalid');
  mkdirSync(join(root, 'nested')); writeFileSync(join(root, '.env.py'), 'secret');
  let r = run('changed'); assert.equal(r.unborn, true); assert.equal(r.counts.analyzed, 2); assert.equal(rank(r.functions).length, 2);
  git('add', '.'); git('commit', '-m', 'fixture'); assert.equal(run('changed').counts.analyzed, 0);
  writeFileSync(join(root, 'a.ts'), 'function many(a,b,c,d,e,f,g) { return a; }'); git('add', 'a.ts');
  writeFileSync(join(root, 'a.ts'), 'function many(a,b,c,d,e,f,g,h) { return a; }');
  writeFileSync(join(root, '-雪 space.py'), 'def six(a,b,c,d,e,f):\n    return a\n');
  r = run('changed', join(root, 'nested')); assert.equal(r.counts.analyzed, 2); assert.equal(r.root, root); assert.equal(r.functions.find(f => f.path === 'a.ts').parameters, 8);
  git('mv', 'b.py', 'renamed.py'); r = run('changed'); assert.ok(r.fingerprints['renamed.py']);
  rmSync(join(root, 'renamed.py')); assert.equal(run('changed').fingerprints['renamed.py'], undefined);
  symlinkSync('/etc/passwd', join(root, 'outside.py')); assert.equal(run().status, 'partial');
 } finally { rmSync(root, { recursive: true, force: true }); }
});
test('command bridge routes only fixed worker argv into VM, with no host exec', async () => {
 const { registerGondolinRuntime } = await import('./runtime.mjs');
 const listeners = new Map(), hooks = new Map();
 const pi = { events: { on(name, fn) { listeners.set(name, fn); return () => listeners.delete(name); }, emit(name, data) { listeners.get(name)?.(data); } }, on(name, fn) { hooks.set(name, fn); }, exec() { throw new Error('host execution forbidden'); } };
 let calls = 0;
 const vm = { exec(argv, options) {
  calls++; assert.equal(argv[0], '/usr/bin/python3'); assert.equal(argv[1], '-I'); assert.equal(options.cwd, '/workspace');
  const request = JSON.parse(Buffer.from(argv.at(-1), 'base64')); assert.equal(request.operation, 'identity');
  return { then(resolve, reject) { return Promise.resolve({ exitCode: 0 }).then(resolve, reject); }, async *output() { yield { stream: 'stdout', data: Buffer.from('{"root":"/workspace","git":true}') }; } };
 } };
 registerGondolinRuntime(pi, () => vm, process.cwd());
 const r = await requestRuntime(pi, { operation: 'identity', scope: 'full', cwd: process.cwd() });
 assert.equal(r.root, process.cwd()); assert.equal(calls, 1);
 hooks.get('session_shutdown')();
 await assert.rejects(requestRuntime(pi, { operation: 'identity', scope: 'full', cwd: process.cwd() }), /bridge unavailable/);
});
