// Lane C: HUD footer (#5) and danger-coded gate cards (#9). Snapshots (ANSI stripped) at 60/120/180,
// plus behaviour of the card path. Update snapshots: UPDATE_SNAPSHOTS=1 node --test tests/visual-lane-c.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { renderFixture, strip, tui, getThemeByName, jiti, keys } from './visual-fixtures.mjs';
import { laneC, mountFooter } from './visual-lane-c-fixtures.mjs';

const WIDTHS = [60, 120, 180];
const dir = new URL('./__snapshots__/', import.meta.url);
function matchSnapshot(name, text) {
	const file = new URL(`${name}.txt`, dir);
	if (process.env.UPDATE_SNAPSHOTS || !existsSync(file)) { mkdirSync(dir, { recursive: true }); writeFileSync(file, text); return; }
	assert.equal(text, readFileSync(file, 'utf8'), `snapshot ${name} changed; rerun with UPDATE_SNAPSHOTS=1 if intended`);
}

for (const name of Object.keys(laneC)) test(`snapshot: ${name}`, async () => {
	const parts = [];
	for (const width of WIDTHS) {
		const lines = await renderFixture(name, { width, rows: 30 });
		for (const line of lines) assert.ok(tui.visibleWidth(line) <= width, `${name}@${width} overflows`);
		parts.push(`=== ${name} @ ${width} ===`, ...lines.map(l => strip(l).trimEnd()));
	}
	matchSnapshot(name, parts.join('\n') + '\n');
});

const theme = getThemeByName('dark');
const host = { terminal: { rows: 30, columns: 120 }, requestRender() {} };
const xterm = s => [...s.matchAll(/38;5;(\d+)m/g)].map(m => Number(m[1]));

test('footer: context bar heats up in stepped bands; cost sparkline per prompt', async () => {
	const { contextBar, costSparkline } = await jiti.import('../status-footer.ts');
	const full = contextBar(theme, 100);
	assert.equal(strip(full), '▰'.repeat(10));
	assert.ok(new Set(xterm(full)).size >= 4, `≥ 4 distinct heat bands: ${xterm(full)}`);
	assert.equal(strip(contextBar(theme, 30)), '▰▰▰▱▱▱▱▱▱▱');
	assert.deepEqual(xterm(contextBar(theme, 30)), xterm(full).slice(0, 3), 'a slot keeps its band as the bar fills');
	assert.equal(strip(contextBar(theme, null)), '▱'.repeat(10));
	assert.equal(strip(costSparkline(theme, [0.1, 0.2, 0.4, 0.05])), '▃▅█▂');
	assert.equal(costSparkline(theme, [0.3]), '', 'needs two prompts');
	assert.equal(costSparkline(theme, [0, 0]), '');
	assert.equal(strip(costSparkline(theme, Array.from({ length: 20 }, (_, i) => i + 1))).length, 8, 'last 8 prompts');
	const plain = { fg: (_c, s) => s };
	assert.equal(contextBar(plain, 50), '▰▰▰▰▰▱▱▱▱▱', 'falls back without concrete colours');
	const footer = await mountFooter(host, theme);
	try {
		const line = strip(footer.render(120)[1]);
		assert.match(line, /72% 144k\/200k/);
		assert.match(line, /\$0\.61 ▂▆█▂/, 'per-prompt costs: 0.04, 0.24, 0.31, 0.02');
	} finally { footer.dispose(); }
});

test('footer: reserves both edge cells on all rows, including extension statuses', async () => {
	const footer = await mountFooter(host, theme);
	try {
		for (const width of [1, 9, 10, 30, ...WIDTHS]) {
			const rows = footer.render(width);
			assert.equal(rows.length, 3);
			for (const line of rows) {
				assert.ok(tui.visibleWidth(line) <= width);
				if (width >= 10) assert.ok(line.startsWith(' ') && line.endsWith(' '));
				else assert.ok(!strip(line).startsWith(' '));
			}
		}
	} finally { footer.dispose(); }
});

test('footer: shows only the folder name, with a root fallback', async () => {
	for (const [cwd, label] of [
		['/Users/example/Development/pi-agent-config', 'pi-agent-config'],
		['/Users/example/Development/pi-agent-config/', 'pi-agent-config'],
		['/work/项目', '项目'],
		['/', '/'],
	]) {
		const footer = await mountFooter(host, theme, { cwd });
		try {
			const line = strip(footer.render(120)[0]);
			assert.ok(line.startsWith(` 📁 ${label} ⎇`), line);
			assert.ok(!line.includes('/Users/') && !line.includes('/work/'), line);
		} finally { footer.dispose(); }
	}
});

// Card path: TUI mode routes through ctx.ui.custom; keys drive the same choices.
const ENTER = '\r', ESC = '\x1b', DOWN = '\x1b[B', UP = '\x1b[A';
let sessions = 0;
async function gate(file, script, extra = {}) {
	const { default: register } = await jiti.import(file);
	const handlers = new Map();
	register({ on: (n, h) => handlers.set(n, h), events: { emit() {} } });
	const shown = [], id = `lane-c-${++sessions}`;
	const ctx = { mode: 'tui', hasUI: true, sessionManager: { getSessionId: () => id }, ...extra,
		ui: { theme, editor: async () => {}, select: async () => { throw Error('select must not be used in the TUI'); },
			custom: (factory, options) => new Promise(resolve => {
				const card = factory({ terminal: { rows: 60, columns: 100 }, requestRender() {} }, theme, keys, resolve);
				shown.push({ lines: card.render(100).map(strip).map(l => l.trim()).filter(Boolean), options });
				for (const key of script.shift() ?? []) card.handleInput(key);
			}), ...extra.ui } };
	const call = command => handlers.get('tool_call')({ toolName: 'bash', input: { command } }, ctx);
	return { call, shown, ctx };
}

