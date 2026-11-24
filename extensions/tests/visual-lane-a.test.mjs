// Lane A (git & timeline): /tool-calls session timeline (#17) and the git diff minimap (#6).
// Update snapshots: UPDATE_SNAPSHOTS=1 node --test tests/visual-lane-a.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { getThemeByName, jiti, keys, strip, tui } from './visual-fixtures.mjs';

// Same helper as visual.test.mjs (importing it would re-run those tests here).
const dir = new URL('./__snapshots__/', import.meta.url);
function matchSnapshot(name, text) {
	const file = new URL(`${name}.txt`, dir);
	if (process.env.UPDATE_SNAPSHOTS || !existsSync(file)) { mkdirSync(dir, { recursive: true }); writeFileSync(file, text); return; }
	assert.equal(text, readFileSync(file, 'utf8'), `snapshot ${name} changed; rerun with UPDATE_SNAPSHOTS=1 if intended`);
}

const WIDTHS = [60, 120, 180];
const LEFT = '\x1b[D', RIGHT = '\x1b[C', ESC = '\x1b';

// ---------- /tool-calls timeline ----------

function session() {
	const branch = [];
	const user = text => branch.push({ type: 'message', message: { role: 'user', content: text } });
	const step = (text, calls = []) => branch.push({ type: 'message', message: { role: 'assistant', model: 'mock-model',
		usage: { input: 1200, output: 80, cacheRead: 0, cost: { total: 0.0042 } },
		content: [...(text ? [{ type: 'text', text }] : []), ...calls.map(([id, name, args]) => ({ type: 'toolCall', id, name, arguments: args }))] } });
	const result = (id, text, isError = false) => branch.push({ type: 'message', message: { role: 'toolResult', toolCallId: id, isError, content: [{ type: 'text', text }] } });
	user('Why is the build red?');
	step('Let me look.', [['a', 'read', { path: 'package.json' }], ['b', 'bash', { command: 'npm test' }]]);
	result('a', '{ "name": "demo" }'); result('b', '1 failing', true);
	step('', [['c', 'read', { path: 'src/index.ts' }]]); result('c', 'export {}');
	step('The test imports a missing file.');
	user('Fix it');
	step('', [['d', 'edit', { path: 'src/index.ts' }]]); result('d', 'ok');
	step('', [['e', 'bash', { command: 'npm test' }]]);
	return branch;
}

async function openToolCalls(width = 120, rows = 30) {
	const { default: toolCalls } = await jiti.import('../tool-calls.ts');
	const commands = new Map();
	toolCalls({ registerCommand: (n, c) => commands.set(n, c), getAllTools: () => [{ name: 'read', description: 'Read files.' }, { name: 'bash', description: 'Run shell.' }] });
	const host = { terminal: { rows, columns: width }, requestRender() {} };
	let panel, closed = 0;
	await commands.get('tool-calls').handler('', { mode: 'tui', cwd: mkdtempSync(join(tmpdir(), 'pi-lane-a-')),
		sessionManager: { getBranch: session }, ui: { notify() {}, custom: async factory => { panel = factory(host, getThemeByName('dark'), keys, () => closed++); } } });
	return { panel, host, closed: () => closed, text: (w = width) => panel.render(w).map(strip).join('\n') };
}

test('snapshot: tool-calls timeline', async () => {
	const parts = [];
	for (const width of WIDTHS) {
		const h = await openToolCalls(width);
		h.panel.handleInput('t');
		h.panel.handleInput(LEFT); h.panel.handleInput(LEFT); // a tool call with a result
		const lines = h.panel.render(width);
		for (const line of lines) assert.ok(tui.visibleWidth(line) <= width, `timeline@${width} overflows`);
		parts.push(`=== tool-calls-timeline @ ${width} ===`, ...lines.map(l => strip(l).trimEnd()));
	}
	matchSnapshot('tool-calls-timeline', parts.join('\n') + '\n');
});

