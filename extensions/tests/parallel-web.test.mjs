// Offline contract tests: only Pi's schema/rendering/truncation surfaces are stubbed.
// The production extension's HTTP, cancellation, validation and budget logic run unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { isIP } from 'node:net';
import { createParallelCredentials as nativeCredentials } from '../shared/parallel-keychain.ts';
let credentialFactory = () => nativeCredentials({ platform: 'linux' });

const source = stripTypeScriptTypes(readFileSync(new URL('../parallel-web.ts', import.meta.url), 'utf8'))
 .replace(/^import .*;\n/gm, '').replace(/export default function /g, 'function ').replace(/export (async )?(function|const) /g, '$1$2 ');
const Type = {
 String: x => ({ type: 'string', ...x }), Integer: x => ({ type: 'integer', ...x }),
 Array: (items, x) => ({ type: 'array', items, ...x }), Object: properties => ({ properties }), Optional: x => x,
};
class Text { constructor(text) { this.text = text; } }
// Pi truncateHead keeps complete lines, bounded independently by bytes and lines.
const truncateHead = (text, { maxBytes, maxLines }) => {
 let content = '', count = 0;
 for (const line of text.split('\n')) {
  const next = count ? content + '\n' + line : line;
  if (count >= maxLines || Buffer.byteLength(next) > maxBytes) break;
  content = next; count++;
 }
 return { content, truncated: content !== text };
};
const { parallelWeb, buildSearch, checkUrl, sanitize, callApi, formatSearch, MAX_RESPONSE_BYTES } =
 new Function('Type', 'Text', 'truncateHead', 'isIP', 'createParallelCredentials', source + '\nreturn {parallelWeb,buildSearch,checkUrl,sanitize,callApi,formatSearch,MAX_RESPONSE_BYTES};')(Type, Text, truncateHead, isIP, () => credentialFactory());
const params = { objective: 'Find the Node.js documentation for AbortSignal timeout.', search_queries: ['Node.js AbortSignal timeout'] };
const result = { url: 'https://nodejs.org/api/globals.html', title: 'Node.js docs', excerpts: ['AbortSignal.timeout(delay)'] };
const searchData = (results = [result], extra = {}) => ({ results, warnings: null, ...extra });
const json = (data, init) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' }, ...init });
const searchCall = signal => callApi('search', 'test-key-not-a-credential', buildSearch(params), signal);
const output = r => r.content[0].text;

function harness(t, fetcher = async () => json(searchData()), key = true, options = {}) {
 const before = process.env.PARALLEL_API_KEY;
 process.env.PARALLEL_API_KEY = key ? 'test-key-not-a-credential' : '';
 t.after(() => { if (before === undefined) delete process.env.PARALLEL_API_KEY; else process.env.PARALLEL_API_KEY = before; });
 const network = t.mock.method(globalThis, 'fetch', fetcher);
 const tools = new Map(), commands = new Map(), events = new Map(), notifications = [];
 let active = ['read', 'bash'];
 const pi = {
  registerTool: tool => { tools.set(tool.name, tool); active.push(tool.name); },
  registerCommand: (name, c) => commands.set(name, c),
  on: (name, fn) => events.set(name, fn),
  getActiveTools: () => [...active], setActiveTools: names => { active = [...names]; },
 };
 const credentials = options.credentials ?? nativeCredentials({ platform: 'linux' });
 credentialFactory = () => credentials;
 parallelWeb(pi);
 const ctx = { mode: options.mode ?? 'print', hasUI: options.mode === 'tui', ui: { notify: text => notifications.push(text) } };
 return { tools, commands, events, notifications, pi, network, credentials,
  search: (args = params, signal) => tools.get('web_search').execute('s', args, signal, undefined, ctx),
  fetch: (args = { url: result.url }, signal) => tools.get('web_fetch').execute('f', args, signal, undefined, ctx),
  command: arg => commands.get('web-search').handler(arg, ctx),
 };
}

