/**
 * /mood — retro colour moods (aurora / ember / tide / paper) with a live preview and
 * an Auto mode that follows the time of day.
 *
 * Moods are ordinary Pi themes in `themes/<name>.json`. The picker is a full-screen
 * panel that re-renders itself in the highlighted mood (frame, list, sample chat,
 * code, diff and tool output), so moving the cursor previews a mood without touching
 * Pi's theme. Enter applies it with the public `ctx.ui.setTheme(name)` (saved to
 * settings.json like /settings); Esc/q leave everything unchanged.
 *
 * Auto picks tide 06–16, ember 16–21 and aurora 21–06. Paper is a light theme, so it
 * is manual only: the clock does not change the terminal background. Auto checks on
 * session start and when a prompt starts (no timers). It only switches while the
 * current theme is a mood, so choosing another theme in /settings pauses it.
 * The Auto flag lives in settings.json under extensionPreferences.moods.auto.
 *
 * `/mood <name|auto>` applies directly without the panel.
 */
import { getAgentDir, type ExtensionAPI, type ExtensionContext, type Theme } from '@earendil-works/pi-coding-agent';
import { visibleWidth } from '@earendil-works/pi-tui';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { patchJson } from './extensions-manager/index';
import { GLYPH, borderBands, gradient } from './shared/ornament';
import { panelChrome, panelDismiss, panelKey, panelOverlay, panelPage, panelScreen, type panelViewport } from './shared/panel';

export const MOODS = [
	{ name: 'aurora', label: 'Aurora', blurb: 'Night sky: violet into mint' },
	{ name: 'ember', label: 'Ember', blurb: 'Sunset coals: orange into gold' },
	{ name: 'tide', label: 'Tide', blurb: 'Daylight sea: cyan into seafoam' },
	{ name: 'paper', label: 'Paper', blurb: 'Warm paper, rust ink (light terminals)' },
] as const;
export type MoodName = typeof MOODS[number]['name'];
const MOOD_NAMES = new Set<string>(MOODS.map(m => m.name));
// [start hour, mood]; the last slot wraps past midnight.
export const SCHEDULE: readonly [number, MoodName][] = [[6, 'tide'], [16, 'ember'], [21, 'aurora']];
const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;

export function moodAt(date: Date): { mood: MoodName; until: number } {
	const h = date.getHours();
	const index = SCHEDULE.findLastIndex(([start]) => h >= start);
	const slot = index < 0 ? SCHEDULE.length - 1 : index;
	return { mood: SCHEDULE[slot]![1], until: SCHEDULE[(slot + 1) % SCHEDULE.length]![0] };
}

export default function (pi: ExtensionAPI) {
	registerMoods(pi, join(getAgentDir(), 'settings.json'));
}

export function registerMoods(pi: ExtensionAPI, settingsPath: string, now: () => Date = () => new Date()) {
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
	};
	pi.on('session_start', (_event, ctx) => { auto = readAuto(); applyAuto(ctx); });
	pi.on('agent_start', (_event, ctx) => applyAuto(ctx));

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
		const label = MOODS.find(m => m.name === name)!.label;
		ctx.ui.notify(target ? `Mood: Auto · ${label} until ${hh(target.until)}` : `Mood: ${label}`, 'info');
	};

	pi.registerCommand('mood', {
		description: 'Pick a colour mood (aurora / ember / tide / paper) or Auto by time of day',
		getArgumentCompletions: (prefix: string) => ['auto', ...MOOD_NAMES].filter(n => n.startsWith(prefix.trim().toLowerCase()))
			.map(value => ({ value, label: value })),
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			if (arg) {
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
		...(SCHEDULE.some(([, m]) => options.themes.has(m)) ? [{ id: 'auto' as const, label: 'Auto', blurb: 'Follows the time of day' }] : []),
		...MOODS.filter(m => options.themes.has(m.name)).map(m => ({ id: m.name, label: m.label, blurb: m.blurb })),
	];
	const chosen = options.auto && entries[0]?.id === 'auto' ? 'auto' : options.current;
	let selected = Math.max(0, entries.findIndex(e => e.id === chosen));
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
			if (key === 'up') selected = Math.max(0, selected - 1);
			else if (key === 'down') selected = Math.min(entries.length - 1, selected + 1);
			else return;
			tui.requestRender();
		},
		render(width: number) {
			const entry = entries[selected]!, t = themeOf(entry);
			const c = panelChrome(t, width, tui.terminal.rows, tui);
			const lw = c.narrow ? c.inner : Math.min(24, Math.max(18, Math.floor(c.inner * .22)));
			const rw = c.narrow ? c.inner : Math.max(1, c.inner - lw - 3);
			const list = entries.map((e, i) => {
				const active = e.id === chosen ? `${GLYPH.dot} ` : '  ';
				const swatch = gradient('█'.repeat(4), borderBands(themeOf(e)).filter((_, j) => j % 2 === 0 || j === 5).slice(0, 4));
				const name = `${i === selected ? GLYPH.caret : ' '} ${active}${e.label}`;
				const pad = Math.max(1, lw - visibleWidth(name) - 5);
				return c.paint(name + ' '.repeat(pad), 'text', i === selected) + swatch + ' ';
			});
			const preview = moodPreview(t, entry, options.now(), rw);
			const divider = t.fg('border', ` ${GLYPH.box.v} `);
			const body = c.narrow ? [...list, '', ...preview]
				: Array.from({ length: Math.max(list.length, preview.length) }, (_, i) => c.fit(list[i] ?? '', lw) + divider + (preview[i] ?? ''));
			const auto = moodAt(options.now());
			const status = `${entries.length} moods · Auto now: ${MOODS.find(m => m.name === auto.mood)!.label} until ${hh(auto.until)}`;
			return panelPage(c, t.bold('Moods'), body, {
				bottom: [c.paint(status, 'muted'), c.paint('↑↓ preview · Enter apply · Esc cancel', 'muted')],
			}).lines;
		},
	};
}