test('timeline: t toggles views, ←→ scrubs and the detail follows, list keys unchanged', async () => {
	const h = await openToolCalls(120, 40);
	assert.match(h.text(), /e errors · t timeline · x export/);
	h.panel.handleInput('t');
	const lanes = h.text().split('\n').filter(l => /│ (›| ) (you|model|tools) /.test(l));
	assert.equal(lanes.length, 3, 'three swimlanes');
	assert.match(h.text(), /2 turns · 12 events · 5 calls · 1 errors/);
	assert.match(h.text(), /12 \/ 12/); // starts at the newest event
	assert.match(h.text(), /bash · turn 2 · pending/);
	h.panel.handleInput(LEFT);
	assert.match(h.text(), /Model · turn 2 · mock-model/);
	assert.match(h.text(), /↑ 1200 in · ↓ 80 out · \$0\.0042/);
	assert.match(h.text(), /› model/);
	h.panel.handleInput('\x1b[1;2D'); // Shift+← 5
	assert.match(h.text(), /6 \/ 12/);
	h.panel.handleInput('e');
	assert.match(h.text(), /bash · turn 1 · error/);
	assert.match(h.text(), /1 failing/);
	h.panel.handleInput('[');
	assert.match(h.text(), /You · turn 1/); assert.match(h.text(), /Why is the build red\?/);
	h.panel.handleInput(']');
	assert.match(h.text(), /You · turn 2/); assert.match(h.text(), /Fix it/);
	h.panel.handleInput(ESC); // back to the list, not closed
	assert.equal(h.closed(), 0);
	assert.match(h.text(), /│ Tool calls\s+\/ search │/);
	h.panel.handleInput('t'); assert.match(h.text(), /You · turn 2/, 'cursor kept between toggles');
	h.panel.handleInput('t'); assert.match(h.text(), /│ Tool calls\s+\/ search │/);
	h.panel.handleInput('/'); h.panel.handleInput('t'); // typed into search, not a view switch
	assert.match(h.text(), /\/ > t/);
	assert.doesNotMatch(h.text(), /swimlane|› you|  you /);
	h.panel.handleInput(ESC); h.panel.handleInput('\x7f');
	h.panel.handleInput('t'); h.panel.handleInput('q');
	assert.equal(h.closed(), 1, 'q closes from the timeline');
});

test('timeline: clicking a lane jumps the cursor; narrow and short terminals fit', async () => {
	const h = await openToolCalls(120);
	h.panel.handleInput('t');
	const lines = h.panel.render(120).map(strip);
	const youRow = lines.findIndex(l => /│ +you /.test(l));
	const x = lines[youRow].indexOf('█'); // first user message
	h.panel.handleMouse({ type: 'click', button: 'left', x, y: youRow });
	assert.match(h.text(), /1 \/ 12/); assert.match(h.text(), /You · turn 1/);
	h.panel.handleMouse({ type: 'wheel', x: 10, y: 20, wheelDelta: 3 });
	for (const [width, rows] of [[40, 12], [60, 16], [200, 50]]) {
		h.host.terminal.rows = rows;
		const out = h.panel.render(width);
		assert.ok(out.length <= rows);
		for (const line of out) assert.ok(tui.visibleWidth(line) <= width);
	}
});

test('timeline: long sessions share columns and stay one row per lane', async () => {
	const { createTimeline } = await jiti.import('../tool-calls.ts');
	const events = Array.from({ length: 900 }, (_, i) => ({ lane: ['you', 'model', 'tools'][i % 3], turn: Math.floor(i / 3) + 1,
		call: i % 3 === 2 ? { id: `c${i}`, name: 'read', args: {}, turn: 1, result: 'ok', isError: i === 500 } : undefined }));
	const t = createTimeline({ terminal: { rows: 30 }, requestRender() {} }, getThemeByName('dark'), keys, events, { back() {}, close() {} });
	const lines = t.render(120).map(strip);
	assert.equal(lines.filter(l => /│ (›| ) (you|model|tools) /.test(l)).length, 3);
	assert.match(lines.join('\n'), /900 \/ 900/);
	t.handleInput('e'); assert.match(t.render(120).map(strip).join('\n'), /501 \/ 900/);
});

