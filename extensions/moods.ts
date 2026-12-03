/** /mood: 21 selected studies, live preview, manual light moods and opt-in dark Auto. */
import { getAgentDir, type ExtensionAPI, type ExtensionContext, type Theme } from '@earendil-works/pi-coding-agent';
import { colorToHex, matchesKey, parseColor, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { patchJson } from './extensions-manager/index';
import { GLYPH, borderBands, gradient } from './shared/ornament';
import { panelChrome, panelDismiss, panelKey, panelOverlay, panelPage, panelScreen, type panelViewport } from './shared/panel';

import { MOODS, THINKING_LABEL, moodByName, type MoodName } from './shared/mood-catalog';
import { installMoodRendering, moodLines } from './shared/mood-rendering';
import { createMoodTerminalColors } from './shared/mood-terminal';
export { MOODS, type MoodName };
const MOOD_NAMES = new Set<string>(MOODS.map(m => m.name));
// [start hour, mood]; the last slot wraps past midnight.
export const SCHEDULE: readonly [number, MoodName][] = [[6, 'ocean-depths'], [16, 'amber-terminal'], [21, 'green-phosphor']];
const normalizeMood = (value: string) => value.trim().toLowerCase().replace(/&/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;

export function moodAt(date: Date): { mood: MoodName; until: number } {
	const h = date.getHours();
	const index = SCHEDULE.findLastIndex(([start]) => h >= start);
	const slot = index < 0 ? SCHEDULE.length - 1 : index;
	return { mood: SCHEDULE[slot]![1], until: SCHEDULE[(slot + 1) % SCHEDULE.length]![0] };
}

export default function (pi: ExtensionAPI) {
	installMoodRendering(pi);
	registerMoods(pi, join(getAgentDir(), 'settings.json'));
}

export function registerMoods(pi: ExtensionAPI, settingsPath: string, now: () => Date = () => new Date()) {
	const terminalColors = createMoodTerminalColors();
	const readAuto = () => {
		try {
			const settings = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : {};
			return settings.extensionPreferences?.moods?.auto === true;
		} catch { return false; }
	};
	let auto = false;
	const saveAuto = (value: boolean) => {
		patchJson(settingsPath, settings => {
			((settings.extensionPreferences ??= {}).moods ??= {}).auto = value;
			return settings;
		});
		auto = value;
	};
	const applyAuto = (ctx: ExtensionContext) => {
		if (!auto || ctx.mode !== 'tui') return;
		const current = ctx.ui.theme.name;
		if (!current || !MOOD_NAMES.has(current)) return; // another theme was picked: Auto is paused
		const { mood } = moodAt(now());
		if (current !== mood && ctx.ui.getTheme(mood)) ctx.ui.setTheme(mood);
		terminalColors.sync();
	};
	pi.on('session_start', (_event, ctx) => {
		auto = readAuto();
		applyAuto(ctx);
		if (ctx.mode === 'tui') terminalColors.start(() => {
			const theme = ctx.ui.theme;
			const mood = moodByName(theme.name);
			return mood ? { background: mood.bg, foreground: colorToHex(theme.colors.text) } : undefined;
		});
	});
	pi.on('agent_start', (_event, ctx) => applyAuto(ctx));
	pi.on('session_shutdown', () => terminalColors.stop());

	const apply = (ctx: ExtensionContext, choice: 'auto' | MoodName) => {
		const target = choice === 'auto' ? moodAt(now()) : undefined;
		const name = target?.mood ?? (choice as MoodName);
		if (!ctx.ui.getTheme(name)) return ctx.ui.notify(`Mood theme "${name}" is not installed. Deploy themes/ with ./setup.sh apply.`, 'error');
		try {
			if (choice === 'auto') saveAuto(true);
			else if (auto || readAuto()) saveAuto(false);
		} catch {
			return ctx.ui.notify('Could not save the mood preference to Pi settings.', 'error');
		}
		const result = ctx.ui.setTheme(name);
		if (!result.success) return ctx.ui.notify(`Could not apply mood ${name}: ${result.error ?? 'unknown error'}`, 'error');
		terminalColors.sync();
		const label = MOODS.find(m => m.name === name)!.label;
		ctx.ui.notify(target ? `Mood: Auto · ${label} until ${hh(target.until)}` : `Mood: ${label}`, 'info');
	};

	pi.registerCommand('mood', {
		description: 'Choose one of 21 selected moods, or Auto by time of day',
		getArgumentCompletions: (prefix: string) => ['auto', ...MOOD_NAMES].filter(n => n.startsWith(normalizeMood(prefix)))
			.map(value => ({ value, label: value })),
		handler: async (args, ctx) => {
			const arg = normalizeMood(args);
			if (args.trim()) {
				if (arg !== 'auto' && !MOOD_NAMES.has(arg)) return ctx.ui.notify(`Unknown mood "${arg}". Try: auto, ${[...MOOD_NAMES].join(', ')}`, 'warning');
				return apply(ctx, arg as 'auto' | MoodName);
			}
			if (ctx.mode !== 'tui') return ctx.ui.notify('/mood needs the TUI (or pass a mood name)', 'warning');
			auto = readAuto();
			const themes = new Map<string, Theme>();
			for (const { name } of MOODS) { const t = ctx.ui.getTheme(name); if (t) themes.set(name, t); }
			if (!themes.size) return ctx.ui.notify('No mood themes are installed. Deploy themes/ with ./setup.sh apply.', 'warning');
			let host: Parameters<typeof panelViewport>[0];
			const choice = await ctx.ui.custom<'auto' | MoodName | undefined>((tui, theme, keys, done) => {
				host = tui;
				return panelScreen(createMoodPanel(tui, theme, keys, done, {
					themes, now, auto, current: ctx.ui.theme.name,
				}), () => host);
			}, panelOverlay(() => host));
			if (choice) apply(ctx, choice);
		},
	});
}

type Entry = { id: 'auto' | MoodName; label: string; blurb: string };
type Keys = Parameters<typeof panelKey>[1];

/** The picker body. Every render uses the highlighted mood's own Theme instance. */
export function createMoodPanel(tui: { terminal: { rows: number }; requestRender(): void }, fallback: Theme, keys: Keys,
	done: (choice: 'auto' | MoodName | undefined) => void,
	options: { themes: ReadonlyMap<string, Theme>; now: () => Date; auto: boolean; current?: string }) {
	const entries: Entry[] = [
		...(SCHEDULE.every(([, m]) => options.themes.has(m)) ? [{ id: 'auto' as const, label: 'Auto', blurb: 'Follows the time of day' }] : []),
		...MOODS.filter(m => options.themes.has(m.name)).map(m => ({ id: m.name, label: m.label, blurb: m.blurb })),
	];
	const chosen = options.auto && entries[0]?.id === 'auto' ? 'auto' : options.current;
	let selected = Math.max(0, entries.findIndex(e => e.id === chosen));
	let previewFocused = false, previewOffset = 0, previewLength = 0, available = 1;
	const moodOf = (entry: Entry): MoodName => entry.id === 'auto' ? moodAt(options.now()).mood : entry.id;
	const themeOf = (entry: Entry) => options.themes.get(moodOf(entry)) ?? fallback;
	const close = (choice?: 'auto' | MoodName) => panelDismiss(() => done(choice));
	return {
		focused: true,
		capturesViewportInput: true,
		invalidate() {},
		handleInput(data: string) {
			const key = panelKey(data, keys);
			if (key === 'cancel' || data === 'q') return close();
			if (key === 'confirm') return close(entries[selected]?.id);
			if (key === 'focus' || key === 'right' || key === 'left') previewFocused = key === 'focus' ? !previewFocused : key === 'right';
			else {
				const delta = key === 'up' ? -1 : key === 'down' ? 1 : matchesKey(data, 'pageUp') ? -available : matchesKey(data, 'pageDown') ? available : 0;
				if (previewFocused) previewOffset = Math.max(0, Math.min(Math.max(0, previewLength - available), previewOffset + delta));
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
			const listHeight = Math.max(1, c.height - (c.narrow ? 5 : 4));
			available = listHeight;
			const start = Math.max(0, selected - Math.floor(listHeight / 2));
			const rw = c.narrow ? c.inner : Math.max(1, c.inner - lw - 3);
			const list = entries.map((e, i) => {
				const active = e.id === chosen ? `${GLYPH.dot} ` : '  ';
				const swatch = gradient('█'.repeat(4), borderBands(themeOf(e)).filter((_, j) => j % 2 === 0 || j === 5).slice(0, 4));
				const name = `${i === selected ? GLYPH.caret : ' '} ${active}${e.label}`;
				const pad = Math.max(1, lw - visibleWidth(name) - 5);
				return c.paint(name + ' '.repeat(pad), 'text', i === selected) + swatch + ' ';
			});
			const visibleList = list.slice(start, start + listHeight);
			const preview = moodPreview(t, entry, options.now(), rw);
			previewLength = preview.length;
			previewOffset = Math.min(previewOffset, Math.max(0, previewLength - available));
			const visiblePreview = preview.slice(previewOffset, previewOffset + available);
			const divider = t.fg('border', ` ${GLYPH.box.v} `);
			const body = c.narrow ? (previewFocused ? visiblePreview : visibleList)
				: Array.from({ length: Math.max(visibleList.length, visiblePreview.length) }, (_, i) => c.fit(visibleList[i] ?? '', lw) + divider + (visiblePreview[i] ?? ''));
			const auto = moodAt(options.now());
			const status = `${entries.filter(e => e.id !== 'auto').length} moods · Auto now: ${MOODS.find(m => m.name === auto.mood)!.label} until ${hh(auto.until)}`;
			const page = panelPage(c, t.bold('Moods'), body, {
				bottom: [c.paint(status, 'muted'), c.paint(previewFocused ? '↑↓ scroll · Tab list · Enter apply · Esc cancel' : '↑↓ choose · Tab preview · Enter apply · Esc cancel', 'muted')],
			}).lines;
			const mood = moodByName(t.name);
			return mood ? page.map(line => t.style(line, { fg: t.colors.text, bg: parseColor(mood.bg) })) : page;
		},
	};
}

/** Same framing helper as live thinking/tool calls; no global theme switch. */
export function moodPreview(t: Theme, entry: Entry, now: Date, width: number): string[] {
	const w = Math.max(1, width);
	const mood = moodByName(entry.id === 'auto' ? moodAt(now).mood : entry.id);
	const wrap = (text: string, inset = 0) => wrapTextWithAnsi(text, Math.max(1, w - inset));
	const pad = (text: string) => truncateToWidth(text, w) + ' '.repeat(Math.max(0, w - visibleWidth(truncateToWidth(text, w))));
	const lines = [t.bold(t.fg('accent', entry.label)), ...wrap(t.fg('muted', entry.blurb)), ''];
	if (entry.id === 'auto') {
		const { mood: active } = moodAt(now);
		lines.push(t.fg('accent', 'Schedule'), ...SCHEDULE.flatMap(([start, name], i) => wrap(t.fg(name === active ? 'success' : 'muted',
			`${hh(start)}–${hh(SCHEDULE[(i + 1) % SCHEDULE.length]![0])} ${MOODS.find(m => m.name === name)!.label}`))),
			...wrap(t.fg('muted', 'Light moods stay manual. A non-mood theme pauses Auto.')), '');
	}
	lines.push(t.bg('userMessageBg', t.fg('userMessageText', pad(' › Make the empty state feel calmer.'))), '');
	const inset = w >= 8 && (mood?.frame === 'rail' || mood?.frame === 'ledger') ? 2 : 0;
	lines.push(...moodLines(t, wrap(t.fg('thinkingText', t.italic('Sample plan: inspect the component, soften the copy, then check the tests.')), inset), w, THINKING_LABEL, true), '');
	lines.push(t.bg('toolPendingBg', pad(t.fg('toolTitle', ' ◌ bash ') + t.fg('toolOutput', 'npm test · ') + t.fg('warning', 'running'))));
	lines.push(...moodLines(t, wrap(t.fg('toolTitle', '✓ read ') + t.fg('toolOutput', 'src/empty-state.tsx · 42 lines'), inset), w, 'read / complete').map(line => t.bg('toolSuccessBg', line)));
	lines.push(t.bg('toolSuccessBg', pad(t.fg('toolDiffRemoved', ' − Nothing here. Try again.'))),
		t.bg('toolSuccessBg', pad(t.fg('toolDiffAdded', ' + A little space for your next idea.'))),
		t.bg('toolErrorBg', pad(t.fg('toolTitle', ' ✕ bash ') + t.fg('error', '1 snapshot needs updating'))), '',
		...wrap(t.fg('text', 'Softer copy, same layout. The change is in ') + t.fg('mdCode', 'empty-state.tsx.')));
	return lines;
}