test('danger card: choices, hazard frame and blocked status match the select dialog', async () => {
	const g = await gate('../permission-gate.ts', [[ENTER], [DOWN, ENTER], [ESC], [UP, ENTER]]);
	assert.equal((await g.call('git reset --hard')).block, true, 'default is No');
	assert.equal(await g.call('git reset --hard'), undefined, '↓ Enter = Yes, run it');
	assert.equal((await g.call('git reset --hard')).block, true, 'Esc cancels');
	assert.equal(await g.call('git reset --hard'), undefined, '↑ wraps to Allow in this session');
	assert.equal(await g.call('git reset --hard'), undefined, 'session grant now covers it');
	assert.equal(g.shown.length, 4);
	const card = g.shown[0];
	assert.match(card.lines[0], /^▚▞▚ ⚠ DANGEROUS COMMAND · git reset --hard ▞▚/);
	assert.match(card.lines.at(-1), /^[▚▞]+$/);
	for (const option of ['No', 'Yes, run it', 'Allow in this session']) assert.ok(card.lines.some(l => l.includes(`  ${option}`) || l.includes(`› ${option}`)));
	assert.ok(card.lines.some(l => l.includes('› No')));
	assert.equal(card.options.blocked.kind, 'question');
	assert.match(card.options.blocked.message, /Dangerous command/);
});

test('deletion card is titled Deletion and highlights rm', async () => {
	const g = await gate('../permission-gate.ts', [[ENTER]]);
	assert.equal((await g.call('rm -rf build')).block, true);
	assert.match(g.shown[0].lines[0], /⚠ DELETION · rm deletion/);
	assert.ok(g.shown[0].lines.some(l => l.includes('rm -rf build')));
});

test('danger card: View full command opens a read-only panel view, then the card again', async () => {
	const body = Array.from({ length: 40 }, (_, i) => `echo ${i}`);
	body[20] = 'sudo ls';
	const g = await gate('../permission-gate.ts', [[UP, ENTER], [ESC], [ENTER]], { ui: { editor: async () => { throw Error('native editor must not be used in the TUI'); } } });
	assert.equal((await g.call(body.join('\n'))).block, true);
	assert.equal(g.shown.length, 3);
	assert.ok(g.shown[0].lines.some(l => l.includes('View full command')));
	assert.match(g.shown[1].lines[0], /Full command \(read-only\)/);
	assert.ok(g.shown[1].lines.some(l => l.includes('sudo ls')));
	assert.equal(g.shown[1].options.overlay, true, 'the viewer is a full-screen panel');
});

test('card resolves undefined (blocked) when the run is aborted while it is open', async () => {
	const controller = new AbortController();
	const g = await gate('../permission-gate.ts', [[]], { signal: controller.signal });
	const pending = g.call('sudo ls');
	await new Promise(r => setImmediate(r));
	controller.abort();
	assert.equal((await pending).block, true);
	const already = await gate('../permission-gate.ts', [], { signal: AbortSignal.abort() });
	assert.equal((await already.call('sudo ls')).block, true);
	assert.equal(already.shown.length, 0, 'no card once aborted');
});

test('commit card: calm frame with tab, same three choices', async () => {
	const { setPermGrants, permAllows } = await jiti.import('../shared/perms.ts');
	const g = await gate('../commit-gate.ts', [[ENTER], [DOWN, ENTER], [DOWN, DOWN, ENTER]]);
	assert.equal((await g.call('git commit -m x')).block, true);
	assert.equal(await g.call('git commit -m x'), undefined);
	assert.equal(permAllows(g.ctx, 'commits'), false, 'once does not grant');
	assert.equal(await g.call('git commit -m x'), undefined);
	assert.equal(permAllows(g.ctx, 'commits'), true);
	assert.match(g.shown[0].lines[0], /^╭──┤ ✓ Commit ├─+╮$/);
	assert.match(g.shown[0].lines.at(-1), /^╰─+╯$/);
	for (const option of ['No', 'Yes, this once', 'Yes, for the rest of this session']) assert.ok(g.shown[0].lines.some(l => l.includes(option)));
	setPermGrants(g.ctx, []);
});

test('non-TUI modes keep using ctx.ui.select', async () => {
	const { default: register } = await jiti.import('../commit-gate.ts');
	let handler; register({ on: (_n, h) => { handler = h; }, events: { emit() {} } });
	const prompts = [];
	const ctx = { mode: 'rpc', hasUI: true, sessionManager: { getSessionId: () => 'lane-c-rpc' },
		ui: { custom: () => { throw Error('no custom in rpc'); }, select: async (...a) => { prompts.push(a); return 'Yes, this once'; } } };
	assert.equal(await handler({ toolName: 'bash', input: { command: 'git commit -m x' } }, ctx), undefined);
	assert.equal(prompts.length, 1);
	assert.match(prompts[0][0], /^Agent wants to commit:/);
});