// ---------- git-changes minimap ----------

const gitSource = stripTypeScriptTypes(readFileSync(new URL('../git-changes.ts', import.meta.url), 'utf8'))
	.replace(/^import .*;\n/gm, '').replace('export default function gitChanges', 'function gitChanges');

test('minimap: hunk/add/del/mixed marks, viewport thumb and scrollbar jumps', () => {
	const { minimapMarks, minimapThumb, minimapJump, parseDiff, splitDiff } = vm.runInNewContext(gitSource + '\n({minimapMarks,minimapThumb,minimapJump,parseDiff,splitDiff});',
		{ replaceControlCharacters: s => s, fs, os, path });
	const lines = parseDiff('@@ -1,3 +1,3 @@\n ctx\n-old\n+new\n' + ' ctx\n'.repeat(20) + '@@ -40 +40 @@\n+only added\n' + ' ctx\n'.repeat(20) + '@@ -80 +80 @@\n-only deleted\n');
	const rows = lines.map((line, source) => ({ line, source }));
	const marks = minimapMarks(rows, rows.length); // 1:1
	assert.equal(marks[0], 1); assert.equal(marks[2], 3); assert.equal(marks[3], 2); assert.equal(marks[5], 0);
	const small = minimapMarks(rows, 5);
	assert.equal(small.length, 5); assert.equal(small[0], 4, 'add + del in one bucket = mixed');
	assert.ok(small.includes(2) && small.includes(3));
	const split = minimapMarks(splitDiff(lines), 4);
	assert.equal(split[0], 4, 'side-by-side rows keep both sides');
	assert.deepEqual(minimapMarks(rows, 200).length, 200, 'short diffs stretch');
	assert.deepEqual([...minimapMarks([], 3)], [0, 0, 0]);
	assert.deepEqual([...minimapThumb(10, 0, 20)], [0, 19], 'whole diff visible');
	assert.deepEqual([...minimapThumb(100, 0, 10)], [0, 0]);
	assert.deepEqual([...minimapThumb(100, 90, 10)], [9, 9]);
	assert.deepEqual([...minimapThumb(100, 45, 10)], [4, 5]);
	assert.equal(minimapJump(100, 0, 10), 0);
	assert.equal(minimapJump(100, 9, 10), 90);
	assert.equal(minimapJump(100, 5, 10), 50);
	assert.equal(minimapJump(100, 99, 10), 90, 'clamped');
	assert.equal(minimapJump(5, 3, 10), 0, 'nothing to scroll');
});

const sh = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' }).toString();
const until = async (check, ms = 4000) => {
	for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 20))) if (check()) return;
	assert.fail('timed out waiting for git');
};