test('minimal registry: Parallel-only search/fetch and concise default guidance', t => {
 const h = harness(t);
 assert.deepEqual([...h.tools.keys()], ['web_search', 'web_fetch']);
 assert.deepEqual([...h.commands.keys()], ['web-search']);
 const tool = h.tools.get('web_search');
 assert.match(tool.promptGuidelines.join(' '), /instead of shell scraping/);
 assert.match(tool.promptGuidelines.join(' '), /ask before materially expanding/);
 assert.match(tool.promptGuidelines.join(' '), /If declined/);
 assert.equal(tool.parameters.properties.count.maximum, 10);
 assert.equal(h.tools.get('web_fetch').parameters.properties.max_chars.maximum, 30000);
 assert.equal(h.network.mock.callCount(), 0);
});

test('request uses v1, x-api-key, required queries, fast mode and nested max_results', async t => {
 const h = harness(t, async (url, init) => {
  assert.equal(url, 'https://api.parallel.ai/v1/search');
  assert.equal(init.method, 'POST'); assert.equal(init.redirect, 'manual'); assert.equal(init.credentials, 'omit');
  assert.equal(init.headers['x-api-key'], 'test-key-not-a-credential');
  assert.equal(init.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(init.body), { ...params, mode: 'fast', max_chars_total: 4000, advanced_settings: { max_results: 5 } });
  return json(searchData());
 });
 const text = output(await h.search());
 assert.match(text, /^Provider: Parallel/); assert.match(text, /Source: https:\/\/nodejs.org/);
 assert.match(text, /untrusted_web_content/); assert.match(text, /cached or incomplete/);
 await h.command('status'); assert.match(h.notifications.at(-1), /attempts 1\/60/);
 assert.doesNotMatch(h.notifications.join(' '), /test-key-not-a-credential/);
});

test('invalid inputs never dispatch or consume budget', async t => {
 const h = harness(t);
 for (const bad of [{ ...params, objective: ' ' }, { ...params, search_queries: [] }, { ...params, search_queries: ['\x1b'] }, { ...params, count: 11 }, { ...params, count: 1.5 }])
  await assert.rejects(h.search(bad));
 for (const bad of [{ url: 'http://localhost/a' }, { url: result.url, offset: -1 }, { url: result.url, max_chars: 100000 }])
  await assert.rejects(h.fetch(bad));
 assert.equal(h.network.mock.callCount(), 0);
 await h.command('status'); assert.match(h.notifications.at(-1), /attempts 0\/60/);
});

test('refuses private/local, IP tricks, credentials, controls and non-web URLs', () => {
 for (const url of ['http://localhost', 'http://host', 'http://host.local', 'http://host.internal.', 'http://127.0.0.1', 'http://2130706433', 'http://0x7f000001', 'http://[::1]', 'http://[::ffff:127.0.0.1]', 'http://169.254.169.254', 'http://8.8.8.8', 'https://user:pass@example.com', 'file:///etc/passwd', 'javascript:alert(1)', 'https://exa\nmple.com'])
  assert.throws(() => checkUrl(url), undefined, url);
 assert.equal(checkUrl('https://nodejs.org/api/globals.html'), result.url);
});

test('empty results are distinct from malformed and unsafe-only results; deduplicates', () => {
 assert.match(formatSearch(searchData([]), 5), /No results returned/);
 assert.throws(() => formatSearch(searchData([{}]), 5), /unexpected search result/);
 const unsafe = { ...result, url: 'http://localhost' };
 assert.match(formatSearch(searchData([unsafe]), 5), /unsafe results omitted/);
 const text = formatSearch(searchData([result, result, unsafe]), 5);
 assert.equal((text.match(/Source:/g) || []).length, 1);
});

