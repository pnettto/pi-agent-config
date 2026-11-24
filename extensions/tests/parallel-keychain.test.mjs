import test from 'node:test';
import assert from 'node:assert/strict';
import { createParallelCredentials, KEYCHAIN_SERVICE, KEYCHAIN_SETUP_SCRIPT, buildKeychainInput, runPrivate } from '../shared/parallel-keychain.ts';

const FAKE_KEY = 'test-only-not-a-real-credential';
// Model security -i's documented quoting/escaping (not a shell). Secret data is
// hex, so only the public account argument ever needs quote handling.
function parseCommand(line) {
 const args = []; let value = '', quote, escaped = false, inArg = false;
 for (const ch of line) {
  if (escaped) { value += ch; escaped = false; continue; }
  if (ch === '\\') { escaped = true; inArg = true; continue; }
  if (quote) { if (ch === quote) quote = undefined; else value += ch; continue; }
  if (ch === '"' || ch === "'") { quote = ch; inArg = true; continue; }
  if (/\s/.test(ch)) { if (inArg) { args.push(value); value = ''; inArg = false; } continue; }
  value += ch; inArg = true;
 }
 assert.equal(quote, undefined); assert.equal(escaped, false);
 if (inArg) args.push(value);
 return args;
}

function fixture(options = {}) {
 let stored = options.stored;
 let env = options.env;
 let outcome = 'saved';
 const calls = [];
 const credentials = createParallelCredentials({
  platform: 'darwin', account: 'test-user', envKey: () => env,
  run: async (command, args, signal, timeout, input) => {
   calls.push({ command, args, signal, timeout, input });
   signal?.throwIfAborted();
   if (command === '/usr/bin/security' && args[0] !== '-i')
    return stored ? { code: 0, stdout: stored + '\n' } : { code: 44, stdout: '' };
   if (command === '/usr/bin/security') {
    const parsed = parseCommand(input);
    stored = options.readback ?? Buffer.from(parsed[parsed.indexOf('-X') + 1], 'hex').toString('utf8');
    return { code: 0, stdout: '' };
   }
   return { code: 0, stdout: outcome === 'saved' ? `key:${FAKE_KEY}\n` : outcome + '\n' };
  },
 });
 return { credentials, calls, set outcome(value) { outcome = value; }, set env(value) { env = value; } };
}

