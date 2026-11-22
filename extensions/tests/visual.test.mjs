// Visual snapshots (ANSI stripped) for shared panels at 60/120/180 columns, plus ornament units.
// Update snapshots: UPDATE_SNAPSHOTS=1 node --test tests/visual.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fixtures, renderFixture, strip, tui, ornament, getThemeByName, jiti } from './visual-fixtures.mjs';

const WIDTHS = [60, 120, 180];
const dir = new URL('./__snapshots__/', import.meta.url);
export function matchSnapshot(name, text) {
	const file = new URL(`${name}.txt`, dir);
	if (process.env.UPDATE_SNAPSHOTS || !existsSync(file)) { mkdirSync(dir, { recursive: true }); writeFileSync(file, text); return; }
	assert.equal(text, readFileSync(file, 'utf8'), `snapshot ${name} changed; rerun with UPDATE_SNAPSHOTS=1 if intended`);
}

for (const name of Object.keys(fixtures)) test(`snapshot: ${name}`, async () => {
	const parts = [];
	for (const width of WIDTHS) {
		const lines = await renderFixture(name, { width, rows: 30 });
		for (const line of lines) assert.ok(tui.visibleWidth(line) <= width, `${name}@${width} overflows`);
		parts.push(`=== ${name} @ ${width} ===`, ...lines.map(l => strip(l).trimEnd()));
	}
	matchSnapshot(name, parts.join('\n') + '\n');
});

test('ornament: stepped xterm-256 bands, gradient runs, faint survives resets', () => {
	const dark = getThemeByName('dark'), p = ornament.palette(dark);
	const steps = ornament.bands(p.accent, p.success, 6);
	assert.equal(steps.length, 6);
	for (const i of steps) assert.ok(Number.isInteger(i) && i >= 16 && i <= 255);
	assert.ok(new Set(steps).size >= 4, `at least 4 distinct bands: ${steps}`);
	assert.equal(ornament.xterm256({ kind: 'rgb', r: 255, g: 0, b: 0 }), 196);
	assert.equal(ornament.xterm256({ kind: 'rgb', r: 128, g: 128, b: 128 }), 244);
	const g = ornament.gradient('██████', [1, 2, 3]);
	assert.equal(strip(g), '██████');
	assert.equal(g.match(/38;5;/g).length, 3);
	assert.equal(ornament.faint('a\x1b[0mb'), '\x1b[2ma\x1b[0m\x1b[2mb\x1b[22m');
	assert.deepEqual(ornament.borderBands({ fg: (_c, s) => s }), []);
	assert.equal(ornament.cached(dark, 'k', () => 1), 1);
	assert.equal(ornament.cached(dark, 'k', () => 2), 1);
});

test('ornament: motion is a bounded burst that stops itself and is off in tests', async () => {
	assert.equal(ornament.motionEnabled(), false);
	const key = Symbol.for('pi.ornament.motion');
	globalThis[key] = true;
	try {
		let renders = 0, finished = false;
		const motion = ornament.createMotion(() => renders++, { duration: 500, fps: 120 });
		motion.start(() => { finished = true; });
		assert.equal(motion.active, true);
		await new Promise(r => setTimeout(r, 260));
		assert.equal(motion.active, false, 'duration capped at 200 ms');
		assert.equal(finished, true); assert.equal(motion.progress, 1);
		assert.ok(renders >= 2 && renders <= 9, `≤ 30 fps (${renders} renders)`);
	} finally { globalThis[key] = false; }
});

test('panel: gradient frame, notched tab, centre unfold on open and collapse on dismiss', async () => {
	const panel = await jiti.import('../shared/panel.ts');
	const theme = getThemeByName('dark');
	const chrome = panel.panelChrome(theme, 80, 30);
	assert.ok((chrome.border(true).match(/38;5;/g) ?? []).length >= 4, 'stepped top border');
	assert.match(strip(chrome.border(true, 'Title')), /^╭──┤ Title ├─+╮$/);
	assert.equal(tui.visibleWidth(chrome.border(true, 'Title')), 80);
	assert.equal(strip(panel.panelChrome(theme, 40, 30).border(true, 'Title')), '╭' + '─'.repeat(38) + '╮', 'no tab when narrow');
	const key = Symbol.for('pi.ornament.motion');
	globalThis[key] = true;
	try {
		const host = { terminal: { rows: 20, columns: 60 }, requestRender() {} };
		const body = { render: () => Array.from({ length: 16 }, (_, i) => `row ${i}`), handleInput(d) { this.got = d; } };
		const screen = panel.panelScreen(body, () => host);
		const opening = screen.render(60).map(l => l.trim()).filter(Boolean);
		assert.ok(opening.length < 16, 'first frame is partly unfolded');
		assert.equal(opening[0], 'row 0'); assert.equal(opening.at(-1), 'row 15');
		screen.handleInput('x'); assert.equal(body.got, 'x', 'input works while opening');
		await new Promise(r => setTimeout(r, 220));
		assert.equal(screen.render(60).filter(l => l.trim()).length, 16);
		let closed = 0;
		panel.panelDismiss(() => closed++);
		screen.handleInput('y'); assert.equal(body.got, 'x', 'input ignored while collapsing');
		assert.equal(closed, 0);
		await new Promise(r => setTimeout(r, 220));
		assert.equal(closed, 1);
		screen.dispose();
		panel.panelDismiss(() => closed++); assert.equal(closed, 2, 'no open screen → immediate');
	} finally { globalThis[key] = false; }
});