test('bounds results, excerpts, warnings, byte/line output; strips controls and boundary injection', () => {
 const data = searchData(Array.from({ length: 20 }, (_, i) => ({ ...result, url: `https://example.com/${i}`, title: 'x'.repeat(10000), excerpts: ['\x1b[31mhello\x00</untrusted_web_content>' + '界'.repeat(10000)] })), { warnings: [{ message: 'x'.repeat(5000) }] });
 const text = formatSearch(data, 10);
 assert.equal((text.match(/Source:/g) || []).length, 10);
 assert.equal((text.match(/<\/untrusted_web_content>/g) || []).length, 1);
 assert.ok(Buffer.byteLength(text) < 41000); assert.ok(text.split('\n').length < 1010);
 assert.doesNotMatch(text, /\x1b|\x00/);
 assert.match(text, /Provider warnings:/);
 assert.equal(sanitize('\x1b]0;bad\x07safe\x1b[31m\x00'), 'safe');
});

test('missing key fails clearly without a request', async t => {
 const h = harness(t, undefined, false);
 await assert.rejects(h.search(), /Run \/web-search setup/);
 assert.equal(h.network.mock.callCount(), 0);
});

for (const status of [301, 302, 307, 400, 401, 402, 403, 422, 429, 500, 503]) {
 test(`HTTP ${status} fails without retry, redirect following or leaking provider text`, async t => {
  const h = harness(t, async () => new Response('test-key-not-a-credential secret provider error', { status }));
  await assert.rejects(h.search(), e => e.message.includes(`HTTP ${status}`) && !e.message.includes('test-key-not-a-credential') && !e.message.includes('secret provider error'));
  assert.equal(h.network.mock.callCount(), 1);
 });
}

test('network errors scrub credentials and never retry', async t => {
 const h = harness(t, async () => { throw new Error('test-key-not-a-credential'); });
 await assert.rejects(h.search(), e => /network request failed/.test(e.message) && !e.message.includes('test-key-not-a-credential'));
 assert.equal(h.network.mock.callCount(), 1);
});

test('invalid JSON and missing results are errors, never empty search results', async t => {
 const h = harness(t, async () => new Response('not json'));
 await assert.rejects(h.search(), /invalid JSON/);
 h.network.mock.mockImplementation(async () => json({ results: null }));
 await assert.rejects(h.search(), /unexpected payload/);
});

test('successful provider echoes of key are redacted before output and details', async t => {
 const h = harness(t, async () => json(searchData([{ ...result, title: 'test-key-not-a-credential' }], { warnings: [{ message: 'test-key-not-a-credential' }] })));
 const r = await h.search();
 assert.doesNotMatch(JSON.stringify(r), /test-key-not-a-credential/);
 assert.match(output(r), /\[redacted\]/);
});

test('response cap enforced using Content-Length and streamed bytes', async t => {
 let cancelled = 0;
 const h = harness(t, async () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(1)); }, cancel() { cancelled++; } }), { headers: { 'content-length': String(MAX_RESPONSE_BYTES + 1) } }));
 await assert.rejects(h.search(), /response too large/);
 h.network.mock.mockImplementation(async () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(MAX_RESPONSE_BYTES)); c.enqueue(new Uint8Array(1)); }, cancel() { cancelled++; } })));
 await assert.rejects(h.search(), /response too large/);
 assert.equal(cancelled, 2);
});

test('pre-cancelled call never dispatches; cancellation during fetch stops promptly', async t => {
 const h = harness(t, async () => new Promise(() => {}));
 await assert.rejects(h.search(params, AbortSignal.abort()), /Cancelled/);
 assert.equal(h.network.mock.callCount(), 0);
 const controller = new AbortController();
 const pending = h.search(params, controller.signal); await new Promise(setImmediate); controller.abort();
 await assert.rejects(pending, /Cancelled/);
 assert.equal(h.network.mock.callCount(), 1);
});

test('timeout covers fetch AND streamed-body reads, with no retries', async t => {
 const h = harness(t, async () => new Promise(() => {}));
 await assert.rejects(callApi('search', 'test-key-not-a-credential', {}, undefined, 15), /timed out/);
 let cancelled = false;
 h.network.mock.mockImplementation(async () => new Response(new ReadableStream({ cancel() { cancelled = true; } })));
 await assert.rejects(callApi('search', 'test-key-not-a-credential', {}, undefined, 15), /timed out/);
 assert.equal(cancelled, true); assert.equal(h.network.mock.callCount(), 2);
});

