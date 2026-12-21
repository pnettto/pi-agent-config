import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const install = process.env.PI_TEST_INSTALL ?? join(homedir(), '.pi/agent/install');
const root = process.env.PI_NODE_MODULES ?? join(install, 'releases', readFileSync(join(install, 'current-version'), 'utf8').trim(), 'node_modules');
const require = createRequire(`${root}/jiti/package.json`);
const { createJiti } = require('jiti');
const jiti = createJiti(import.meta.url, { moduleCache: false, interopDefault: false, alias: {
 '@earendil-works/pi-tui': `${root}/@earendil-works/pi-tui/dist/index.js`,
 '@earendil-works/pi-coding-agent': `${root}/@earendil-works/pi-coding-agent/dist/index.js`,
 'typebox': `${root}/typebox/build/index.mjs`,
} });
const tui = await import(`${root}/@earendil-works/pi-tui/dist/index.js`);
const { getThemeByName } = await import(`${root}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const { initTheme } = await import(`${root}/@earendil-works/pi-coding-agent/dist/index.js`);
initTheme('dark', false);
const { default: perms } = await jiti.import('../perms.ts');
const { default: permissionGate } = await jiti.import('../permission-gate.ts');
const P = await jiti.import('../shared/perms.ts');
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');
const keys = { matches: (data, id) => tui.matchesKey(data, ({ 'tui.select.up': 'up', 'tui.select.down': 'down', 'tui.select.confirm': 'enter', 'tui.select.cancel': 'escape' })[id]) };

let n = 0;
function setup(macPackage = false, macGit = false) {
	const commands = new Map(), handlers = new Map(), notes = [];
	permissionGate({ on() {} }); // registers dangerous-shell items
	perms({ registerFlag() {}, getAllTools: () => [...(macPackage ? [{ name: P.MAC_PACKAGE_TOOL }] : []), ...(macGit ? [{ name: P.MAC_GIT_TOOL }] : [])], on: (name, h) => handlers.set(name, h), registerCommand: (name, c) => commands.set(name, c) });
	const state = { script: [], screen: [], status: undefined };
	const id = `perms-test-${++n}`;
	const ctx = { mode: 'tui', hasUI: true, sessionManager: { getSessionId: () => id },
		ui: { theme: getThemeByName('dark'), notify: m => notes.push(m), setStatus: (_k, v) => { state.status = v; },
			custom: factory => new Promise(resolve => {
				const panel = factory({ terminal: { rows: 40, columns: 140 }, requestRender() {} }, getThemeByName('dark'), keys, resolve);
				for (const key of state.script) panel.handleInput(key);
				state.screen = panel.render(140).map(strip);
			}) } };
	const run = args => commands.get('perms').handler(args, ctx);
	return { ctx, handlers, commands, notes, state, run };
}

test('panel toggles, expands items and applies on Enter; Esc discards', async () => {
	const s = setup();
	await s.handlers.get('session_start')({ reason: 'new' }, s.ctx);
	s.state.script = [' ', 'j', ' ', '\r'];
	await s.run('');
	assert.deepEqual(P.permGrants(s.ctx), ['accounts', 'commits']);
	assert.match(strip(s.state.status), /⚠ perms: accounts, commits/);
	s.state.script = ['j', 'j', 'j', 'e', 'j', ' ', '\r'];
	await s.run('');
	assert.deepEqual(P.permGrants(s.ctx), ['accounts', 'commits', 'dangerous-shell:sudo']);
	assert.ok(s.state.screen.some(line => line.includes('[-] dangerous-shell ▾')));
	s.state.script = ['a', '\x1b'];
	await s.run('');
	assert.deepEqual(P.permGrants(s.ctx), ['accounts', 'commits', 'dangerous-shell:sudo']);
	s.state.script = ['n', '\r'];
	await s.run('');
	assert.deepEqual(P.permGrants(s.ctx), []);
	assert.equal(s.state.status, undefined);
});

test('command arguments grant, revoke, expand items and reset', async () => {
	const s = setup();
	await s.run('all');
	await s.run('-dangerous-shell:sudo -accounts');
	const grants = P.permGrants(s.ctx);
	assert.ok(!grants.includes('accounts') && !grants.includes('dangerous-shell') && !grants.includes('dangerous-shell:sudo'));
	assert.ok(grants.includes('dangerous-shell:force push') && grants.includes('commits'));
	await s.run('dangerous-shell');
	assert.ok(P.permGrants(s.ctx).includes('dangerous-shell') && !P.permGrants(s.ctx).some(g => g.startsWith('dangerous-shell:')));
	await s.run('bogus');
	assert.match(s.notes.at(-1), /Unknown permission/);
	await s.run('reset');
	assert.deepEqual(P.permGrants(s.ctx), []);
	assert.deepEqual(s.commands.get('perms').getArgumentCompletions('-com').map(o => o.value), ['-commits']);
	assert.ok(s.commands.get('perms').getArgumentCompletions('commits dangerous-shell:fo').some(o => o.value === 'commits dangerous-shell:force push'));
});

test('session shutdown clears grants and prompt counts', async () => {
	const s = setup();
	await s.run('commits');
	P.notePermPrompt(s.ctx, 'commits');
	await s.handlers.get('session_shutdown')({}, s.ctx);
	assert.deepEqual(P.permGrants(s.ctx), []);
	assert.equal(P.permPromptCount(s.ctx, 'commits'), 0);
});

test('Mac commands use the same expandable group and checkbox layout', async () => {
	const s = setup(true);
	const toGroup = Array(P.permNames.length).fill('j');
	await s.run('status');
	assert.match(s.notes.at(-1), /Mac npm \/ pnpm: Ask every time/);
	s.state.script = [...toGroup, '\r'];
	await s.run('');
	assert.ok(s.state.screen.some(line => line.includes('[ ] Mac commands ▸')));
	s.state.script = [...toGroup, 'e', 'j', ' ', '\r'];
	await s.run('');
	assert.ok(s.state.screen.some(line => line.includes('[ ] Mac commands ▾')));
	assert.ok(s.state.screen.some(line => line.includes('[ ] npm / pnpm')));
	assert.equal(P.macCommandMode(s.ctx, 'mac-package'), 'Ask');
	assert.ok('error' in P.parsePermEdits('mac-package'));
	assert.throws(() => P.parsePermsAllow(['--perms-allow=mac-package']), /Unknown/);
});

test('only the Mac Git read row can turn On; commit and push remain independent', async () => {
	const s = setup(true, true);
	await s.handlers.get('session_start')({ reason: 'new' }, s.ctx);
	const toGroup = Array(P.permNames.length).fill('j');
	s.state.script = [...toGroup, 'e', 'j', 'j', ' ', '\x1b'];
	await s.run('');
	assert.equal(P.macCommandMode(s.ctx, 'mac-git-read'), 'Ask');
	s.state.script = [...toGroup, 'e', 'j', 'j', ' ', 'j', ' ', 'j', ' ', '\r'];
	await s.run('');
	assert.ok(s.state.screen.some(line => line.includes('[-] Mac commands ▾')));
	assert.ok(s.state.screen.some(line => line.includes('[x] Git reads')));
	assert.match(strip(s.state.status), /Mac Git reads/);
	assert.equal(P.macCommandMode(s.ctx, 'mac-git-read'), 'On');
	assert.equal(P.macCommandMode(s.ctx, 'mac-git-commit'), 'Ask');
	assert.equal(P.macCommandMode(s.ctx, 'mac-git-push'), 'Ask');
	assert.equal(P.macCommandMode(s.ctx, 'mac-package'), 'Ask');
	await s.run('all');
	assert.equal(P.macCommandMode(s.ctx, 'mac-git-push'), 'Ask');
	assert.throws(() => P.setMacCommandMode(s.ctx, 'mac-git-push', 'On'), /Unsupported/);
	assert.throws(() => P.setMacCommandMode(s.ctx, 'mac-git-commit', 'On'), /Unsupported/);
	assert.throws(() => P.setMacCommandMode(s.ctx, 'mac-package', 'On'), /Unsupported/);
	await s.run('reset');
	assert.ok(P.macCommandIds.every(command => P.macCommandMode(s.ctx, command) === 'Ask'));
});

test('startup flag applies an explicit list once and rejects invalid lists', async () => {
	const { configureStartupPerms } = await jiti.import('../shared/perms-panel.ts');
	const s = setup();
	await configureStartupPerms(s.ctx, ['--perms-allow=commits,time-limit']);
	await configureStartupPerms(s.ctx, ['--perms-allow=accounts']); // second caller shares the first result
	assert.deepEqual(P.permGrants(s.ctx), ['commits', 'time-limit']);
	const t = setup();
	await configureStartupPerms(t.ctx, ['--perms-allow=commits,nope']);
	assert.deepEqual(P.permGrants(t.ctx), []);
	const u = setup();
	u.state.script = ['j', ' ', '\r'];
	await configureStartupPerms(u.ctx, ['--perms-allow']);
	assert.deepEqual(P.permGrants(u.ctx), ['commits']);
	assert.match(u.state.screen.join('\n'), /Startup permissions/);
});