test('loads Keychain once and prefers it to a stale environment export', async () => {
 const f = fixture({ stored: FAKE_KEY, env: 'stale-env-value' });
 assert.equal(await f.credentials.get(), FAKE_KEY);
 assert.equal(await f.credentials.get(), FAKE_KEY);
 assert.equal(f.credentials.source, 'Keychain');
 assert.equal(f.calls.length, 1);
 assert.deepEqual(f.calls[0].args, ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', 'test-user', '-w']);
});

test('missing Keychain falls back to environment without opening setup', async () => {
 const f = fixture({ env: ' environment-test-value ' });
 assert.equal(await f.credentials.get(), 'environment-test-value');
 assert.equal(f.credentials.source, 'environment');
 assert.equal(f.calls.length, 1);
 f.env = ''; assert.equal(await f.credentials.get(), undefined);
 assert.equal(f.credentials.source, 'missing');
});

test('Linux never launches native commands and still supports env credentials', async () => {
 const credentials = createParallelCredentials({ platform: 'linux', envKey: () => FAKE_KEY, run: () => { throw new Error('must not launch'); } });
 assert.equal(credentials.supported, false);
 assert.equal(await credentials.get(), FAKE_KEY);
 await assert.rejects(credentials.setup(), /requires macOS/);
});

test('uses plain AppleScript, writes secret through security stdin, and verifies exact readback', async () => {
 const f = fixture({ env: 'old-environment-value' });
 assert.equal(await f.credentials.get(), 'old-environment-value');
 assert.equal(await f.credentials.setup(), true);
 assert.equal(await f.credentials.get(), FAKE_KEY);
 assert.equal(f.credentials.source, 'Keychain');
 const dialog = f.calls.find(c => c.command === '/usr/bin/osascript');
 assert.deepEqual(dialog.args, ['-e', KEYCHAIN_SETUP_SCRIPT]);
 assert.match(KEYCHAIN_SETUP_SCRIPT, /with hidden answer/);
 assert.match(KEYCHAIN_SETUP_SCRIPT, /giving up after 120/);
 assert.doesNotMatch(KEYCHAIN_SETUP_SCRIPT, /ObjC|SecItem|Foundation|Security/);
 assert.equal(dialog.timeout, 150000);
 const write = f.calls.find(c => c.input);
 assert.equal(write.command, '/usr/bin/security'); assert.deepEqual(write.args, ['-i']);
 assert.equal(write.input, buildKeychainInput(FAKE_KEY, 'test-user'));
 assert.equal(write.timeout, 30000);
 const publicArguments = JSON.stringify(f.calls.map(c => [c.command, c.args]));
 assert.doesNotMatch(publicArguments, new RegExp(FAKE_KEY));
 assert.ok(!publicArguments.includes(Buffer.from(FAKE_KEY).toString('hex')));
});

test('stdin round-trips quotes, slashes, unicode and shell metacharacters without injection', () => {
 for (const key of [FAKE_KEY, `a'"\\$()\x60;é=b+/#?`, 'cancelled', 'dialog-error:-1743']) {
  const account = `test 'user' "name" \\ $()`;
  const input = buildKeychainInput(key, account);
  const args = parseCommand(input);
  assert.deepEqual(args.slice(0, 6), ['add-generic-password', '-U', '-s', KEYCHAIN_SERVICE, '-a', account]);
  assert.equal(args[6], '-X'); assert.match(args[7], /^[a-f0-9]+$/);
  assert.equal(Buffer.from(args[7], 'hex').toString('utf8'), key);
  assert.equal(args.length, 8); assert.equal(input.split('\n').length, 2);
  assert.ok(Buffer.byteLength(input) <= 4000);
  assert.ok(!args.includes('-A'), 'never broadens Keychain access to all apps');
 }
});

test('blank/control input and oversized command rejected before security can parse another line', () => {
 for (const key of ['', 'a\nb', 'a\rb', 'a\x00b', 'a b', 'a'.repeat(4097), '界'.repeat(1000)])
  assert.throws(() => buildKeychainInput(key, 'test-user'));
 for (const account of ['', 'user\nquit', 'user\x00']) assert.throws(() => buildKeychainInput(FAKE_KEY, account));
 assert.throws(() => buildKeychainInput('a'.repeat(2000), 'test-user'), /too long/);
});

test('cancelled or invalid dialog never replaces an existing cached credential', async () => {
 const f = fixture({ stored: 'old-keychain-value' });
 await f.credentials.get(); f.outcome = 'cancelled';
 assert.equal(await f.credentials.setup(), false);
 assert.equal(await f.credentials.get(), 'old-keychain-value');
 f.outcome = 'key:'; await assert.rejects(f.credentials.setup(), /No valid Parallel key/);
 assert.equal(await f.credentials.get(), 'old-keychain-value');
 assert.equal(f.calls.filter(c => c.input).length, 0);
});

test('concurrent setup calls share exactly one dialog and do not return the key', async () => {
 const f = fixture();
 const a = f.credentials.setup(), b = f.credentials.setup();
 assert.equal(a, b);
 assert.deepEqual(await Promise.all([a, b]), [true, true]);
 assert.equal(f.calls.filter(c => c.command === '/usr/bin/osascript').length, 1);
 assert.equal(f.calls.filter(c => c.input).length, 1);
});

test('concurrent lookups share a single read', async () => {
 let reads = 0, release;
 const c = createParallelCredentials({ platform: 'darwin', run: () => { reads++; return new Promise(resolve => { release = resolve; }); } });
 const a = c.get(), b = c.get(); release({ code: 0, stdout: FAKE_KEY });
 assert.deepEqual(await Promise.all([a, b]), [FAKE_KEY, FAKE_KEY]); assert.equal(reads, 1);
});

test('read denial is not treated as missing and arbitrary subprocess errors are scrubbed', async () => {
 for (const run of [async () => ({ code: 36, stdout: FAKE_KEY }), async () => { throw new Error(FAKE_KEY); }]) {
  const c = createParallelCredentials({ platform: 'darwin', run });
  await assert.rejects(c.get(), e => /Could not read/.test(e.message) && !e.message.includes(FAKE_KEY));
 }
 for (const run of [async () => ({ code: 1, stdout: FAKE_KEY }), async () => { throw new Error(FAKE_KEY); }]) {
  const c = createParallelCredentials({ platform: 'darwin', run });
  await assert.rejects(c.setup(), e => /native password dialog/.test(e.message) && !e.message.includes(FAKE_KEY));
 }
});

test('reports numeric dialog, process and write stages without echoing private output', async () => {
 const dialog = fixture(); dialog.outcome = 'dialog-error:-1743';
 await assert.rejects(dialog.credentials.setup(), /AppleScript error -1743/);
 const unknown = fixture(); unknown.outcome = 'unexpected-' + FAKE_KEY;
 await assert.rejects(unknown.credentials.setup(), e => /unexpected response/.test(e.message) && !e.message.includes(FAKE_KEY));
 for (const code of [1, 36, undefined]) {
  const c = createParallelCredentials({ platform: 'darwin', run: async command => command.endsWith('osascript')
   ? { code: 0, stdout: 'key:' + FAKE_KEY } : { code, stdout: FAKE_KEY } });
  await assert.rejects(c.setup(), e => /Keychain write \(security exit/.test(e.message) && !e.message.includes(FAKE_KEY));
 }
});

test('successful write exit alone is insufficient: missing or mismatched readback fails', async () => {
 const wrong = fixture({ readback: 'wrong-saved-key' });
 await assert.rejects(wrong.credentials.setup(), /did not match read-back/);
 const c = createParallelCredentials({ platform: 'darwin', envKey: () => 'env-fallback', run: async (command, args) => {
  if (command.endsWith('osascript')) return { code: 0, stdout: 'key:' + FAKE_KEY };
  return args[0] === '-i' ? { code: 0, stdout: '' } : { code: 44, stdout: '' };
 } });
 await assert.rejects(c.setup(), /did not match read-back/);
});

test('blank/control-bearing stored secrets and failed save readback fail safely', async () => {
 for (const stdout of ['', 'bad\nkey', 'a'.repeat(4097)]) {
  const c = createParallelCredentials({ platform: 'darwin', run: async () => ({ code: 0, stdout }) });
  await assert.rejects(c.get(), /empty or invalid/);
 }
 const c = createParallelCredentials({ platform: 'darwin', run: async (command, args) => {
  if (command.endsWith('osascript')) return { code: 0, stdout: 'key:' + FAKE_KEY };
  return args[0] === '-i' ? { code: 0, stdout: '' } : { code: 36, stdout: FAKE_KEY };
 } });
 await assert.rejects(c.setup(), e => /read-back failed/.test(e.message) && !e.message.includes(FAKE_KEY));
});

test('pre-cancelled lookups/setup do not spawn and signal reaches native dialog', async () => {
 const f = fixture();
 await assert.rejects(f.credentials.get(AbortSignal.abort()));
 await assert.rejects(f.credentials.setup(AbortSignal.abort())); assert.equal(f.calls.length, 0);
 const controller = new AbortController(); let started;
 const ready = new Promise(resolve => { started = resolve; });
 const c = createParallelCredentials({ platform: 'darwin', run: (_command, _args, signal) => {
  assert.equal(signal, controller.signal); started();
  return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('private-error')), { once: true }));
 } });
 const pending = c.setup(controller.signal); await ready; controller.abort();
 await assert.rejects(pending, e => !e.message.includes('private-error'));
});