test('cancellation while reading body cancels the reader', async t => {
 let cancelled = false;
 let bodyStarted;
 const started = new Promise(resolve => { bodyStarted = resolve; });
 harness(t, async () => new Response(new ReadableStream({ pull() { bodyStarted(); }, cancel() { cancelled = true; } })));
 const controller = new AbortController(); const pending = searchCall(controller.signal);
 await started; controller.abort();
 await assert.rejects(pending, /Cancelled/); assert.equal(cancelled, true);
});

test('/web-search off cancels in-flight calls, blocks further requests; on preserves other tools', async t => {
 const h = harness(t, async () => new Promise(() => {}));
 const pending = h.search(); await new Promise(setImmediate); await h.command('off'); await assert.rejects(pending, /Cancelled/);
 await assert.rejects(h.search(), /disabled/); assert.equal(h.network.mock.callCount(), 1);
 assert.deepEqual(h.pi.getActiveTools(), ['read', 'bash']);
 await h.command('on'); assert.deepEqual(h.pi.getActiveTools(), ['read', 'bash', 'web_search', 'web_fetch']);
 h.network.mock.mockImplementation(async () => json(searchData()));
 await h.search();
 h.pi.setActiveTools(['read', 'web_search']);
 await h.command('status'); assert.match(h.notifications.at(-1), /web_search ON · web_fetch OFF/);
 await assert.rejects(h.fetch(), /disabled/);
});

test('shutdown aborts pending requests', async t => {
 const h = harness(t, async () => new Promise(() => {}));
 const pending = h.search(); h.events.get('session_shutdown')();
 await assert.rejects(pending, /Cancelled/);
});

test('concurrency bounded at two; releases slots after errors', async t => {
 const releases = [];
 const h = harness(t, () => new Promise(resolve => releases.push(resolve)));
 const one = h.search(), two = h.search();
 await assert.rejects(h.search(), /concurrency limit/);
 assert.equal(h.network.mock.callCount(), 2);
 releases[0](new Response('', { status: 500 })); releases[1](json(searchData()));
 await assert.rejects(one, /HTTP 500/); await two;
 h.network.mock.mockImplementation(async () => json(searchData())); await h.search();
});

test('budget includes failed attempts, does not overshoot with concurrent dispatch, and /web-search on does not reset', async t => {
 const h = harness(t, async () => new Response('', { status: 500 }));
 for (let i = 0; i < 59; i++) await assert.rejects(h.search(), /HTTP 500/);
 let release;
 h.network.mock.mockImplementation(() => new Promise(resolve => { release = resolve; }));
 const last = h.search(); await assert.rejects(h.search(), /budget reached/);
 release(json(searchData())); await last;
 await h.command('off'); await h.command('on');
 await assert.rejects(h.search(), /budget reached/); assert.equal(h.network.mock.callCount(), 60);
 h.events.get('session_start')();
 h.network.mock.mockImplementation(async () => json(searchData())); await h.search();
});

test('Extract v1 body, full-page slicing and paging notices; warnings stay visible', async t => {
 const h = harness(t, async (url, init) => {
  assert.equal(url, 'https://api.parallel.ai/v1/extract');
  assert.deepEqual(JSON.parse(init.body), { urls: [result.url], advanced_settings: { full_content: true } });
  return json({ results: [{ ...result, full_content: 'A'.repeat(20000) }], errors: [], warnings: [{ message: 'Cached page used.' }] });
 });
 const r = await h.fetch({ url: result.url, offset: 1000, max_chars: 500 });
 assert.match(output(r), /Showing chars 1000–1500 of 20000/);
 assert.match(output(r), /offset=1500/); assert.match(output(r), /Cached page used/);
 assert.equal(r.details.totalChars, 20000);
 const defaultResult = await h.fetch(); assert.match(output(defaultResult), /Showing chars 0–8000/);
 const end = await h.fetch({ url: result.url, offset: 20000 }); assert.doesNotMatch(output(end), /More content available/);
});

