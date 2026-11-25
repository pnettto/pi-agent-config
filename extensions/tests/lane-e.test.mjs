// Lane E: /ctx treemap, which-key, /pulse and the splash header.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jiti, keys, tui, strip, getThemeByName } from './visual-fixtures.mjs';
import { ctxModel, pulseData, NOW } from './visual-lane-e-fixtures.mjs';

const ctx = await jiti.import('../ctx.ts');
const whichKey = await jiti.import('../which-key.ts');
const pulse = await jiti.import('../pulse.ts');
const splash = await jiti.import('../splash.ts');
const theme = getThemeByName('dark');
const host = (rows = 30, columns = 120) => ({ terminal: { rows, columns }, requestRender() {} });

test('ctx: messages are grouped into system / tool results / files / chat', () => {
	const model = ctxModel();
	const by = Object.fromEntries(model.groups.map(g => [g.id, g]));
	assert.deepEqual(by.files.items.map(i => i.label), ['src/loader.ts', 'src/parser.ts']);
	assert.deepEqual(by.tools.items.map(i => i.label), ['bash: npm test', 'grep: loadSession']);
	assert.ok(by.system.items.some(i => i.label === '<project_context>'));
	assert.ok(by.system.items.some(i => i.label === 'tool schema: bash'));
	assert.ok(by.chat.items.some(i => i.label === 'compaction summary'));
	const image = by.chat.items.find(i => i.label.startsWith('you: Looks good'));
	assert.equal(image.tokens, ctx.tokens('Looks good, go ahead.'.length) + ctx.IMAGE_TOKENS);
	assert.equal(model.total, model.items.reduce((n, i) => n + i.tokens, 0));
	for (const g of model.groups) for (let i = 1; i < g.items.length; i++) assert.ok(g.items[i - 1].tokens >= g.items[i].tokens, 'sorted biggest first');
	assert.equal(ctx.tokens(9), 3, 'chars ÷ 4, rounded up');
});

test('ctx: allocation fills exactly, honours minimums and drops what cannot fit', () => {
	assert.deepEqual(ctx.allocate([10, 0, 30], 8, 1), [2, 0, 6]);
	assert.equal(ctx.allocate([5, 3, 1, 1], 20, 3).reduce((a, b) => a + b, 0), 20);
	assert.deepEqual(ctx.allocate([9, 1, 1], 2, 1), [1, 1, 0]);
	assert.deepEqual(ctx.allocate([0, 0], 5), [0, 0]);
	assert.deepEqual(ctx.systemSections('Intro\n<a>\nx\n</a>\nOutro').map(s => s.name), ['preamble', '<a>', 'prompt text']);
});

test('ctx: keys move between groups/items, b jumps to the biggest, Enter previews, Esc backs out then closes', () => {
	const model = ctxModel(), view = ctx.initialView(model);
	const biggest = model.items.reduce((a, b) => b.tokens > a.tokens ? b : a);
	assert.equal(model.groups[view.group].items[view.item], biggest, 'opens on the biggest item');
	ctx.moveView(model, view, 'right', ''); assert.equal(model.groups[view.group].id, 'chat');
	ctx.moveView(model, view, 'down', ''); assert.equal(view.item, 1);
	ctx.moveView(model, view, undefined, 'b'); assert.equal(model.groups[view.group].items[view.item], biggest);
	assert.equal(ctx.moveView(model, view, 'confirm', ''), 'render'); assert.equal(view.preview, true);
	const lines = ctx.renderCtx(theme, model, view, 120, 30, null);
	assert.ok(lines.some(l => strip(l).includes('export function load()')), 'preview shows the item text');
	assert.equal(ctx.moveView(model, view, 'cancel', ''), 'render'); assert.equal(view.preview, false);
	assert.equal(ctx.moveView(model, view, 'cancel', ''), 'close');
});

