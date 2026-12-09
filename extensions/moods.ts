/** /mood (also /moods): choose from the mood collection with a view-only chat preview. */
import { type ExtensionAPI, type ExtensionContext, type Theme } from '@earendil-works/pi-coding-agent';
import { colorToHex, matchesKey, parseColor, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import { GLYPH, borderBands, gradient } from './shared/ornament';
import { panelChrome, panelDismiss, panelKey, panelOverlay, panelPage, panelScreen, type panelViewport } from './shared/panel';

import { MOODS, THINKING_LABEL, moodByName, type MoodName } from './shared/mood-catalog';
import { installMoodRendering, moodLines } from './shared/mood-rendering';
import { createMoodTerminalColors } from './shared/mood-terminal';
export { MOODS, type MoodName };
const MOOD_NAMES = new Set<string>(MOODS.map(m => m.name));
const normalizeMood = (value: string) => value.trim().toLowerCase().replace(/&/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export default function (pi: ExtensionAPI) {
	installMoodRendering(pi);
	registerMoods(pi);
}

export function registerMoods(pi: ExtensionAPI) {
	const terminalColors = createMoodTerminalColors();
	pi.on('session_start', (_event, ctx) => {
		if (ctx.mode !== 'tui') return;
		terminalColors.start(() => {
			const theme = ctx.ui.theme;
			const mood = moodByName(theme.name);
			return mood ? { background: mood.bg, foreground: colorToHex(theme.colors.text) } : undefined;
		});
	});
	pi.on('session_shutdown', () => terminalColors.stop());

	const apply = (ctx: ExtensionContext, name: MoodName) => {
		if (!ctx.ui.getTheme(name)) return ctx.ui.notify(`Mood theme "${name}" is not installed. Deploy themes/ with ./setup.sh apply.`, 'error');
		const result = ctx.ui.setTheme(name);
		if (!result.success) return ctx.ui.notify(`Could not apply mood ${name}: ${result.error ?? 'unknown error'}`, 'error');
		terminalColors.sync();
		const label = MOODS.find(m => m.name === name)!.label;
		ctx.ui.notify(`Mood: ${label}`, 'info');
	};

	const command: Parameters<ExtensionAPI['registerCommand']>[1] = {
		description: `Choose one of ${MOODS.length} moods`,
		getArgumentCompletions: (prefix: string) => [...MOOD_NAMES].filter(n => n.startsWith(normalizeMood(prefix)))
			.map(value => ({ value, label: value })),
		handler: async (args, ctx) => {
			const arg = normalizeMood(args);
			if (args.trim()) {
				if (!MOOD_NAMES.has(arg)) return ctx.ui.notify(`Unknown mood "${arg}". Try: ${[...MOOD_NAMES].join(', ')}`, 'warning');
				return apply(ctx, arg as MoodName);
			}
			if (ctx.mode !== 'tui') return ctx.ui.notify('/mood needs the TUI (or pass a mood name)', 'warning');
			const themes = new Map<string, Theme>();
			for (const { name } of MOODS) { const t = ctx.ui.getTheme(name); if (t) themes.set(name, t); }
			if (!themes.size) return ctx.ui.notify('No mood themes are installed. Deploy themes/ with ./setup.sh apply.', 'warning');
			let host: Parameters<typeof panelViewport>[0];
			const choice = await ctx.ui.custom<MoodName | undefined>((tui, theme, keys, done) => {
				host = tui;
				return panelScreen(createMoodPanel(tui, theme, keys, done, {
					themes, current: ctx.ui.theme.name,
				}), () => host);
			}, panelOverlay(() => host));
			if (choice) apply(ctx, choice);
		},
	};
	pi.registerCommand('mood', command);
	pi.registerCommand('moods', command);
}

type Entry = { id: MoodName; label: string; appearance: typeof MOODS[number]['appearance'] };
type Keys = Parameters<typeof panelKey>[1];

/** The picker body. Every render uses the highlighted mood's own Theme instance. */
export function createMoodPanel(tui: { terminal: { rows: number }; requestRender(): void }, fallback: Theme, keys: Keys,
	done: (choice: MoodName | undefined) => void,
	options: { themes: ReadonlyMap<string, Theme>; current?: string }) {
	const entries: Entry[] = MOODS.filter(m => options.themes.has(m.name))
		.map(m => ({ id: m.name, label: m.label, appearance: m.appearance }));
	const chosen = options.current;
	let selected = Math.max(0, entries.findIndex(e => e.id === chosen));
	let previewFocused = false, previewOffset = 0, previewLength = 0, previewRows = 1, listHeight = 1;
	const themeOf = (entry: Entry) => options.themes.get(entry.id) ?? fallback;
	const close = (choice?: MoodName) => panelDismiss(() => done(choice));
	return {
		focused: true,
		capturesViewportInput: true,
		invalidate() {},
		handleInput(data: string) {
			const key = panelKey(data, keys);
			if (key === 'cancel' || data === 'q') return close();
			if (key === 'confirm') return close(entries[selected]?.id);
			if (key === 'focus' || key === 'right' || key === 'left') {
				previewFocused = key === 'focus' ? !previewFocused : key === 'right';
			} else {
				const available = previewFocused ? previewRows : listHeight;
				const delta = key === 'up' ? -1 : key === 'down' ? 1 : matchesKey(data, 'pageUp') ? -available : matchesKey(data, 'pageDown') ? available : 0;
				if (previewFocused) {
					const end = Math.max(0, previewLength - available);
					previewOffset = matchesKey(data, 'home') ? 0 : matchesKey(data, 'end') ? end
						: Math.max(0, Math.min(end, previewOffset + delta));
				}
				else if (matchesKey(data, 'home')) { selected = 0; previewOffset = 0; }
				else if (matchesKey(data, 'end')) { selected = entries.length - 1; previewOffset = 0; }
				else if (delta) { selected = Math.max(0, Math.min(entries.length - 1, selected + delta)); previewOffset = 0; }
				else return;
			}
			tui.requestRender();
		},
		render(width: number) {
			const entry = entries[selected]!, t = themeOf(entry);
			const c = panelChrome(t, width, tui.terminal.rows, tui);
			const lw = c.narrow ? c.inner : Math.min(32, Math.max(22, Math.floor(c.inner * .28)));
			listHeight = Math.max(1, c.height - (c.narrow ? 5 : 4));
			const rw = c.narrow ? c.inner : Math.max(1, c.inner - lw - 3);
			let selectedRow = 0;
			const list: string[] = [];
			entries.forEach((e, i) => {
				if (entries[i - 1]?.appearance !== e.appearance) {
					list.push(t.bold(c.paint(e.appearance === 'light' ? '  Light moods' : '  Dark moods', 'accent')));
				}
				if (i === selected) selectedRow = list.length;
				const active = e.id === chosen ? `${GLYPH.dot} ` : '  ';
				const swatch = gradient('█'.repeat(4), borderBands(themeOf(e)).filter((_, j) => j % 2 === 0 || j === 5).slice(0, 4));
				const name = `${i === selected ? GLYPH.caret : ' '} ${active}${e.label}`;
				const pad = Math.max(1, lw - visibleWidth(name) - 5);
				list.push(c.paint(name + ' '.repeat(pad), 'text', i === selected) + swatch + ' ');
			});
			const start = Math.max(0, Math.min(list.length - listHeight, selectedRow - Math.floor(listHeight / 2)));
			const visibleList = list.slice(start, start + listHeight);
			const { chat, dock } = moodPreview(t, entry, rw);
			// Keep the input and footer in view when there is space for them;
			// on a very short terminal, let the whole mock chat scroll instead.
			const pinned = listHeight >= dock.length + 6;
			const preview = pinned ? chat : [...chat, ...dock];
			previewRows = listHeight - (pinned ? dock.length : 0);
			previewLength = preview.length;
			previewOffset = Math.min(previewOffset, Math.max(0, previewLength - previewRows));
			const visiblePreview = preview.slice(previewOffset, previewOffset + previewRows);
			if (pinned) visiblePreview.push(...Array<string>(previewRows - visiblePreview.length).fill(''), ...dock);
			const divider = t.fg('border', ` ${GLYPH.box.v} `);
			const body = c.narrow ? (previewFocused ? visiblePreview : visibleList)
				: Array.from({ length: Math.max(visibleList.length, visiblePreview.length) }, (_, i) => c.fit(visibleList[i] ?? '', lw) + divider + (visiblePreview[i] ?? ''));
			const status = `${entries.length} moods · ${entry.label} · ${entry.appearance} · sample chat` +
				(previewFocused && previewLength > previewRows ? ` · ${previewOffset + 1}–${previewOffset + previewRows}/${previewLength}` : '');
			const page = panelPage(c, t.bold('Moods'), body, {
				bottom: [c.paint(status, 'muted'), c.paint(previewFocused ? '↑↓ scroll · Tab list · Enter apply · Esc cancel' : '↑↓ choose · Tab preview · Enter apply · Esc cancel', 'muted')],
			}).lines;
			const mood = moodByName(t.name);
			return mood ? page.map(line => t.style(line, { fg: t.colors.text, bg: parseColor(mood.bg) })) : page;
		},
	};
}

/** A synthetic chat using the highlighted theme; it never reads or runs a real turn. */
export function moodPreview(t: Theme, entry: Entry, width: number) {
	const w = Math.max(1, width);
	const mood = moodByName(entry.id);
	const side = w >= 10 ? 1 : 0;
	const cardWidth = w - 2 * side;
	const inset = cardWidth >= 8 && (mood?.frame === 'rail' || mood?.frame === 'ledger') ? 2 : 0;
	const wrap = (text: string, width = w) => wrapTextWithAnsi(text, Math.max(1, width));
	const pad = (text: string, width = w) => {
		const clipped = truncateToWidth(text, width);
		return clipped + ' '.repeat(Math.max(0, width - visibleWidth(clipped)));
	};
	const gutter = (row: string) => side ? ` ${row} ` : row;
	const diff = (text: string, added: boolean) => {
		const bg = mood && parseColor(added ? mood.diffAddedBg : mood.diffRemovedBg);
		return wrap(text, cardWidth).map(row => t.style(pad(row, cardWidth), {
			fg: added ? 'toolDiffAdded' : 'toolDiffRemoved', bg: bg || 'toolSuccessBg',
		}));
	};
	const ruled = cardWidth >= 8 && (mood?.frame === 'rule' || mood?.frame === 'log' || mood?.frame === 'double');
	const framed = (body: string, title: string, thinking = false) => {
		const rows = moodLines(t, wrap(body, cardWidth - inset), cardWidth, title, thinking);
		// A heading rule shows the frame style without adding a second rule
		// per block; keep room for the reply and editor in a typical panel.
		return ruled ? rows.slice(0, -1) : rows;
	};
	const tool = (name: string, body: string, extra: string[] = []) => [
		...framed(body, `${name} / complete`)
			.map(row => t.bg('toolSuccessBg', pad(row, cardWidth))),
		...extra,
	].map(gutter);
	const chat = [
		...wrap(t.bold(t.fg('accent', entry.label)) + t.fg('muted', ' · sample chat')),
		...wrap('Can you make the empty state less abrupt?', w - 2 * side)
			.map(row => t.bg('userMessageBg', t.fg('userMessageText', pad(`${' '.repeat(side)}${row}`)))),
		'',
		...framed('Read the copy first. Name an action, not just a missing item.', THINKING_LABEL, true).map(gutter),
		...(ruled ? [] : ['']),
		...tool('read', 'src/empty.ts · 3 lines'),
		...tool('edit', 'src/empty.ts', [...diff('− No items.', false), ...diff('+ Add your first item to get started.', true)]),
		'',
		...wrap(t.bold(t.fg('mdHeading', 'Updated the empty state'))),
		...wrap(t.fg('text', 'The new copy gives people a first step. Only ') + t.fg('mdCode', 'src/empty.ts') + t.fg('text', ' changed.')),
	];
	const footer = (left: string, right: string) => {
		const space = w - visibleWidth(left) - visibleWidth(right);
		return space >= 2 ? left + ' '.repeat(space) + right : truncateToWidth(`${left} · ${right}`, w);
	};
	const rule = t.fg('borderMuted', '─'.repeat(w));
	const dock = [rule, truncateToWidth(t.fg('text', 'Can you make it shorter?') + t.fg('accent', '▌'), w), rule,
		footer(t.fg('muted', '~/demo · ⎇ main'), t.fg('muted', '⏱ 1m · 🔧 2')),
		footer(t.fg('success', '◔ ▰') + t.fg('borderMuted', '▱'.repeat(9)) + t.fg('success', ' 14%') + t.fg('muted', ' 28k/200k'),
			t.fg('muted', 'sonnet · medium'))];
	return { chat, dock };
}
