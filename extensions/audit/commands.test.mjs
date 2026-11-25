import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import * as core from './core.mjs';
import * as runtime from './runtime.mjs';

// Exercise the real command factory without loading the host Pi/TUI package.
const source = stripTypeScriptTypes(readFileSync(new URL('./index.ts', import.meta.url), 'utf8'))
 .replace(/^import [^;]*;\n/gm, '').replace('export default function audit', 'return function audit');
const instantiate = new Function('bindings', `const {join,getAgentDir,panelConfirm,panelSelect,panelView,fixPrompt,findingLabel,limitsFromEnv,rank,readable,safe,stale,Store,summary,validateResult,executeLocal,hostSession,registerRuntime,requestRuntime,unsandboxed}=bindings;\n${source}`);

function harness() {
 const dir = mkdtempSync(join(tmpdir(), 'audit-command-'));
 const root = join(dir, 'project'); mkdirSync(root);
 const calls = [], messages = [], notices = [], views = [], hooks = new Map();
 const f = { path: 'a.ts', name: 'one', start: 1, end: 4, complexity: 20, nloc: 10, parameters: 2 };
 let digest = 'a'.repeat(64), scanning, selecting = () => undefined, confirms = false;
 let report = () => ({ schema: 1, root, scope: 'full', status: 'complete', analyzer: core.VERSIONS, thresholds: core.THRESHOLDS, fingerprints: { 'a.ts': digest }, functions: [f, { ...f, path: 'a.ts', name: 'two', start: 10, end: 14 }], counts: { analyzed: 1, eligible: 1, unsupported: 0, excluded: 0 }, issues: [], issueCount: 0 });
 let command;
 const pi = {
  registerCommand(name, value) { assert.equal(name, 'audit'); command = value; },
  on(name, fn) { hooks.set(name, fn); },
  sendUserMessage(text) { messages.push(text); },
  events: { emit(_name, envelope) {
   envelope.claimed = true; const req = envelope.request; calls.push(req);
   Promise.resolve().then(async () => {
    envelope.signal?.throwIfAborted();
    if (req.operation === 'identity') return { root, git: true };
    if (scanning) return scanning(req, envelope.signal);
    return { ...report(), scope: req.scope, ...(req.operation === 'snapshot' ? { functions: [] } : {}) };
   }).then(envelope.resolve, envelope.reject);
  } },
 };
 const ctx = { cwd: root, hasUI: true, mode: 'rpc', isIdle: () => true, hasPendingMessages: () => false,
  ui: { notify(text) { notices.push(text); }, setStatus() {} } };
 const bindings = { join, ...core, ...runtime, getAgentDir: () => join(dir, 'agent'),
  panelSelect: async (...args) => selecting(...args), panelConfirm: async () => confirms,
  panelView: async (_ctx, _title, text) => views.push(text) };
 instantiate(bindings)(pi);
 return { ctx, calls, messages, notices, views, hooks, get command() { return command; }, run: args => command.handler(args, ctx),
  choose(fn) { selecting = fn; }, change() { digest = 'b'.repeat(64); }, scan(fn) { scanning = fn; }, fixture: () => report(), confirm() { confirms = true; },
  close() { rmSync(dir, { recursive: true, force: true }); } };
}

test('help shows a brief manual without runtime or AI work, even while busy', async () => {
 const h = harness(); try {
  h.ctx.isIdle = () => false;
  await h.run('help');
  const manual = h.notices.at(-1);
  for (const command of ['/audit —', '/audit changed', '/audit show', '/audit fix', '/audit cancel', '/audit help']) assert.ok(manual.includes(command));
  assert.match(manual, /Scans\/show make no AI calls or source edits/);
  assert.ok(manual.split('\n').length <= 8);
  assert.equal(h.calls.length, 0); assert.equal(h.messages.length, 0);
  assert.ok(h.command.getArgumentCompletions('he').some(x => x.value === 'help'));
 } finally { h.close(); }
});

test('scan/show/unsupported arguments never send model messages; show is private view', async () => {
 const h = harness(); try {
  await h.run('nonsense'); assert.equal(h.calls.length, 0);
  await h.run(''); assert.equal(h.messages.length, 0);
  await h.run('show'); assert.equal(h.views.length, 1); assert.match(h.views[0], /current source fingerprints match/);
  assert.equal(h.messages.length, 0);
  assert.ok(h.command.getArgumentCompletions('ch').some(x => x.value === 'changed'));
 } finally { h.close(); }
});
test('cancelled selection sends nothing; selected fix sends exactly one bounded finding', async () => {
 const h = harness(); try {
  await h.run(''); await h.run('fix'); assert.equal(h.messages.length, 0);
  h.choose((_ctx, _title, labels) => labels[0]); await h.run('fix');
  assert.equal(h.messages.length, 1); assert.match(h.messages[0], /"name":"one"/); assert.doesNotMatch(h.messages[0], /"name":"two"/);
  assert.match(h.messages[0], /Do not reset, stash, commit, push, deploy/);
  await h.hooks.get('agent_settled')({ aborted: false }, h.ctx);
  assert.equal(h.messages.length, 1); assert.equal(h.calls.at(-1).scope, 'files');
  assert.match(h.notices.at(-1), /Tests: not run by verifier/);
 } finally { h.close(); }
});
test('stale findings refresh before selection; racing selection must select again', async () => {
 const h = harness(); try {
  await h.run(''); h.change(); let choices = 0;
  h.choose((_ctx, _title, labels) => { choices++; return labels[0]; });
  await h.run('fix'); assert.equal(choices, 1); assert.equal(h.messages.length, 1);
  assert.equal(h.calls.filter(c => c.operation === 'scan' && c.scope === 'full').length, 2);
 } finally { h.close(); }
 const r = harness(); try {
  await r.run(''); let choices = 0;
  r.choose((_ctx, _title, labels) => { if (++choices === 1) r.change(); return labels[0]; });
  await r.run('fix'); assert.equal(choices, 2); assert.equal(r.messages.length, 1);
 } finally { r.close(); }
});
test('busy/noninteractive and cancelled scan never hand off; cancellation preserves completed report', async () => {
 const h = harness(); try {
  h.ctx.isIdle = () => false; await h.run('fix'); assert.equal(h.calls.length, 0);
  h.ctx.isIdle = () => true; h.ctx.hasUI = false; await h.run(''); assert.equal(h.calls.length, 0);
  h.ctx.hasUI = true; await h.run('');
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  h.scan((_req, signal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }); started(); }));
  const job = h.run('changed'); await ready; await h.run('cancel'); await job;
  h.scan(undefined); await h.run('show'); assert.match(h.views.at(-1), /full scope/); assert.equal(h.messages.length, 0);
 } finally { h.close(); }
});
test('partial attempt is shown and cannot be fixed; completed pointer survives', async () => {
 const h = harness(); try {
  await h.run('');
  h.scan(req => ({ ...h.fixture(), scope: req.scope, status: 'partial', issues: [{ path: 'a.ts', reason: 'race' }], issueCount: 1 }));
  await h.run('changed'); h.scan(undefined); await h.run('show');
  assert.match(h.views.at(-1), /changed scope · PARTIAL/); await h.run('fix'); assert.equal(h.messages.length, 0);
  assert.match(h.notices.at(-1), /Incomplete audit/);
 } finally { h.close(); }
});
