// Lane D: /m model cards (#8) and /mood moods (#20). Snapshots are ANSI stripped, at 60/120/180 columns.
// Update snapshots: UPDATE_SNAPSHOTS=1 node --test tests/visual-lane-d.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
const at = hour => () => new Date(2026, 10, 22, hour, 30);

// A fake Pi: commands/events, settings file, theme switching through the public ctx.ui surface.
function harness({ hour = 10, current = 'pnetto-dark', settings } = {}) {
	const commands = new Map(), events = new Map(), notices = [], applied = [];
	const settingsPath = join(mkdtempSync(join(tmpdir(), 'pi-moods-')), 'settings.json');
	if (settings) writeFileSync(settingsPath, JSON.stringify(settings));
	const clock = { hour };
	moods.registerMoods({ registerCommand: (n, c) => commands.set(n, c), on: (e, h) => events.set(e, h) }, settingsPath,
		() => new Date(2026, 10, 22, clock.hour, 30));
	let panel, themeName = current;
	const host = { terminal: { rows: 30, columns: 120 }, requestRender() {} };
	const ctx = { mode: 'tui', ui: {
		get theme() { return { name: themeName }; },
		getTheme: loadMood,
		setTheme: name => { applied.push(name); themeName = name; return { success: true }; },
		notify: (...args) => notices.push(args),
		custom: factory => new Promise(resolve => { panel = factory(host, getThemeByName('dark'), keys, resolve); }),
	} };
	return { commands, events, notices, applied, ctx, clock, host, settingsPath,
		get panel() { return panel; }, get theme() { return themeName; },
		open: (args = '') => commands.get('mood').handler(args, ctx),
		readSettings: () => existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : {} };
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

test('moodAt: Ocean Depths by day, Amber Terminal at sunset, Green Phosphor at night', () => {
	const check = (h, mood, until) => assert.deepEqual(moods.moodAt(new Date(2026, 0, 1, h, 59)), { mood, until }, `${h}h`);
	check(0, 'green-phosphor', 6); check(5, 'green-phosphor', 6); check(6, 'ocean-depths', 16); check(15, 'ocean-depths', 16);
	check(16, 'amber-terminal', 21); check(20, 'amber-terminal', 21); check(21, 'green-phosphor', 6); check(23, 'green-phosphor', 6);
});

test('/mood panel previews in-panel only; Enter applies and saves, Esc changes nothing', async () => {
	const h = harness({ hour: 17, current: 'pnetto-dark' });
	let result = h.open();
	assert.match(strip(h.panel.render(120).join('\n')), /› {3}Auto/);
	assert.match(strip(h.panel.render(120).join('\n')), /Auto now: Amber Terminal until 21:00/);
	h.panel.handleInput('\x1b[B'); h.panel.handleInput('\x1b[B'); // Newsprint
	const frame = () => h.panel.render(120).find(l => l.includes('╭'));
	const ember = frame();
	assert.match(strip(h.panel.render(120).join('\n')), /Newsprint/);
	h.panel.handleInput('\x1b[B'); // Amber Terminal: the panel itself repaints in the new theme
	assert.notEqual(frame(), ember, 'frame colours follow the highlighted mood');
	assert.deepEqual(h.applied, [], 'moving the cursor never switches Pi’s theme');
	h.panel.handleInput('\x1b');
	await result;
	assert.deepEqual(h.applied, []);
	assert.deepEqual(h.readSettings(), {});

	result = h.open();
	h.panel.handleInput('\x1b[B'); h.panel.handleInput('\x1b[B');
	h.panel.handleInput('\r');
	await result;
	assert.deepEqual(h.applied, ['newsprint']);
	assert.deepEqual(h.readSettings(), {}, 'a fixed mood does not create preferences');
	assert.deepEqual(h.notices.at(-1), ['Mood: Newsprint', 'info']);
});

test('/mood auto saves the flag, follows the clock on prompts and pauses for non-mood themes', async () => {
	const h = harness({ hour: 10, settings: { extensionPreferences: { other: { keep: 1 } } } });
	const result = h.open();
	h.panel.handleInput('\r'); // Auto is first
	await result;
	assert.deepEqual(h.applied, ['ocean-depths']);
	assert.deepEqual(h.readSettings().extensionPreferences, { other: { keep: 1 }, moods: { auto: true } });
	assert.match(h.notices.at(-1)[0], /Mood: Auto · Ocean Depths until 16:00/);
	h.clock.hour = 18;
	h.events.get('agent_start')({}, h.ctx);
	assert.deepEqual(h.applied, ['ocean-depths', 'amber-terminal']);
	h.events.get('agent_start')({}, h.ctx);
	assert.equal(h.applied.length, 2, 'no repeat switch inside a slot');
	h.ctx.ui.setTheme('pnetto-dark'); // user picked another theme in /settings
	h.clock.hour = 22;
	h.events.get('agent_start')({}, h.ctx);
	assert.equal(h.theme, 'pnetto-dark', 'paused');
	await h.open('newsprint');
	assert.equal(h.theme, 'newsprint');
	assert.deepEqual(h.readSettings().extensionPreferences.moods, { auto: false }, 'a fixed mood turns Auto off');

	const fresh = harness({ hour: 22, current: 'ocean-depths', settings: { extensionPreferences: { moods: { auto: true } } } });
	fresh.events.get('session_start')({}, fresh.ctx);
	assert.deepEqual(fresh.applied, ['green-phosphor'], 'session start applies the current slot');
});

test('/mood arguments, completions and missing themes', async () => {
	const h = harness();
	await h.open('neon');
	assert.match(h.notices.at(-1)[0], /Unknown mood "neon"/);
	assert.deepEqual(h.commands.get('mood').getArgumentCompletions('a').map(i => i.value), ['auto', 'amber-terminal']);
	h.ctx.ui.getTheme = () => undefined;
	await h.open();
	assert.match(h.notices.at(-1)[0], /No mood themes are installed/);
	await h.open('amber-terminal');
	assert.match(h.notices.at(-1)[0], /not installed/);
	assert.deepEqual(h.applied, []);
});

test('mood panel stays inside the terminal at every size', () => {
	const themes = new Map(MOOD_NAMES.map(n => [n, loadMood(n)]));
	for (const rows of [8, 12, 30, 60]) for (const width of [1, 20, 40, 67, 68, 104, 200]) {
		const host = { terminal: { rows, columns: width }, requestRender() {} };
		const panel = moods.createMoodPanel(host, getThemeByName('dark'), keys, () => {}, { themes, now: at(12), auto: false });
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
	for (const [label, downs] of [['auto', 0], ['amber-terminal', 2]]) for (const width of WIDTHS) {
		const host = { terminal: { rows: 30, columns: width }, requestRender() {} };
		const panel = moods.createMoodPanel(host, getThemeByName('dark'), keys, () => {}, { themes, now: at(10), auto: true, current: 'ocean-depths' });
		for (let i = 0; i < downs; i++) panel.handleInput('\x1b[B');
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
	const ember = loadMood('amber-terminal');
	assert.notEqual(models.renderModelCard(ember, measure, data)[0], card[0], 'repaints per theme');
});
