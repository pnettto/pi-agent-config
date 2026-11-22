// #16 (safe part): retro hidden-thinking label, plus the ornament cache keyed on theme.colors.
import test from 'node:test';
import assert from 'node:assert/strict';
import { jiti, strip, getThemeByName, ornament } from './visual-fixtures.mjs';

const mod = await jiti.import('../thinking-label.ts');

function harness(theme, hasUI = true) {
	const events = new Map(), labels = [];
	const pi = { on: (name, fn) => events.set(name, fn) };
	mod.default(pi);
	const ctx = { hasUI, ui: { get theme() { return theme.current; }, setHiddenThinkingLabel: label => labels.push(label) } };
	return { fire: name => events.get(name)({}, ctx), labels };
}

test('thinking label: stepped gradient over the plain label', () => {
	const label = mod.thinkingLabel(getThemeByName('dark'));
	assert.equal(strip(label), mod.LABEL);
	assert.ok(new Set(label.match(/38;5;\d+/g)).size >= 3, 'at least 3 distinct bands');
	assert.equal(mod.thinkingLabel(undefined), mod.LABEL);
});

test('thinking label: applied on session start, repainted only when the theme changes', () => {
	const theme = { current: getThemeByName('dark') };
	const h = harness(theme);
	h.fire('session_start');
	h.fire('turn_start');
	assert.equal(h.labels.length, 1);
	theme.current = getThemeByName('light');
	h.fire('turn_start');
	assert.equal(h.labels.length, 2);
	assert.notEqual(h.labels[0], h.labels[1]);
});

test('thinking label: no UI, no call', () => {
	const h = harness({ current: getThemeByName('dark') }, false);
	h.fire('session_start');
	assert.equal(h.labels.length, 0);
});

test('ornament cache follows theme.colors, so a stable theme Proxy still repaints', () => {
	let target = getThemeByName('dark');
	const proxy = new Proxy({}, { get: (_t, key) => { const v = target[key]; return typeof v === 'function' ? v.bind(target) : v; } });
	const dark = ornament.borderBands(proxy);
	target = getThemeByName('light');
	assert.notDeepEqual(ornament.borderBands(proxy), dark);
});