/** Sample surfaces painted with the mood's own theme tokens. */
export function moodPreview(t: Theme, entry: Entry, now: Date, width: number): string[] {
	const w = Math.max(1, width);
	const strip = borderBands(t);
	const pad = (text: string) => text + ' '.repeat(Math.max(0, w - visibleWidth(text)));
	const lines = [
		t.bold(t.fg('accent', entry.label)) + t.fg('muted', ` · ${entry.blurb}`),
		strip.length ? gradient('█'.repeat(Math.min(w, 48)), strip) : t.fg('accent', '█'.repeat(Math.min(w, 48))),
		['accent', 'success', 'warning', 'error', 'muted'].map(token => t.fg(token as 'accent', `${GLYPH.dot} ${token}`)).join('  '),
		'',
	];
	if (entry.id === 'auto') {
		const { mood } = moodAt(now);
		lines.push(t.fg('accent', 'Schedule'), ...SCHEDULE.map(([start, name], i) => {
			const label = MOODS.find(m => m.name === name)!.label, next = SCHEDULE[(i + 1) % SCHEDULE.length]![0];
			const current = name === mood;
			return (current ? t.fg('success', `${GLYPH.dot} `) : '  ') + t.fg(current ? 'text' : 'muted', `${hh(start)}–${hh(next)}  ${label}`);
		}), t.fg('muted', '  Paper stays manual: the clock cannot change your terminal background.'),
		t.fg('muted', '  Picking another theme in /settings pauses Auto.'), '');
	}
	lines.push(
		t.bg('userMessageBg', t.fg('userMessageText', pad(' › make the panels feel like a retro terminal'))),
		'',
		t.fg('mdHeading', t.bold('## Plan')),
		t.fg('mdListBullet', '• ') + 'Stepped gradient frames from ' + t.fg('mdCode', 'ornament.ts'),
		t.fg('mdListBullet', '• ') + 'See ' + t.fg('mdLink', 'the design notes') + t.fg('mdLinkUrl', ' (VISUAL-PLAN.md)'),
		t.fg('mdQuoteBorder', '│ ') + t.fg('mdQuote', 'One look, full strength.'),
		'',
		t.fg('syntaxKeyword', 'const ') + t.fg('syntaxVariable', 'glow') + t.fg('syntaxOperator', ' = ') + t.fg('syntaxFunction', 'bands')
			+ t.fg('syntaxPunctuation', '(') + t.fg('syntaxType', 'Accent') + t.fg('syntaxPunctuation', ', ') + t.fg('syntaxString', "'success'")
			+ t.fg('syntaxPunctuation', ', ') + t.fg('syntaxNumber', '6') + t.fg('syntaxPunctuation', ')') + t.fg('syntaxComment', ' // retro'),
		t.fg('toolDiffAdded', '+ border: stepped gradient'),
		t.fg('toolDiffRemoved', '- border: flat accent'),
		t.fg('toolDiffContext', '  title tab stays'),
		'',
		t.bg('toolSuccessBg', pad(t.fg('toolTitle', ' ✓ read ') + t.fg('toolOutput', 'README.md · 42 lines'))),
		t.bg('toolErrorBg', pad(t.fg('toolTitle', ' ✗ bash ') + t.fg('error', 'exit 1'))),
		'',
		t.fg('muted', 'thinking ') + (['thinkingOff', 'thinkingMinimal', 'thinkingLow', 'thinkingMedium', 'thinkingHigh', 'thinkingXhigh', 'thinkingMax'] as const)
			.map(token => t.fg(token, GLYPH.shade[3].repeat(2))).join(''),
		t.fg('thinkingText', t.italic('thinking: weighing amber against green phosphor…')),
	);
	return lines;
}