test('ctx: treemap fits every width and highlights the selection', () => {
	const model = ctxModel(), view = ctx.initialView(model);
	for (const width of [40, 60, 120, 180]) {
		const lines = ctx.renderCtx(theme, model, view, width, 30, { tokens: 1000, contextWindow: 200000 });
		assert.equal(lines.length, 26);
		for (const line of lines) assert.ok(tui.visibleWidth(line) <= width, `width ${width}`);
	}
	const lines = ctx.renderCtx(theme, model, view, 120, 30, null).map(strip);
	assert.ok(lines.some(l => l.includes('›src/loader.ts')));
	assert.ok(!lines.join('\n').includes('\x1b'), 'no stray escapes');
	const empty = ctx.buildModel([], '');
	assert.ok(ctx.renderCtx(theme, empty, ctx.initialView(empty), 80, 20, null).some(l => strip(l).includes('Context is empty')));
});

test('ctx: /ctx opens a full-screen panel from the session projection', async () => {
	const commands = new Map();
	ctx.default({ registerCommand: (n, c) => commands.set(n, c), getActiveTools: () => ['read'], getAllTools: () => [{ name: 'read', description: 'Read', parameters: {} }, { name: 'off', description: 'x'.repeat(999) }] });
	let component, closed = false;
	await commands.get('ctx').handler('', { mode: 'tui', getSystemPrompt: () => 'You are helpful.', getContextUsage: () => ({ tokens: 900, contextWindow: 1000, percent: 90 }),
		sessionManager: { buildSessionProjection: () => ({ messages: [{ role: 'user', content: 'hello there' }] }) },
		ui: { notify() {}, custom: async (factory, options) => { assert.equal(options.overlay, true); component = factory(host(), theme, keys, () => { closed = true; }); } } });
	const text = component.render(120).map(strip).join('\n');
	assert.match(text, /reported 900 \/ 1k \(90%\)/);
	assert.match(text, /tool schema: read/);
	assert.doesNotMatch(text, /tool schema: off/, 'inactive tools are not in context');
	component.handleInput('\x1b'); assert.equal(closed, true);
});

test('which-key: only registered commands, grid fits, the next key runs the command', async () => {
	assert.deepEqual(whichKey.bindings(['m', 'nope', 'explorer']).map(b => b.key), ['e', 'm']);
	const keysSeen = new Set(whichKey.CATALOG.map(c => c.key));
	assert.equal(keysSeen.size, whichKey.CATALOG.length, 'unique keys');
	const all = whichKey.bindings(whichKey.CATALOG.map(c => c.command));
	for (const max of [30, 60, 96]) {
		const w = whichKey.gridWidth(all, max);
		for (const line of whichKey.renderGrid(theme, all, w)) assert.ok(tui.visibleWidth(line) <= w);
	}
	const run = async (key, registered = ['explorer', 'm']) => {
		let shortcut, sent = []; const leaders = [];
		whichKey.default({ registerShortcut: (k, s) => { leaders.push(k); shortcut ??= s; },
			getCommands: () => [...registered.map(name => ({ name, source: 'extension' })), { name: 'review', source: 'prompt' }],
			sendUserMessage: async (text, options) => sent.push([text, options]) });
		await shortcut.handler({ mode: 'tui', ui: { custom: (factory, options) => new Promise(resolve => {
			assert.equal(options.overlay, true);
			const c = factory(host(), theme, keys, resolve);
			assert.ok(c.render(60).length > 3);
			c.handleInput(key);
		}) } });
		assert.deepEqual(leaders, ['ctrl++', 'ctrl+shift+=']);
		return sent;
	};
	assert.deepEqual(await run('e'), [['/explorer', { expandPromptTemplates: true }]]);
	assert.deepEqual(await run('\x1b'), [], 'Esc cancels');
	assert.deepEqual(await run('z'), [], 'unbound key closes without running');
	assert.deepEqual(await run('g'), [], 'unregistered command is not offered');
	assert.deepEqual(await run('\x1b[43;5u'), [], 'leader again closes');
});