test('Extract page errors are errors even with HTTP 200; no snippet-as-page fallback', async t => {
 const h = harness(t, async () => json({ results: [], errors: [{ url: result.url, error_type: 'fetch_error', content: 'untrusted error text' }] }));
 await assert.rejects(h.fetch(), /page-level error/);
 h.network.mock.mockImplementation(async () => json({ results: [result], errors: [] }));
 await assert.rejects(h.fetch(), /did not return full content/);
 h.network.mock.mockImplementation(async () => json({ results: [{ ...result, full_content: '', url: 'http://localhost/' }], errors: [] }));
 await assert.rejects(h.fetch(), /private\/local/);
});

test('Extract accepts canonical public URLs and preserves both source and request', async t => {
 const h = harness(t, async () => json({ results: [{ ...result, url: 'https://nodejs.org/docs/latest/api/globals.html', full_content: 'Page text' }], errors: [] }));
 const text = output(await h.fetch());
 assert.match(text, /Source: https:\/\/nodejs.org\/docs\/latest\/api\/globals.html/);
 assert.match(text, /Requested: https:\/\/nodejs.org\/api\/globals.html/);
});

test('call and result renderers stay compact and strip controls', t => {
 const h = harness(t); const theme = { fg: (_color, text) => text, bold: text => text };
 const tool = h.tools.get('web_search');
 assert.equal(tool.renderCall({ objective: '\x1b[31mquery' }, theme).text, 'web_search · Parallel query');
 const r = { content: [{ type: 'text', text: Array.from({ length: 20 }, (_, i) => String(i)).join('\n') }] };
 assert.match(tool.renderResult(r, { expanded: false }, theme).text, /expand for more/);
 assert.equal(tool.renderResult(r, { expanded: true }, theme).text, output(r));
});

// Optional real Pi 1.5.2 loader smoke test, without installing Pi into this repo.
// PI_TEST_BUNDLE=/path/to/pi-coding-agent/dist/bundle/index.js
// NODE_PATH=/path/to/jiti/node_modules node --test extensions/tests/parallel-web.test.mjs
// Network stays mocked; no key or billable calls are used.
test('real Pi loader registers and executes both tools with native schemas/rendering/truncation', { skip: !process.env.PI_TEST_BUNDLE }, async t => {
 const { mkdtemp, rm } = await import('node:fs/promises');
 const { tmpdir } = await import('node:os');
 const { join } = await import('node:path');
 const { pathToFileURL } = await import('node:url');
 const pi = await import(pathToFileURL(process.env.PI_TEST_BUNDLE));
 const temp = await mkdtemp(join(tmpdir(), 'pi-parallel-loader-test-'));
 t.after(() => rm(temp, { recursive: true, force: true }));
 harness(t, async (url) => json(url.endsWith('/extract')
  ? { results: [{ ...result, full_content: 'Page text' }], errors: [] }
  : searchData()));
 const loaded = await pi.discoverAndLoadExtensions([new URL('../parallel-web.ts', import.meta.url).pathname], temp, temp);
 assert.deepEqual(loaded.errors, []);
 assert.equal(loaded.extensions.length, 1);
 const ext = loaded.extensions[0];
 assert.deepEqual([...ext.tools.keys()], ['web_search', 'web_fetch']);
 assert.deepEqual([...ext.commands.keys()], ['web']);
 loaded.runtime.getActiveTools = () => ['web_search', 'web_fetch'];
 const search = ext.tools.get('web_search').definition;
 const fetch = ext.tools.get('web_fetch').definition;
 assert.deepEqual(search.parameters.required, ['objective', 'search_queries']);
 assert.deepEqual(fetch.parameters.required, ['url']);
 assert.match(output(await search.execute('s', params)), /Source: https:\/\/nodejs.org/);
 assert.match(output(await fetch.execute('f', { url: result.url })), /Page text/);
 const theme = { fg: (_color, text) => text, bold: text => text };
 assert.match(search.renderCall(params, theme).render(100).join('\n'), /Parallel/);
});

