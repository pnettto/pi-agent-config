/**
 * which-key: Ctrl+Plus opens a small grid of keys; the next key runs an existing
 * extension command (only commands that are currently registered are shown).
 * Any other key, Esc or Ctrl+Plus again closes the grid without doing anything.
 */

import type { ExtensionAPI, Theme } from '@earendil-works/pi-coding-agent';
import { matchesKey, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import { borderBands, ink } from './shared/ornament';
import { panelChrome } from './shared/panel';

// Ghostty sends Ctrl+Plus as CSI 43;5u (or 61:43;6u with alternate keys, which Pi requests).
// ctrl+shift+= covers terminals that report only the base key. Ctrl+Space never reaches
// the terminal on macOS (input-source shortcut).
export const LEADER = 'ctrl++';
export const LEADER_KEYS = [LEADER, 'ctrl+shift+='] as const;
export const LEADER_LABEL = '⌃+';

/** Curated key → command map. Mnemonic keys; commands that need arguments are left out. */
export const CATALOG: { key: string; command: string; label: string }[] = [
	{ key: 'e', command: 'explorer', label: 'File explorer' },
	{ key: 'g', command: 'changes', label: 'Git changes' },
	{ key: 'm', command: 'm', label: 'Models' },
	{ key: 'k', command: 'ctx', label: 'Context map' },
	{ key: 'u', command: 'pulse', label: 'Pulse' },
	{ key: 't', command: 'tool-calls', label: 'Tool calls' },
	{ key: 'b', command: 'btw', label: 'Side question' },
	{ key: 'x', command: 'extensions', label: 'Extensions' },
	{ key: 'o', command: 'tools', label: 'Tools' },
	{ key: 'c', command: 'conf', label: 'Settings' },
	{ key: 'p', command: 'perms', label: 'Permissions' },
	{ key: 'f', command: 'footer', label: 'Toggle footer' },
	{ key: 'l', command: 'time-limit', label: 'Time limit' },
	{ key: 's', command: 'sandbox', label: 'Sandbox status' },
	{ key: 'v', command: 'gondolin', label: 'VM status' },
];

export const bindings = (available: Iterable<string>) => {
	const names = new Set(available);
	return CATALOG.filter(entry => names.has(entry.command));
};

/** Short hints for the splash: leader plus the shortcuts and commands worth remembering. */
export function splashKeys(available: Iterable<string>): [string, string][] {
	const names = new Set(available);
	const out: [string, string][] = [[LEADER_LABEL, 'which-key']];
	if (names.has('explorer')) out.push(['⌃F', 'explorer']);
	if (names.has('changes')) out.push(['⌃G', 'changes']);
	for (const c of ['m', 'ctx', 'pulse']) if (names.has(c)) out.push([`/${c}`, CATALOG.find(e => e.command === c)!.label.toLowerCase()]);
	return out;
}

const CELL_PAD = 2;
const cellWidth = (entries: readonly { label: string }[]) => 4 + Math.max(8, ...entries.map(e => visibleWidth(e.label))) + CELL_PAD;
const columnsFor = (entries: readonly { label: string }[], inner: number) =>
	Math.max(1, Math.min(3, Math.floor((inner + CELL_PAD) / cellWidth(entries)), Math.ceil(entries.length / 3)));

/** Overlay width that fits up to three columns within `max` columns. */
export function gridWidth(entries: readonly { label: string }[], max: number) {
	const cols = columnsFor(entries, Math.max(1, max - 4));
	return Math.max(30, Math.min(max, cols * cellWidth(entries) - CELL_PAD + 4));
}

export function renderGrid(theme: Theme, entries: readonly { key: string; command: string; label: string }[], width: number) {
	const c = panelChrome(theme, width, 999);
	const { inner, frame, fit, paint } = c;
	const cols = columnsFor(entries, inner), cw = cellWidth(entries);
	const rows = Math.ceil(entries.length / cols);
	const steps = borderBands(theme);
	const cap = (key: string, col: number) => steps.length
		? ink(steps[Math.min(steps.length - 1, Math.floor(col * steps.length / cols))]!, `\x1b[7m ${key} \x1b[27m`)
		: theme.inverse(theme.fg('accent', ` ${key} `));
	const lines = [c.border(true, `which-key ${LEADER_LABEL}`)];
	if (c.narrow) lines.push(frame(theme.bold(paint(`which-key ${LEADER_LABEL}`, 'accent'))));
	if (!entries.length) lines.push(frame(paint('No commands available.', 'muted')));
	for (let r = 0; r < rows; r++) {
		let line = '';
		for (let col = 0; col < cols; col++) {
			const entry = entries[col * rows + r];
			if (!entry) break;
			const cell = `${cap(entry.key, col)} ${paint(entry.label, 'text')}`;
			line += col < cols - 1 ? fit(cell, cw) : cell;
		}
		lines.push(frame(truncateToWidth(line, inner)));
	}
	lines.push(frame(''), frame(paint('press a key · Esc cancel', 'muted')), c.border(false));
	return lines;
}

export default function (pi: ExtensionAPI) {
	for (const leader of LEADER_KEYS) pi.registerShortcut(leader, {
		description: 'which-key: show command keys, the next key runs one',
		handler: async (ctx) => {
			if (ctx.mode !== 'tui') return;
			const commands = pi.getCommands().filter(c => c.source === 'extension').map(c => c.name);
			const entries = bindings(commands);
			let columns = 96;
			const chosen = await ctx.ui.custom<string | undefined>((tui, theme, keys, done) => (columns = tui.terminal.columns, {
				render: (width: number) => renderGrid(theme, entries, width),
				handleInput(data: string) {
					if (keys.matches(data, 'tui.select.cancel') || LEADER_KEYS.some(k => matchesKey(data, k))) return done(undefined);
					done(entries.find(e => data === e.key || matchesKey(data, e.key))?.command);
				},
				invalidate() {},
			}), { overlay: true, overlayOptions: () => ({ anchor: 'center' as const, width: gridWidth(entries, Math.min(96, columns)) }) });
			if (!chosen) return;
			// Extension commands run immediately (even while the agent is streaming); never sent as a prompt.
			if (!pi.getCommands().some(c => c.source === 'extension' && c.name === chosen)) return;
			await pi.sendUserMessage(`/${chosen}`, { expandPromptTemplates: true });
		},
	});
}