test('pulse: active time ignores idle gaps; regex scan matches entries, models never leak from text', () => {
	const t0 = new Date(2026, 0, 5, 10).getTime();
	const days = pulse.accumulate([[t0, 0, true], [t0 + 60_000, 0.5, true, 'anthropic/claude-opus-5-5'],
		[t0 + 60_000 + pulse.IDLE_MS + 1, 0.25, false, 'openai/gpt-6.2-sol · high']]);
	assert.deepEqual(days[pulse.dayKey(t0)], { ms: 60_000, cost: 0.75, msgs: 2,
		models: { 'anthropic/claude-opus-5-5': { cost: 0.5, msgs: 1 }, 'openai/gpt-6.2-sol': { cost: 0.25, msgs: 0 } } });
	assert.equal(pulse.modelKey('anthropic/x · max'), 'anthropic/x', 'thinking level is not part of the model key');
	const jsonl = [
		JSON.stringify({ type: 'session', version: 3, id: 'x', timestamp: new Date(t0).toISOString(), cwd: '/p' }),
		JSON.stringify({ type: 'message', id: 'a', parentId: null, timestamp: new Date(t0 + 1000).toISOString(), message: { role: 'user', content: 'say "cost":{"total":99} and "model":"fake/model"', timestamp: 1 } }),
		JSON.stringify({ type: 'message', id: 'b', parentId: 'a', timestamp: new Date(t0 + 2000).toISOString(), message: { role: 'assistant', model: 'anthropic/claude-opus-5-5', usage: { cost: { input: 0.1, output: 0.2, total: 0.3 } }, timestamp: 2 } }),
	].join('\n');
	const pts = [...pulse.textPoints(jsonl)];
	assert.deepEqual(pts.map(p => p[1]), [0, 0, 0.3], 'escaped text never counts as cost');
	assert.deepEqual(pts.map(p => p[2]), [false, true, true]);
	assert.deepEqual(pts.map(p => p[3]), [undefined, undefined, 'anthropic/claude-opus-5-5'], 'escaped text never counts as a model');
	const live = [...pulse.entryPoints([{ type: 'message', timestamp: new Date(t0).toISOString(), message: { model: 'openai/gpt-6.2-sol', usage: { cost: { total: 1 } } } }])];
	assert.deepEqual(live, [[t0, 1, true, 'openai/gpt-6.2-sol']]);
});

test('pulse: index refresh is incremental, prunes deleted sessions and keeps the live session current', async () => {
	const root = mkdtempSync(join(tmpdir(), 'pulse-')), proj = join(root, '--p--');
	mkdirSync(proj);
	const now = Date.now(), ts = new Date(now - 60_000).toISOString();
	const line = (cost, model = 'anthropic/claude-opus-5-5') => JSON.stringify({ type: 'message', id: 'a', parentId: null, timestamp: ts, message: { role: 'assistant', model, usage: { cost: { total: cost } } } });
	writeFileSync(join(proj, '1.jsonl'), line(1)); writeFileSync(join(proj, '2.jsonl'), line(2, 'openai/gpt-6.2-sol'));
	const old = join(proj, '0.jsonl'); writeFileSync(old, line(5));
	utimesSync(old, new Date(now - 500 * 86400000), new Date(now - 500 * 86400000));
	const index = pulse.emptyIndex();
	let reads = 0;
	await pulse.refreshIndex(index, pulse.sessionsRoot(proj), { onProgress: () => reads++ });
	assert.equal(reads, 2, 'files older than the horizon are skipped');
	assert.equal(pulse.sessionsRoot(proj), root);
	reads = 0;
	await pulse.refreshIndex(index, root, { onProgress: () => reads++ });
	assert.equal(reads, 0, 'unchanged files are not re-read');
	rmSync(join(proj, '2.jsonl'));
	await pulse.refreshIndex(index, root);
	assert.deepEqual(Object.keys(index.files), [join(proj, '1.jsonl')]);
	const today = pulse.dayKey(now - 60_000);
	assert.equal(index.files[join(proj, '1.jsonl')].days[today].models['anthropic/claude-opus-5-5'].cost, 1, 'the index keeps the per-model breakdown');
	const data = pulse.aggregate(index, '/p', { file: join(proj, '1.jsonl'), days: { [today]: { ms: 5, cost: 7, msgs: 1, models: { 'openai/gpt-6.2-sol': { cost: 7, msgs: 1 } } } } });
	assert.deepEqual(data.sessions[today], { sessions: 1, ms: 5, cost: 7 }, 'live session replaces its stale index entry');
	assert.deepEqual(data.models, { 'openai/gpt-6.2-sol': { cost: 7, msgs: 1 } }, 'model totals fold over every indexed day');
	const file = join(root, 'index.json');
	await pulse.saveIndex(file, index);
	assert.deepEqual(await pulse.loadIndex(file), index);
	assert.equal(await pulse.loadIndex(join(root, 'missing.json')), undefined);
	writeFileSync(file, JSON.stringify({ ...index, version: 1 }));
	assert.equal(await pulse.loadIndex(file), undefined, 'a pre-model index is discarded so it rebuilds');
});