function fakeCredentials({ key, saved = true, onSetup } = {}) {
 let current = key, setups = 0;
 return {
  supported: true, source: 'Keychain',
  get setupCount() { return setups; },
  set key(value) { current = value; },
  async get() { return current; },
  async setup(signal) {
   setups++; await onSetup?.(signal);
   if (saved) current = 'replacement-test-key-not-a-credential';
   return saved;
  },
 };
}

test('first missing key opens setup once and then dispatches the original call once', async t => {
 let h;
 const credentials = fakeCredentials({ onSetup: () => assert.equal(h.network.mock.callCount(), 0) });
 h = harness(t, undefined, false, { credentials, mode: 'tui' });
 const r = await h.search();
 assert.match(output(r), /Provider: Parallel/);
 assert.equal(credentials.setupCount, 1); assert.equal(h.network.mock.callCount(), 1);
 assert.equal(h.network.mock.calls[0].arguments[1].headers['x-api-key'], 'replacement-test-key-not-a-credential');
 await h.command('status'); assert.match(h.notifications.at(-1), /set \(Keychain\)/);
 assert.doesNotMatch(JSON.stringify(r) + h.notifications.join(' '), /replacement-test-key-not-a-credential/);
});

test('first missing fetch key also opens setup, not just search', async t => {
 const credentials = fakeCredentials();
 const h = harness(t, async () => json({ results: [{ ...result, full_content: 'Page' }], errors: [] }), false, { credentials, mode: 'tui' });
 await h.fetch();
 assert.equal(credentials.setupCount, 1); assert.equal(h.network.mock.callCount(), 1);
});

test('cancelled automatic setup is not repeated; manual /web-search setup can try again without enabling tools', async t => {
 const credentials = fakeCredentials({ saved: false });
 const h = harness(t, undefined, false, { credentials, mode: 'tui' });
 await assert.rejects(h.search(), /No Parallel key/);
 await assert.rejects(h.search(), /No Parallel key/);
 assert.equal(credentials.setupCount, 1); assert.equal(h.network.mock.callCount(), 0);
 await h.command('off'); await h.command('setup');
 assert.equal(credentials.setupCount, 2);
 assert.deepEqual(h.pi.getActiveTools(), ['read', 'bash']);
 assert.match(h.notifications.at(-1), /setup cancelled/);
});

test('failed setup is not repeated automatically and releases request slots', async t => {
 const credentials = fakeCredentials({ onSetup: () => { throw new Error('Native setup unavailable.'); } });
 const h = harness(t, undefined, false, { credentials, mode: 'tui' });
 await assert.rejects(h.search(), /Native setup unavailable/);
 await assert.rejects(h.search(), /No Parallel key/);
 await assert.rejects(h.search(), /No Parallel key/);
 assert.equal(credentials.setupCount, 1); assert.equal(h.network.mock.callCount(), 0);
});

test('401 prompts once for replacement but never replays the failed API request', async t => {
 const credentials = fakeCredentials({ key: 'old-test-key' });
 const h = harness(t, async () => new Response('', { status: 401 }), true, { credentials, mode: 'tui' });
 await assert.rejects(h.search(), /replacement was saved.*no API request was replayed automatically/);
 assert.equal(credentials.setupCount, 1); assert.equal(h.network.mock.callCount(), 1);
 h.network.mock.mockImplementation(async () => json(searchData()));
 await h.search();
 assert.equal(h.network.mock.callCount(), 2);
 assert.equal(h.network.mock.calls[1].arguments[1].headers['x-api-key'], 'replacement-test-key-not-a-credential');
});