async function openGit(t, width = 180) {
	const repo = mkdtempSync(join(tmpdir(), 'pi-lane-a-git-'));
	t.after(() => rmSync(repo, { recursive: true, force: true }));
	sh(repo, 'init', '-q', '-b', 'main');
	sh(repo, 'config', 'user.email', 'lane@a'); sh(repo, 'config', 'user.name', 'Lane A'); sh(repo, 'config', 'commit.gpgsign', 'false');
	const original = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`);
	writeFileSync(join(repo, 'b.txt'), original.join('\n') + '\n');
	sh(repo, 'add', '.'); sh(repo, 'commit', '-qm', 'init');
	const changed = [...original];
	changed[4] = 'line 5 edited'; changed.splice(150, 0, 'added a', 'added b'); changed.splice(280, 3);
	writeFileSync(join(repo, 'b.txt'), changed.join('\n') + '\n');
	const { default: gitChanges } = await jiti.import('../git-changes.ts');
	const commands = new Map();
	gitChanges({ getSettings: () => ({}), events: { on() {}, emit() {} }, registerShortcut() {}, registerCommand: (n, c) => commands.set(n, c), on() {} });
	const host = { terminal: { rows: 30, columns: width }, requestRender() {} };
	let comp;
	await commands.get('changes').handler('', { mode: 'tui', cwd: repo, ui: { notify() {}, getEditorText: () => '', pasteToEditor() {},
		custom: (factory, options) => { comp = factory(host, getThemeByName('dark'), keys, () => comp.dispose());
			options.overlayOptions().visible?.(width);
			options.onHandle({ isHidden: () => false, setHidden() {}, isFocused: () => true, focus() {}, unfocus() {} }); return Promise.resolve(); } } });
	t.after(() => comp.handleInput('\x07')); // ctrl+g closes and clears the refresh timer
	const text = () => comp.render(width).map(strip).join('\n');
	await until(() => /b\.txt/.test(text()));
	comp.handleInput('\x1b[B');
	await until(() => /line 5 edited/.test(text()));
	return { comp, text, width };
}

test('snapshot: git-changes minimap', async t => {
	const parts = [];
	for (const width of [120, 180]) {
		const h = await openGit(t, width);
		const lines = h.comp.render(width);
		for (const line of lines) assert.ok(tui.visibleWidth(line) <= width, `git@${width} overflows`);
		parts.push(`=== git-changes @ ${width} ===`, ...lines.map(l => strip(l).trimEnd()));
	}
	matchSnapshot('git-changes-minimap', parts.join('\n') + '\n');
});

test('minimap: drawn at the right edge, thumb follows scrolling, press/drag scrolls without stealing focus', async t => {
	const h = await openGit(t);
	const map = () => h.comp.render(h.width).map(strip).slice(4, 4 + 21).map(l => l.trimEnd().at(-3));
	assert.ok(map().every(ch => '│┃─━▐█'.includes(ch)), `minimap column: ${map().join('')}`);
	assert.ok(map().some(ch => ch === '▐' || ch === '█'), 'change ticks');
	assert.ok(map().filter(ch => ch === '┃' || ch === '━' || ch === '█').length >= 1, 'thumb');
	const raw = h.comp.render(h.width).join('\n');
	assert.match(raw, /\x1b\[48;5;\d+m/, 'thumb uses a stepped xterm-256 background');
	const before = h.text().match(/(\d+)–(\d+)\/(\d+)/);
	const lines = h.comp.render(h.width).map(strip);
	const mapCol = lines[4].trimEnd().length - 3; // screen column of the minimap (panel rows start at y=2)
	assert.deepEqual(h.comp.handleMouse({ type: 'press', button: 'left', x: mapCol, y: 2 + 20 }), { handled: true, capture: true });
	const after = h.text().match(/(\d+)–(\d+)\/(\d+)/);
	assert.ok(Number(after[1]) > Number(before[1]), `jumped down: ${before[0]} → ${after[0]}`);
	h.comp.handleMouse({ type: 'drag', button: 'left', x: mapCol - 30, y: 2 });
	assert.match(h.text(), /1–\d+\/\d+/, 'drag keeps scrolling even off the column');
	h.comp.handleMouse({ type: 'release', button: 'left', x: mapCol, y: 2 });
	h.comp.handleMouse({ type: 'drag', button: 'left', x: mapCol - 30, y: 20 });
	assert.match(h.text(), /1–\d+\/\d+/, 'released: no more scrubbing');
	assert.match(h.text(), /PREVIEW ·/, 'keyboard focus stays on the list');
	h.comp.handleInput('\x1b[C'); h.comp.handleInput(']'); h.comp.handleInput(']');
	assert.match(h.text(), /DIFF ·/);
	assert.doesNotMatch(h.text(), /\b1–\d+\/\d+/, 'hunk navigation moves the viewport');
});
