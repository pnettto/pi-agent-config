// Lane C fixtures (footer HUD + gate cards). Importing this file also registers them in the
// shared `fixtures` map, so scripts/visual-preview.mjs can show them once it imports this file.
import { fixtures, jiti, keys } from './visual-fixtures.mjs';

const entries = [
	{ type: 'message', message: { role: 'user', content: 'hi' } },
	{ type: 'message', message: { role: 'assistant', usage: { input: 1200, output: 300, cacheRead: 9000, cacheWrite: 400, cost: { total: 0.04 } } } },
	{ type: 'message', message: { role: 'user', content: 'more' } },
	{ type: 'message', message: { role: 'assistant', usage: { input: 2400, output: 900, cacheRead: 14000, cacheWrite: 0, cost: { total: 0.18 } } } },
	{ type: 'message', message: { role: 'assistant', usage: { input: 800, output: 200, cacheRead: 16000, cacheWrite: 0, cost: { total: 0.06 } } } },
	{ type: 'message', message: { role: 'user', content: 'again' } },
	{ type: 'message', message: { role: 'assistant', usage: { input: 3000, output: 1500, cacheRead: 20000, cacheWrite: 900, cost: { total: 0.31 } } } },
	{ type: 'message', message: { role: 'user', content: 'last' } },
	{ type: 'message', message: { role: 'assistant', usage: { input: 500, output: 100, cacheRead: 21000, cacheWrite: 0, cost: { total: 0.02 } } } },
];

/** Mount status-footer with mock session data; returns the footer component (call dispose()). */
export async function mountFooter(host, theme, { percent = 72, tokens = 144000, cwd = '/work/pi-agent-config' } = {}) {
	const { default: footer } = await jiti.import('../status-footer.ts');
	const handlers = new Map();
	footer({ on: (n, h) => handlers.set(n, h), registerCommand() {}, getSettings: () => ({}), getThinkingLevel: () => 'high',
		exec: async () => ({ code: 1, stdout: '' }) });
	let factory;
	const ctx = { mode: 'tui', cwd, model: { id: 'claude-opus-5-5', contextWindow: 200000, reasoning: true },
		getContextUsage: () => ({ percent, tokens, contextWindow: 200000 }),
		sessionManager: { getEntries: () => entries, getSessionId: () => 'lane-c', getLeafId: () => 'leaf', getSessionName: () => 'visual refresh' },
		ui: { setFooter: f => { factory = f; } } };
	await handlers.get('session_start')({ reason: 'startup' }, ctx);
	const footerData = { onBranchChange: () => () => {}, getGitBranch: () => 'visual/lane-c',
		getExtensionStatuses: () => new Map([['perms', '⚠ perms: commits']]) };
	return factory(host, theme, footerData);
}

/** Capture the gate card a gate opens in TUI mode (the promise never resolves). */
async function gateCard(host, theme, gate, command) {
	const { default: register } = await jiti.import(gate);
	let handler;
	register({ on: (n, h) => { if (n === 'tool_call') handler = h; }, events: { emit() {} } });
	return new Promise((resolve) => {
		handler({ toolName: 'bash', input: { command } }, { mode: 'tui', hasUI: true, sessionManager: { getSessionId: () => `visual-${gate}` },
			ui: { theme, editor: async () => {}, custom: factory => new Promise(() => resolve(factory(host, theme, keys, () => {}))) } });
	});
}

export const laneC = {
	footer: async (host, theme) => {
		const component = await mountFooter(host, theme);
		component.dispose(); // stop timers; render still works
		return component;
	},
	'gate-danger': (host, theme) => gateCard(host, theme, '../permission-gate.ts', 'git reset --hard origin/main && sudo rm -rf build/'),
	'gate-long': (host, theme) => {
		const body = Array.from({ length: 60 }, (_, i) => `echo step ${i}`);
		body[30] = 'git push --force origin visual/lane-c';
		return gateCard(host, theme, '../permission-gate.ts', `cat > t.sh <<'EOF'\n${body.join('\n')}\nEOF\nbash t.sh`);
	},
	'gate-commit': (host, theme) => gateCard(host, theme, '../commit-gate.ts', 'git commit -m "Lane C: HUD footer and danger-coded prompts"'),
};
Object.assign(fixtures, laneC);
