// Mock-data panels shared by visual.test.mjs (snapshots) and scripts/visual-preview.mjs.
// Resolves Pi from PI_NODE_MODULES, else ~/.pi/agent/install (same rules as the other tests).
import { readFileSync, mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const install = process.env.PI_TEST_INSTALL ?? join(homedir(), '.pi/agent/install');
export const root = process.env.PI_NODE_MODULES
	?? join(install, 'releases', readFileSync(join(install, 'current-version'), 'utf8').trim(), 'node_modules');
const require = createRequire(`${root}/jiti/package.json`);
const { createJiti } = require('jiti');
export const jiti = createJiti(import.meta.url, { moduleCache: false, interopDefault: false, alias: {
	'@earendil-works/pi-tui': `${root}/@earendil-works/pi-tui/dist/index.js`,
	'@earendil-works/pi-coding-agent': `${root}/@earendil-works/pi-coding-agent/dist/index.js`,
	'typebox': `${root}/typebox/build/index.mjs`,
} });
export const tui = await import(`${root}/@earendil-works/pi-tui/dist/index.js`);
const { getThemeByName } = await import(`${root}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const { initTheme } = await import(`${root}/@earendil-works/pi-coding-agent/dist/index.js`);
initTheme('dark', false);
export { getThemeByName };
export const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');
export const keys = { matches: (data, id) => tui.matchesKey(data, ({ 'tui.select.up': 'up', 'tui.select.down': 'down', 'tui.select.confirm': 'enter', 'tui.select.cancel': 'escape' })[id]) };

const panel = await jiti.import('../shared/panel.ts');
export const ornament = await jiti.import('../shared/ornament.ts');

// Each fixture: (host, theme) => Promise<component>. `host` = { terminal: { rows, columns }, requestRender }.
const capture = (run) => new Promise((resolve, reject) => { run(resolve).catch(reject); });
export const fixtures = {
	browser: async (host, theme) => panel.createBrowserPanel(host, theme, keys, () => {}, {
		title: 'Example', group: 'Items', items: () => ['alpha', 'beta 中文 🌿', 'gamma', 'delta'],
		searchText: x => x, label: x => x, status: () => 'mock data',
		details: x => [theme.bold(x), '', ...Array.from({ length: 30 }, (_, i) => `${x} detail line ${i + 1}`)],
	}),
	page: async (host, theme) => ({
		render(width) {
			const chrome = panel.panelChrome(theme, width, host.terminal.rows, host);
			const body = Array.from({ length: 40 }, (_, i) => `Conversation line ${i + 1}`);
			return panel.panelPage(chrome, theme.bold('Page · mock'), body, { offset: 0,
				bottom: [chrome.paint('status · streaming', 'muted'), chrome.paint('Enter send · Esc close', 'muted')] }).lines;
		},
		handleInput() {}, invalidate() {},
	}),
	'tool-calls': async (host, theme) => {
		const { default: toolCalls } = await jiti.import('../tool-calls.ts');
		const commands = new Map();
		toolCalls({ registerCommand: (n, c) => commands.set(n, c), getAllTools: () => [{ name: 'read', description: 'Read files.' }, { name: 'bash', description: 'Run shell.' }] });
		return capture(async resolve => commands.get('tool-calls').handler('', { mode: 'tui', cwd: mkdtempSync(join(tmpdir(), 'pi-visual-')),
			sessionManager: { getBranch: () => [
				{ type: 'message', message: { role: 'assistant', content: [
					{ type: 'toolCall', id: 'a', name: 'read', arguments: { path: 'README.md' } },
					{ type: 'toolCall', id: 'b', name: 'bash', arguments: { command: 'git status' } },
					{ type: 'toolCall', id: 'c', name: 'read', arguments: { path: 'missing.txt' } }] } },
				{ type: 'message', message: { role: 'toolResult', toolCallId: 'a', content: [{ type: 'text', text: '# Readme\nHello' }] } },
				{ type: 'message', message: { role: 'toolResult', toolCallId: 'c', isError: true, content: [{ type: 'text', text: 'ENOENT' }] } },
			] },
			ui: { notify() {}, custom: async factory => resolve(factory(host, theme, keys, () => {})) } }));
	},
	models: async (host, theme) => {
		const { registerModelPicker } = await jiti.import('../models.ts');
		const model = (id, provider = 'anthropic') => ({ id, provider, name: id.toUpperCase(), cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 200000, maxTokens: 32000, input: ['text'], reasoning: true });
		const active = model('claude-opus-5-5'), fast = model('gpt-6.2-sol', 'openai');
		const commands = new Map();
		registerModelPicker({ registerCommand: (n, c) => commands.set(n, c), on() {}, async setModel() { return true; },
			setThinkingLevel() {}, getThinkingLevel: () => 'low' }, join(mkdtempSync(join(tmpdir(), 'pi-visual-')), 'settings.json'));
		return capture(async resolve => { commands.get('m').handler('', { mode: 'tui', model: active, thinkingLevel: 'low',
			scopedModels: [{ model: fast, thinkingLevel: 'high' }, { model: active }],
			modelRegistry: { getAvailable: () => [active, fast, model('gpt-4', 'openai'), model('deepseek-v4-pro', 'deepseek')] },
			ui: { notify() {}, custom: factory => new Promise(() => resolve(factory(host, theme, keys, () => {}))) } }); });
	},
	questionnaire: async (host, theme) => {
		const { default: questionnaire } = await jiti.import('../questionnaire.ts');
		let tool; questionnaire({ registerTool: t => { tool = t; } });
		return capture(async resolve => { tool.execute('q', { questions: [
			{ id: 'one', prompt: 'Pick a colour for the retro frame', options: [{ value: 'a', label: 'Amber' }, { value: 'g', label: 'Green phosphor' }, { value: 'c', label: 'Cyan' }] },
			{ id: 'two', prompt: 'Animate panels?', options: [{ value: 'y', label: 'Yes' }, { value: 'n', label: 'No' }] }] },
			undefined, undefined, { mode: 'tui', ui: { custom: factory => new Promise(() => resolve(factory(host, theme, keys, () => {}))) } }); });
	},
	btw: async (host, theme) => {
		const { default: btw } = await jiti.import('../btw.ts');
		let command; btw({ registerCommand: (_n, c) => { command = c; } });
		let component;
		await command.handler('   ', { mode: 'tui', cwd: '/tmp', model: { provider: 'mock', id: 'model' },
			sessionManager: { buildSessionProjection: () => ({ messages: [] }) }, modelRegistry: {},
			ui: { notify() {}, custom: async factory => { component = factory(host, theme, keys, () => {}); } } });
		return component;
	},
	perms: async (host, theme) => {
		const { default: permissionGate } = await jiti.import('../permission-gate.ts');
		const { default: perms } = await jiti.import('../perms.ts');
		const commands = new Map();
		permissionGate({ on() {} });
		perms({ registerFlag() {}, on() {}, registerCommand: (n, c) => commands.set(n, c) });
		return capture(async resolve => { commands.get('perms').handler('', { mode: 'tui', hasUI: true, sessionManager: { getSessionId: () => 'visual' },
			ui: { theme, notify() {}, setStatus() {}, custom: factory => new Promise(() => resolve(factory(host, theme, keys, () => {}))) } }); });
	},
	dialog: async (host, theme) => {
		const { panelSelect } = await jiti.import('../shared/panel-dialog.ts');
		return capture(async resolve => { panelSelect({ mode: 'tui', hasUI: true, ui: { custom: factory => new Promise(() => resolve(factory(host, theme, keys, () => {}))) } },
			'Restore code state?\n\nThe fork point has a git checkpoint. Restoring applies it on top of the working tree.', ['Yes, restore code to that point', 'No, keep current code']); });
	},
	'dialog-input': async (host, theme) => {
		const { panelInput } = await jiti.import('../shared/panel-dialog.ts');
		return capture(async resolve => { panelInput({ mode: 'tui', hasUI: true, ui: { custom: factory => new Promise(() => resolve(factory(host, theme, keys, () => {}))) } },
			'New time limit for this session (e.g. 10m, 90s, 1h) — current 5m', '5m'); });
	},
};

/** Render a fixture body (no motion) at the given width/rows. */
export async function renderFixture(name, { width = 120, rows = 30, appearance = 'dark' } = {}) {
	globalThis[Symbol.for('pi.ornament.motion')] = false; // a still frame, not the unfold
	const fixture = fixtures[name];
	if (!fixture) throw new Error(`Unknown panel "${name}". Try: ${Object.keys(fixtures).join(', ')}`);
	const host = { terminal: { rows, columns: width }, requestRender() {} };
	const component = await fixture(host, getThemeByName(appearance));
	return component.render(width);
}
