// Lane D: /m model cards (#8) and /mood moods (#20). Snapshots are ANSI stripped, at 60/120/180 columns.
// Update snapshots: UPDATE_SNAPSHOTS=1 node --test tests/visual-lane-d.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root, jiti, tui, strip, keys, getThemeByName, renderFixture, ornament } from './visual-fixtures.mjs';

const { loadThemeFromPath } = await import(`${root}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const moods = await jiti.import('../moods.ts');
const models = await jiti.import('../models.ts');
const themesDir = new URL('../../themes/', import.meta.url).pathname;
const MOOD_NAMES = moods.MOODS.map(m => m.name);
const loadMood = name => existsSync(join(themesDir, `${name}.json`)) ? loadThemeFromPath(join(themesDir, `${name}.json`)) : undefined;

const WIDTHS = [60, 120, 180];
const dir = new URL('./__snapshots__/', import.meta.url);
function matchSnapshot(name, text) {
	const file = new URL(`${name}.txt`, dir);
	if (process.env.UPDATE_SNAPSHOTS || !existsSync(file)) { mkdirSync(dir, { recursive: true }); writeFileSync(file, text); return; }
	assert.equal(text, readFileSync(file, 'utf8'), `snapshot ${name} changed; rerun with UPDATE_SNAPSHOTS=1 if intended`);
}
// Mock command registration and theme switching through the public UI.
function harness({ current = 'pnetto-dark' } = {}) {
	const commands = new Map(), events = new Map(), notices = [], applied = [];
	moods.registerMoods({ registerCommand: (n, c) => commands.set(n, c), on: (e, h) => events.set(e, h) });
	let panel, themeName = current;
	const host = { terminal: { rows: 30, columns: 120 }, requestRender() {} };
	const ctx = { mode: 'tui', ui: {
		get theme() { return { name: themeName }; },
		getTheme: loadMood,
		setTheme: name => { applied.push(name); themeName = name; return { success: true }; },
		notify: (...args) => notices.push(args),
		custom: factory => new Promise(resolve => { panel = factory(host, getThemeByName('dark'), keys, resolve); }),
	} };
	return { commands, events, notices, applied, ctx, host,
		get panel() { return panel; },
		open: (args = '', command = 'mood') => commands.get(command).handler(args, ctx),
	};
}

test('mood themes: complete token set, valid for Pi, stepped frame bands', () => {
	const reference = Object.keys(JSON.parse(readFileSync(join(themesDir, 'pnetto-dark.json'), 'utf8')).colors).sort();
	for (const name of MOOD_NAMES) {
		const json = JSON.parse(readFileSync(join(themesDir, `${name}.json`), 'utf8'));
		assert.equal(json.name, name);
		assert.equal(json.appearance, moods.MOODS.find(m => m.name === name).appearance);
		assert.deepEqual(Object.keys(json.colors).sort(), reference, `${name} defines every token`);
		const theme = loadMood(name);
		assert.ok(theme, `${name} loads through Pi`);
		const steps = ornament.borderBands(theme);
		assert.ok(steps.length > 0, `${name}: frame colors resolve`);
	}
	assert.deepEqual(moods.MOODS.map(m => m.name), MOOD_NAMES);
});

test('/moods previews a sample chat on the right; moves do not apply themes', async () => {
	const h = harness();
	let result = h.open('', 'moods');
	const raw = () => h.panel.render(120);
	const right = () => raw().map(l => strip(l).split('│')[2] ?? '').join('\n');
	for (const part of ['Paper Lantern', 'empty state less abrupt', 'thinking', 'read / complete',
		'edit / complete', '+ Add your first item', 'Updated the empty state', 'Can you make it shorter?', '~/demo', 'sonnet · medium']) {
		assert.ok(right().includes(part), `${part} belongs in the right pane`);
	}
	const frame = () => raw().find(l => l.includes('╭'));
	const paper = frame();
	h.panel.handleInput('\x1b[B');
	h.panel.handleInput('\x1b[B');
	assert.match(right(), /Ticket Booth/);
	assert.match(right(), /Updated the empty state/);
	assert.notEqual(frame(), paper, 'frame colors follow the highlighted mood');
	assert.deepEqual(h.applied, [], 'moving the cursor never switches Pi’s theme');
	h.panel.handleInput('\x1b');
	await result;
	assert.deepEqual(h.applied, []);

	result = h.open();
	h.panel.handleInput('\x1b[B');
	h.panel.handleInput('\x1b[B');
	h.panel.handleInput('\r');
	await result;
	assert.deepEqual(h.applied, ['ticket-booth']);
	assert.deepEqual(h.notices.at(-1), ['Mood: Ticket Booth', 'info']);
});

test('mood headings group installed themes and are skipped by keyboard navigation', () => {
	const host = { terminal: { rows: 30 }, requestRender() {} };
	const themes = new Map(MOOD_NAMES.map(n => [n, loadMood(n)]));
	const makePanel = (themes, current) => moods.createMoodPanel(host, getThemeByName('dark'), keys, () => {}, { themes, current });
	const panel = makePanel(themes, 'newsprint');
	const left = p => p.render(120).map(row => strip(row).split('│')[1] ?? '').join('\n');
	const grouped = left(panel);
	const expected = ['Light moods', ...moods.MOODS.filter(m => m.appearance === 'light').map(m => m.label),
		'Dark moods', ...moods.MOODS.filter(m => m.appearance === 'dark').map(m => m.label)];
	let end = -1;
	for (const label of expected) {
		const index = grouped.indexOf(label);
		assert.ok(index > end, `${label} belongs after the previous entry`);
		end = index;
	}
	panel.handleInput('\x1b[B');
	assert.match(left(panel), /›\s+Graphite Draft/);
	panel.handleInput('\x1b[A');
	assert.match(left(panel), /›\s+● Newsprint/);
	host.terminal.rows = 9;
	panel.handleInput('\x1b[F');
	assert.match(left(panel), /›\s+Ember Cellar/);
	host.terminal.rows = 30;
	const darkOnly = makePanel(new Map([['night-museum', themes.get('night-museum')]]), 'night-museum');
	assert.match(left(darkOnly), /Dark moods/);
	assert.doesNotMatch(left(darkOnly), /Light moods/);
});

test('Auto is no longer offered or applied, and a narrow preview can scroll to the dock', async () => {
	const h = harness({ current: 'graphite-draft' });
	assert.deepEqual(h.commands.get('mood').getArgumentCompletions('au'), []);
	assert.equal(h.events.has('agent_start'), false, 'nothing changes the mood when a turn starts');
	await h.open('auto');
	assert.match(h.notices.at(-1)[0], /Unknown mood "auto"/);
	assert.deepEqual(h.applied, []);
	h.host.terminal.rows = 13;
	h.host.terminal.columns = 60;
	const result = h.open();
	const text = () => strip(h.panel.render(60).join('\n'));
	assert.doesNotMatch(text(), /Auto|sample chat.*Can you/);
	h.panel.handleInput('\t');
	assert.match(text(), /Can you make the empty state/);
	h.panel.handleInput('\x1b[F');
	assert.match(text(), /Can you make it shorter/);
	assert.match(text(), /sonnet · medium/);
	h.panel.handleInput('\x1b[H');
	assert.match(text(), /Can you make the empty state/);
	h.panel.handleInput('\x1b');
	await result;
	assert.deepEqual(h.applied, []);
});

test('/mood arguments, completions and missing themes', async () => {
	const h = harness();
	await h.open('neon');
	assert.match(h.notices.at(-1)[0], /Unknown mood "neon"/);
	await h.open('Obsidian & Gold');
	assert.match(h.notices.at(-1)[0], /Unknown mood "obsidian-gold"/);
	await h.open('Shell & Claret');
	assert.deepEqual(h.applied.splice(0), ['shell-claret']);
	assert.deepEqual(h.commands.get('mood').getArgumentCompletions('a').map(i => i.value), ['apricot-terracotta']);
	h.ctx.ui.getTheme = () => undefined;
	await h.open();
	assert.match(h.notices.at(-1)[0], /No mood themes are installed/);
	await h.open('smoky-navy');
	assert.match(h.notices.at(-1)[0], /not installed/);
	assert.deepEqual(h.applied, []);
});

test('mood panel stays inside the terminal at every size', () => {
	const themes = new Map(MOOD_NAMES.map(n => [n, loadMood(n)]));
	for (const rows of [8, 12, 30, 60]) for (const width of [1, 20, 40, 67, 68, 104, 200]) {
		const host = { terminal: { rows, columns: width }, requestRender() {} };
		const panel = moods.createMoodPanel(host, getThemeByName('dark'), keys, () => {}, { themes });
		for (const step of [0, 1, 1, 1, 1]) {
			if (step) panel.handleInput('\x1b[B');
			const lines = panel.render(width);
			assert.ok(lines.length <= rows, `${width}x${rows} height`);
			for (const line of lines) assert.ok(tui.visibleWidth(line) <= Math.max(1, Math.min(180, width)), `${width}x${rows} width`);
		}
	}
});

test('snapshot: moods', () => {
	const themes = new Map(MOOD_NAMES.map(n => [n, loadMood(n)]));
	const parts = [];
	for (const label of ['paper-lantern', 'ticket-booth']) for (const width of WIDTHS) {
		const host = { terminal: { rows: 30, columns: width }, requestRender() {} };
		const panel = moods.createMoodPanel(host, getThemeByName('dark'), keys, () => {}, { themes, current: label });
		if (width === 60) panel.handleInput('\t');
		const lines = panel.render(width);
		for (const line of lines) assert.ok(tui.visibleWidth(line) <= width);
		parts.push(`=== moods (${label}) @ ${width} ===`, ...lines.map(l => strip(l).trimEnd()));
	}
	matchSnapshot('moods', parts.join('\n') + '\n');
});

test('/m card: intact frame + shadow at every width, ★ for In Focus, stepped bars', async () => {
	for (const width of [68, 90, 120, 180, 220]) { // narrow layouts show details only when focused (covered below)
		const lines = (await renderFixture('models', { width, rows: 30 })).map(strip);
		const card = lines.filter(l => /│ .*│▒/.test(l));
		const top = lines.find(l => l.includes('┤ ★ CLAUDE-OPUS-5-5 ├'));
		assert.ok(top, `${width}: card title tab with ★`);
		const bottom = lines.find(l => /╰─+╯▒/.test(l));
		assert.ok(bottom, `${width}: bottom edge with shadow`);
		assert.ok(lines.some(l => /^│ +│? +▒{10,}/.test(l) || / ▒{10,}/.test(l)), `${width}: shadow row`);
		assert.ok(card.length > 6, `${width}: card rows`);
	}
	const dark = getThemeByName('dark');
	const measure = models.detailMeasure(120);
	const data = { title: 'Model', focus: false, lines: ['a'], metrics: [
		{ label: 'Context window: 1 tokens', fraction: 1, kind: 'context' }, { label: 'Output: $9', fraction: .5, kind: 'cost' }] };
	const card = models.renderModelCard(dark, measure, data);
	assert.match(strip(card[0]), /┤ ☆ Model ├/);
	const full = card.find(l => strip(l).includes('Context window'));
	assert.ok(new Set(full.match(/38;5;(\d+)m█/g)).size >= 4, 'stepped context bar');
	for (const line of card) assert.ok(tui.visibleWidth(line) <= measure, 'never wider than the detail column');
	assert.deepEqual(models.renderModelCard(dark, 20, data), [], 'too narrow: plain details');
	for (const width of [40, 50, 60, 67]) {
		const m = models.detailMeasure(width), narrow = models.renderModelCard(dark, m, data);
		for (const line of narrow) assert.ok(tui.visibleWidth(line) <= m, `narrow ${width}`);
	}
	const ember = loadMood('smoky-navy');
	assert.notEqual(models.renderModelCard(ember, measure, data)[0], card[0], 'repaints per theme');
});
