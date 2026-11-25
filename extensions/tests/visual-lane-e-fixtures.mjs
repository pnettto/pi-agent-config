// Lane E mock-data fixtures (ctx, which-key, pulse, splash) for visual-lane-e.test.mjs.
// Preview without deploying: PI_NODE_MODULES=… node tests/visual-lane-e-fixtures.mjs <name|all> [--width N] [--rows N] [--light]
import { jiti, keys, getThemeByName } from './visual-fixtures.mjs';

const ctxExt = await jiti.import('../ctx.ts');
const whichKey = await jiti.import('../which-key.ts');
const pulse = await jiti.import('../pulse.ts');
const splash = await jiti.import('../splash.ts');

export const NOW = new Date(2026, 10, 22, 15, 30).getTime(); // fixed clock for snapshots (local time)

const messages = [
	{ role: 'user', content: 'Refactor the session loader and add tests for the parser.' },
	{ role: 'assistant', content: [{ type: 'text', text: 'Reading the loader first.' }, { type: 'toolCall', id: 'r1', name: 'read', arguments: { path: 'src/loader.ts' } }] },
	{ role: 'toolResult', toolCallId: 'r1', toolName: 'read', content: [{ type: 'text', text: 'export function load() {\n'.repeat(900) }] },
	{ role: 'assistant', content: [{ type: 'toolCall', id: 'r2', name: 'read', arguments: { path: 'src/parser.ts' } }] },
	{ role: 'toolResult', toolCallId: 'r2', toolName: 'read', content: [{ type: 'text', text: 'const parse = 1;\n'.repeat(400) }] },
	{ role: 'assistant', content: [{ type: 'toolCall', id: 'b1', name: 'bash', arguments: { command: 'npm test' } }] },
	{ role: 'toolResult', toolCallId: 'b1', toolName: 'bash', content: [{ type: 'text', text: 'ok 1 - parses\n'.repeat(500) }] },
	{ role: 'assistant', content: [{ type: 'toolCall', id: 'g1', name: 'grep', arguments: { pattern: 'loadSession' } }] },
	{ role: 'toolResult', toolCallId: 'g1', toolName: 'grep', content: [{ type: 'text', text: 'src/a.ts:1: loadSession\n'.repeat(80) }] },
	{ role: 'assistant', content: [{ type: 'text', text: 'Here is the plan: '.repeat(60) }] },
	{ role: 'user', content: [{ type: 'text', text: 'Looks good, go ahead.' }, { type: 'image', data: 'x', mimeType: 'image/png' }] },
	{ role: 'compactionSummary', summary: 'Earlier work: '.repeat(120), tokensBefore: 50000 },
];
const systemPrompt = `You are a coding assistant.\n${'Be concise. '.repeat(200)}\n<tools>\n${'- bash: run\n'.repeat(60)}</tools>\n<project_context>\n${'Rules. '.repeat(500)}\n</project_context>\n`;
const tools = [{ name: 'read', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } },
	{ name: 'bash', description: 'Run a command. '.repeat(40), parameters: { type: 'object' } }];
export const ctxModel = () => ctxExt.buildModel(messages, systemPrompt, tools);

const COMMANDS = ['explorer', 'changes', 'm', 'tool-calls', 'extensions', 'conf', 'perms', 'btw', 'ctx', 'pulse', 'mood', 'tools'];

// Deterministic pulse data: a year of sessions/commits with a gap and a current streak, plus
// per-model cost totals for the model section.
const MODELS = [
	['anthropic/claude-opus-5-5', 412.8, 61],
	['openai/gpt-6.2-sol', 188.4, 44],
	['anthropic/claude-sonnet-5-5', 96.2, 38],
	['openai/gpt-6.2-astra', 51.7, 19],
	['deepseek/deepseek-reasoner', 22.1, 12],
	['deepseek/deepseek-chat', 9.4, 7],
	['anthropic/claude-fable-5-2', 4.2, 3],
];
export function pulseData() {
	const sessions = {}, commits = {};
	for (let d = 0; d < 400; d++) {
		const day = pulse.dayKey(NOW - d * 86400000);
		const v = (d * 7919) % 11;
		if (d < 9 || (d > 10 && v > 3)) sessions[day] = { sessions: 1 + (v % 4), ms: (20 + v * 13) * 60000, cost: v * 0.37 };
		if (d < 6 || v > 6) commits[day] = 1 + (v % 5);
	}
	const models = Object.fromEntries(MODELS.map(([name, cost, msgs]) => [name, { cost, msgs }]));
	return { sessions, commits, models };
}

export const fixtures = {
	ctx: async (host, theme) => {
		const model = ctxModel(), view = ctxExt.initialView(model);
		return { render: width => ctxExt.renderCtx(theme, model, view, width, host.terminal.rows, { tokens: 41200, contextWindow: 200000 }, host), handleInput() {}, invalidate() {} };
	},
	'which-key': async (host, theme) => {
		const entries = whichKey.bindings(COMMANDS);
		return { render: width => whichKey.renderGrid(theme, entries, Math.min(width, whichKey.gridWidth(entries, width))), handleInput() {}, invalidate() {} };
	},
	pulse: async (host, theme) => {
		const data = pulseData();
		const state = { metric: 0, status: 'index: 412 sessions · updated 14:02' };
		return { render: width => pulse.renderPulse(theme, data, state, width, host.terminal.rows, NOW, host), handleInput() {}, invalidate() {} };
	},
	'pulse-models': async (host, theme) => {
		const data = pulseData();
		const state = { metric: 0, status: 'index: 412 sessions · updated 14:02', models: true };
		return { render: width => pulse.renderPulse(theme, data, state, width, host.terminal.rows, NOW, host), handleInput() {}, invalidate() {} };
	},
	splash: async (host, theme) => {
		const info = { project: 'pi-agent-config', branch: 'visual/lane-e', model: 'anthropic/claude-opus-5-5 · high', vm: 'Gondolin VM',
			last: { title: 'Fix permission gate prompt wrapping', ago: '3h ago' }, keys: whichKey.splashKeys(COMMANDS) };
		return { render: width => splash.renderSplash(theme, info, width), handleInput() {}, invalidate() {} };
	},
};

export async function renderLaneE(name, { width = 120, rows = 30, appearance = 'dark' } = {}) {
	globalThis[Symbol.for('pi.ornament.motion')] = false;
	const fixture = fixtures[name];
	if (!fixture) throw new Error(`Unknown panel "${name}". Try: ${Object.keys(fixtures).join(', ')}`);
	const host = { terminal: { rows, columns: width }, requestRender() {} };
	return (await fixture(host, getThemeByName(appearance))).render(width);
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const args = process.argv.slice(2);
	const flag = (n, f) => { const i = args.indexOf(n); return i >= 0 ? Number(args[i + 1]) : f; };
	const name = args.find((a, i) => !a.startsWith('--') && !['--width', '--rows'].includes(args[i - 1])) ?? 'all';
	const width = flag('--width', Math.min(180, process.stdout.columns ?? 120)), rows = flag('--rows', Math.max(12, (process.stdout.rows ?? 32) - 2));
	for (const n of name === 'all' ? Object.keys(fixtures) : [name]) {
		if (name === 'all') console.log(`\n── ${n} ──`);
		process.stdout.write((await renderLaneE(n, { width, rows, appearance: args.includes('--light') ? 'light' : 'dark' })).join('\n') + '\n');
	}
	void keys;
}