test('cancellation after dialog prevents the Keychain write', async () => {
 const controller = new AbortController(); let calls = 0;
 const c = createParallelCredentials({ platform: 'darwin', run: async () => {
  calls++; controller.abort(); return { code: 0, stdout: 'key:' + FAKE_KEY };
 } });
 await assert.rejects(c.setup(controller.signal)); assert.equal(calls, 1);
});

test('private subprocess boundary delivers stdin without placing it in args/env', async () => {
 const result = await runPrivate(process.execPath, ['-e', `let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>process.stdout.write(JSON.stringify({input:s,args:process.argv.slice(1),env:process.env.PARALLEL_API_KEY??null})));`], undefined, 1000, FAKE_KEY);
 assert.equal(result.code, 0);
 assert.deepEqual(JSON.parse(result.stdout), { input: FAKE_KEY, args: [], env: null });
});

test('private subprocess boundary discards error stdout/stderr and tolerates early stdin closure', async () => {
 const result = await runPrivate(process.execPath, ['-e', `process.stdout.write('${FAKE_KEY}'); process.stderr.write('${FAKE_KEY}'); process.exit(1);`], undefined, 1000, FAKE_KEY);
 assert.deepEqual(result, { code: 1, stdout: '' });
 const missing = await runPrivate('/nonexistent/parallel-credential-test', [], undefined, 1000, FAKE_KEY);
 assert.deepEqual(missing, { code: undefined, stdout: '' });
 const earlyExit = await runPrivate(process.execPath, ['-e', 'process.exit(0)'], undefined, 1000, 'x'.repeat(1024 * 1024));
 assert.deepEqual(earlyExit, { code: 0, stdout: '' });
});
