// Lane B visual snapshots (file explorer: tree guides, breadcrumb ribbon, half-block image) at 60/120/180.
// Update: UPDATE_SNAPSHOTS=1 node --test tests/visual-lane-b.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { getThemeByName, strip, tui } from './visual-fixtures.mjs';
import { laneBFixtures } from './visual-lane-b-fixtures.mjs';

const dir = new URL('./__snapshots__/', import.meta.url);
const matchSnapshot = (name, text) => {
	const file = new URL(`${name}.txt`, dir);
	if (process.env.UPDATE_SNAPSHOTS || !existsSync(file)) { mkdirSync(dir, { recursive: true }); writeFileSync(file, text); return; }
	assert.equal(text, readFileSync(file, 'utf8'), `snapshot ${name} changed; rerun with UPDATE_SNAPSHOTS=1 if intended`);
};

for (const name of Object.keys(laneBFixtures)) test(`snapshot: ${name}`, async () => {
	globalThis[Symbol.for('pi.ornament.motion')] = false;
	const parts = [];
	for (const width of [60, 120, 180]) {
		const host = { terminal: { rows: 30, columns: width }, requestRender() {} };
		const component = await laneBFixtures[name](host, getThemeByName('dark'));
		const lines = component.render(width);
		component.dispose?.();
		for (const line of lines) assert.ok(tui.visibleWidth(line) <= width, `${name}@${width} overflows`);
		parts.push(`=== ${name} @ ${width} ===`, ...lines.map(l => strip(l).trimEnd()));
	}
	matchSnapshot(name, parts.join('\n') + '\n');
});