test('pulse: per-model cost bars rank by cost, roll up the tail and show every model when expanded', () => {
	const models = pulseData().models;
	const bars = pulse.modelBars(theme, models, 120);
	assert.match(strip(bars[0]), /^Models · \$784\.8 · 7 models$/);
	assert.equal(bars.length, 6, 'header + four models + one Other rollup');
	const names = bars.slice(1).map(l => strip(l).trim().split(/\s{2,}| █| ░/)[0]);
	assert.deepEqual(names, ['anthropic/claude-opus-5-5', 'openai/gpt-6.2-sol', 'anthropic/claude-sonnet-5-5', 'openai/gpt-6.2-astra', 'Other · 3']);
	assert.match(strip(bars.at(-1)), /\$35\.7 · 22$/, 'the tail is summed, not dropped');
	assert.equal(pulse.modelBars(theme, models, 120, Infinity).length, 8, 'm shows every model, no rollup');
	for (const width of [40, 60, 120, 180]) for (const rows of [3, 6, Infinity]) for (const l of pulse.modelBars(theme, models, width, rows)) {
		assert.ok(tui.visibleWidth(l) <= width, `${width} cols / ${rows} rows`);
	}
	assert.match(strip(pulse.modelBars(theme, { 'local/model': { cost: 0, msgs: 3 } }, 120)[1]), /\$0\.00 · 3$/, 'usage without cost still appears');
	assert.deepEqual(pulse.modelBars(theme, {}, 80).map(strip), ['Models · $0.00 · 0 models', 'no per-model usage indexed yet']);
});

test('pulse: streaks, heatmap and panel fit; opening never scans sessions', async () => {
	const data = pulseData();
	assert.deepEqual(pulse.streaks(data, NOW), { current: 9, best: pulse.streaks(data, NOW).best });
	assert.ok(pulse.streaks(data, NOW).best >= 9);
	assert.equal(pulse.streaks({ sessions: {}, commits: { [pulse.dayKey(NOW - 86400000)]: 1 } }, NOW).current, 1, 'today not yet active keeps yesterday’s streak');
	const map = pulse.heatmap(theme, data, 'sessions', 60, NOW);
	assert.equal(map.length, 8);
	for (const width of [40, 60, 120, 180]) for (const l of pulse.renderPulse(theme, data, { metric: 0, status: 's' }, width, 30, NOW)) assert.ok(tui.visibleWidth(l) <= width);
	for (const width of [40, 60, 120, 180]) for (const l of pulse.renderPulse(theme, data, { metric: 0, status: 's', models: true }, width, 30, NOW)) assert.ok(tui.visibleWidth(l) <= width);

	const agentDir = mkdtempSync(join(tmpdir(), 'pulse-agent-'));
	process.env.PI_CODING_AGENT_DIR = agentDir;
	const commands = new Map();
	pulse.default({ registerCommand: (n, c) => commands.set(n, c), on() {}, exec: async () => ({ code: 1, stdout: '' }) });
	const live = { type: 'message', timestamp: new Date(NOW - 60_000).toISOString(), message: { role: 'assistant', model: 'anthropic/claude-opus-5-5', usage: { cost: { total: 0.5 } } } };
	let component, scanned = false;
	await commands.get('pulse').handler('', { mode: 'tui', cwd: '/p', sessionManager: {
		getSessionFile: () => undefined, getEntries: () => [live], getSessionDir: () => { scanned = true; return join(agentDir, 'none'); } },
		ui: { notify() {}, custom: async factory => { component = factory(host(40), theme, keys, () => {}); } } });
	const first = component.render(120).map(strip).join('\n');
	assert.match(first, /Pulse/);
	assert.match(first, /Models · \$0\.50 · 1 model/, 'the live session feeds the model section');
	assert.match(first, /claude-opus-5-5/, 'the provider prefix is dropped when the column is narrow');
	assert.match(first, /Last 7 days/, 'the 7-day bars survive the model section');
	assert.equal(scanned, false, 'first frame does not touch session files');
	component.handleInput('m'); // expanding models must still fit the terminal
	for (const l of component.render(120)) assert.ok(tui.visibleWidth(l) <= 120);
	await new Promise(r => setTimeout(r, 100));
	assert.ok(existsSync(join(agentDir, 'pulse-index.json')), 'missing index is built in the background');
	delete process.env.PI_CODING_AGENT_DIR;
});

