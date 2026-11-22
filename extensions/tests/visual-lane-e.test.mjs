// Lane E snapshots (ANSI stripped) at 60/120/180 columns: ctx, which-key, pulse, splash.
// Update: UPDATE_SNAPSHOTS=1 node --test tests/visual-lane-e.test.mjs
import test from 'node:test';
import { strip, tui } from './visual-fixtures.mjs';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fixtures, renderLaneE } from './visual-lane-e-fixtures.mjs';
import assert from 'node:assert/strict';

const dir = new URL('./__snapshots__/', import.meta.url);
function matchSnapshot(name, text) { // same rules as visual.test.mjs (not imported: that would rerun its tests)
	const file = new URL(`${name}.txt`, dir);
	if (process.env.UPDATE_SNAPSHOTS || !existsSync(file)) { mkdirSync(dir, { recursive: true }); writeFileSync(file, text); return; }
	assert.equal(text, readFileSync(file, 'utf8'), `snapshot ${name} changed; rerun with UPDATE_SNAPSHOTS=1 if intended`);
}

for (const name of Object.keys(fixtures)) test(`snapshot: ${name}`, async () => {
	const parts = [];
	for (const width of [60, 120, 180]) {
		const lines = await renderLaneE(name, { width, rows: 30 });
		for (const line of lines) assert.ok(tui.visibleWidth(line) <= width, `${name}@${width} overflows`);
		parts.push(`=== ${name} @ ${width} ===`, ...lines.map(l => strip(l).trimEnd()));
	}
	matchSnapshot(name, parts.join('\n') + '\n');
});