test('new key rejected with 401 does not cause a second automatic dialog', async t => {
 const credentials = fakeCredentials();
 const h = harness(t, async () => new Response('', { status: 401 }), false, { credentials, mode: 'tui' });
 await assert.rejects(h.search(), /HTTP 401/);
 await assert.rejects(h.search(), /HTTP 401/);
 assert.equal(credentials.setupCount, 1); assert.equal(h.network.mock.callCount(), 2);
});

for (const status of [403, 402, 429, 500]) {
 test(`HTTP ${status} never triggers native credential setup`, async t => {
  const credentials = fakeCredentials({ key: 'existing-test-key' });
  const h = harness(t, async () => new Response('', { status }), true, { credentials, mode: 'tui' });
  await assert.rejects(h.search(), new RegExp(`HTTP ${status}`));
  assert.equal(credentials.setupCount, 0); assert.equal(h.network.mock.callCount(), 1);
 });
}

for (const mode of ['print', 'json', 'rpc']) {
 test(`${mode} mode never opens a native dialog, even after 401`, async t => {
  const credentials = fakeCredentials();
  const h = harness(t, async () => new Response('', { status: 401 }), false, { credentials, mode });
  await assert.rejects(h.search(), /No Parallel key/);
  credentials.key = 'existing-test-key'; await assert.rejects(h.search(), /HTTP 401/);
  await h.command('setup'); assert.match(h.notifications.at(-1), /requires interactive Pi on macOS/);
  assert.equal(credentials.setupCount, 0);
 });
}

test('two simultaneous missing-key calls share one dialog and dispatch at most once each', async t => {
 let release, started;
 const ready = new Promise(resolve => { started = resolve; });
 const credentials = fakeCredentials({ onSetup: () => { started(); return new Promise(resolve => { release = resolve; }); } });
 const h = harness(t, undefined, false, { credentials, mode: 'tui' });
 const a = h.search(), b = h.search();
 await ready; assert.equal(credentials.setupCount, 1); assert.equal(h.network.mock.callCount(), 0);
 release(); await Promise.all([a, b]);
 assert.equal(credentials.setupCount, 1); assert.equal(h.network.mock.callCount(), 2);
});

test('/web-search off during setup aborts setup signal and prevents network dispatch', async t => {
 let started, setupSignal;
 const ready = new Promise(resolve => { started = resolve; });
 const credentials = fakeCredentials({ onSetup: signal => {
  setupSignal = signal; started();
  return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }));
 } });
 const h = harness(t, undefined, false, { credentials, mode: 'tui' });
 const pending = h.search(); await ready;
 const rejected = assert.rejects(pending, /Cancelled/);
 await h.command('off'); await rejected;
 assert.equal(setupSignal.aborted, true); assert.equal(h.network.mock.callCount(), 0);
});

test('manual setup saves without making a billable test request; next call uses saved key', async t => {
 const credentials = fakeCredentials();
 const h = harness(t, undefined, false, { credentials, mode: 'tui' });
 await h.command('setup');
 assert.match(h.notifications.at(-1), /saved in macOS Keychain.*No restart needed/);
 assert.equal(h.network.mock.callCount(), 0);
 await h.search(); assert.equal(credentials.setupCount, 1); assert.equal(h.network.mock.callCount(), 1);
});

test('invalid input, cancellation, disabled tools and exhausted budget never open setup', async t => {
 const credentials = fakeCredentials({ key: 'existing-test-key' });
 const h = harness(t, async () => new Response('', { status: 500 }), true, { credentials, mode: 'tui' });
 await assert.rejects(h.search({ ...params, objective: '' }));
 await assert.rejects(h.search(params, AbortSignal.abort()), /Cancelled/);
 await h.command('off'); await assert.rejects(h.search(), /disabled/); await h.command('on');
 for (let i = 0; i < 60; i++) await assert.rejects(h.search(), /HTTP 500/);
 credentials.key = undefined;
 await assert.rejects(h.search(), /budget reached/);
 assert.equal(credentials.setupCount, 0);
});