test('splash: logo + card fit, last session found, any key dismisses (mouse does not)', async () => {
	const info = { project: 'proj', branch: 'main', model: 'a/b', vm: 'Gondolin VM', last: null, keys: whichKey.splashKeys(['explorer', 'ctx']) };
	for (const width of [20, 50, 80, 180]) for (const l of splash.renderSplash(theme, info, width)) assert.ok(tui.visibleWidth(l) <= width);
	assert.match(splash.renderSplash(theme, { project: 'p', keys: [] }, 100).map(strip).join('\n'), /model +…/, 'loading placeholders');

	const dir = mkdtempSync(join(tmpdir(), 'splash-'));
	const entry = (o) => JSON.stringify(o);
	writeFileSync(join(dir, '2026-01-01_a.jsonl'), entry({ type: 'message', message: { role: 'user', content: 'old one' } }));
	writeFileSync(join(dir, '2026-02-01_b.jsonl'), [entry({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'newer prompt' }] } }), entry({ type: 'session_info', name: 'Named session' })].join('\n'));
	writeFileSync(join(dir, '2026-03-01_c.jsonl'), '');
	assert.equal((await splash.lastSession(dir, join(dir, '2026-03-01_c.jsonl'))).title, 'Named session');
	assert.equal(await splash.lastSession(join(dir, 'missing')), null);
	assert.equal(splash.ago(Date.now() - 3 * 3600_000), '3h ago');

	const handlers = new Map();
	splash.default({ on: (e, h) => handlers.set(e, h), getCommands: () => [{ name: 'explorer', source: 'extension' }], getThinkingLevel: () => 'high',
		exec: async () => ({ code: 0, stdout: 'feature\n' }) });
	let header, input;
	const h = host();
	await handlers.get('session_start')({ reason: 'startup' }, { mode: 'tui', cwd: '/x/proj', model: { provider: 'p', id: 'm' },
		sessionManager: { getSessionDir: () => dir, getSessionFile: () => undefined },
		ui: { setHeader: f => { header = f(h, theme); }, onTerminalInput: fn => { input = fn; return () => { input = undefined; }; } } });
	await new Promise(r => setTimeout(r, 50));
	const text = header.render(100).map(strip).join('\n');
	assert.match(text, /proj  ⎇ feature/); assert.match(text, /p\/m · high/); assert.match(text, /Named session/);
	assert.match(text, /██████╗/);
	assert.equal(input('\x1b[<35;10;5M'), undefined); assert.ok(header.render(100).length > 0, 'mouse move keeps the splash');
	input('a');
	assert.deepEqual(header.render(100), [], 'a key dismisses');
	assert.equal(input, undefined, 'stops listening');
	let set = false;
	await handlers.get('session_start')({ reason: 'reload' }, { mode: 'tui', ui: { setHeader: () => { set = true; } } });
	assert.equal(set, false, 'not shown on reload');
});
