import { Input, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import type { Theme } from '@earendil-works/pi-coding-agent';
import { GLYPH, borderBands, cached, createMotion, ink, motionEnabled } from './ornament';

// One source of truth for centered panel chrome. Keep extension data/actions outside it.
export const PANEL = { width: 180, narrowAt: 68, listWidth: 40, gap: 2, cardWidth: 96 };
type PanelHost = { terminal: { rows: number; columns?: number }; children?: { render(width: number): string[] }[]; requestRender?(): void };
// A full-screen surface with a centered, width-capped body and vertical breathing room.
export function panelViewport(host?: PanelHost, rows = host?.terminal.rows ?? 30) {
	const top = Math.max(0, Math.min(PANEL.gap, Math.floor((rows - 1) / 2)));
	const bottom = top;
	const columns = host?.terminal.columns ?? PANEL.width;
	const width = Math.max(1, Math.min(PANEL.width, columns));
	const height = Math.max(1, rows - top - bottom);
	return { top, bottom, width, height };
}
// Pi resolves option factories only once; getters keep the screen responsive on resize.
export const panelOverlay = (host?: () => PanelHost | undefined) => ({ overlay: true as const, overlayOptions: {
	anchor: 'top-left' as const, get width() { return host?.()?.terminal.columns ?? PANEL.width; },
	get maxHeight() { return host?.()?.terminal.rows ?? 30; }, margin: 0,
} });

// Open screens, newest last, so panelDismiss() can collapse the one being closed.
const openScreens: { collapse(onDone: () => void): void }[] = [];
/** Close the newest open panel with a short centre-collapse, then call `done` (immediate without motion). */
export function panelDismiss(done: () => void) {
	const screen = openScreens.at(-1);
	if (!screen || !motionEnabled()) { done(); return; }
	screen.collapse(done);
}
// Centre unfold/collapse: keep the frame's first/last rows and reveal the middle rows from the centre.
function unfold(body: string[], height: number, progress: number) {
	const shown = Math.max(2, Math.min(height, Math.round(progress * height)));
	if (shown >= height) return body;
	const out: string[] = Array(height).fill('');
	const start = Math.floor((height - shown) / 2), inner = shown - 2;
	const from = Math.max(1, Math.floor((height - inner) / 2));
	out[start] = body[0] ?? '';
	for (let i = 0; i < inner; i++) out[start + 1 + i] = body[from + i] ?? '';
	out[start + shown - 1] = body[height - 1] ?? '';
	return out;
}

/** Mask the whole conversation/dock, while keeping panel layout and mouse coordinates local. */
export function panelScreen<T extends { render(width: number): string[]; handleMouse?(event: any): any }>(component: T,
	host: () => PanelHost | undefined, enabled: () => boolean = () => true): T {
	let left = 0, top = 0, bodyWidth = 0, bodyHeight = 0;
	let opened = false, closing = false, registered = false;
	const motion = createMotion(() => host()?.requestRender?.(), { duration: 150 });
	const unregister = () => { const i = openScreens.indexOf(controller); if (i >= 0) openScreens.splice(i, 1); registered = false; };
	const controller = {
		collapse(onDone: () => void) {
			if (closing) return;
			closing = true;
			let called = false;
			motion.start(() => { if (called) return; called = true; unregister(); onDone(); });
		},
	};
	return new Proxy(component, {
		get(target, key) {
			if (key === 'render') return (width: number) => {
				if (!enabled()) return target.render(width);
				if (!opened) { opened = true; if (!registered) { openScreens.push(controller); registered = true; } motion.start(); }
				const screenWidth = Math.max(1, width), rows = Math.max(1, host()?.terminal.rows ?? 30);
				const viewport = panelViewport(host(), rows);
				bodyWidth = Math.min(screenWidth, viewport.width); bodyHeight = viewport.height;
				left = Math.floor((screenWidth - bodyWidth) / 2); top = viewport.top;
				let body = target.render(bodyWidth);
				if (motion.active) body = unfold(body, body.length, closing ? 1 - motion.progress : motion.progress);
				else if (closing) body = [];
				return Array.from({ length: rows }, (_, row) => {
					const line = row >= top && row < top + bodyHeight ? body[row - top] ?? '' : '';
					const padded = ' '.repeat(left) + truncateToWidth(line, bodyWidth);
					return padded + ' '.repeat(Math.max(0, screenWidth - visibleWidth(padded)));
				});
			};
			if (key === 'handleMouse') return (event: any) => {
				if (!enabled()) return target.handleMouse?.(event);
				if (closing) return { handled: true };
				if (event.x < left || event.x >= left + bodyWidth || event.y < top || event.y >= top + bodyHeight) return { handled: false };
				return target.handleMouse?.({ ...event, x: event.x - left, y: event.y - top, width: bodyWidth, height: bodyHeight });
			};
			if (key === 'handleInput' && typeof (target as any).handleInput === 'function')
				return (data: string) => { if (!closing) return (target as any).handleInput(data); };
			if (key === 'dispose') return () => { motion.stop(); unregister(); return (target as any).dispose?.(); };
			const value = Reflect.get(target, key, target);
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
}
export function panelChrome(theme: Theme, width: number, terminalRows: number, host?: PanelHost) {
	const w = Math.max(1, Math.min(PANEL.width, width)), inner = Math.max(0, w - 4);
	const narrow = w < PANEL.narrowAt;
	const height = panelViewport(host, terminalRows).height;
	const paint = (text: string, role: 'text'|'accent'|'muted'|'border'|'success'|'warning'|'error' = 'text', selected = false) =>
		selected ? theme.style(text, { fg: 'text', bg: 'userMessageBg' }) : theme.fg(role, text);
	const fit = (text: string, size: number) => {
		const clipped = truncateToWidth(text, Math.max(0, size));
		return clipped + ' '.repeat(Math.max(0, size - visibleWidth(clipped)));
	};
	// Stepped retro gradient: left edge = first band, right edge = last band, top/bottom step across.
	const steps = borderBands(theme), first = steps[0], last = steps[steps.length - 1];
	const bandAt = (col: number) => steps[Math.min(steps.length - 1, Math.floor(col * steps.length / w))]!;
	const inkCols = (text: string, start: number) => {
		if (!steps.length) return paint(text, 'accent');
		let out = '', run = '', current = -1, col = start;
		for (const ch of Array.from(text)) {
			const band = bandAt(col++);
			if (band !== current && run) { out += ink(current, run); run = ''; }
			current = band; run += ch;
		}
		return out + (run ? ink(current, run) : '');
	};
	const sideL = first === undefined ? paint(`${GLYPH.box.v} `, 'accent') : ink(first, `${GLYPH.box.v} `);
	const sideR = last === undefined ? paint(` ${GLYPH.box.v}`, 'accent') : ink(last, ` ${GLYPH.box.v}`);
	const frame = (text: string) => sideL + fit(text, inner) + sideR;
	// Optional notched tab in the top border: ╭──┤ Title ├──────╮ (wide layouts only).
	const border = (top: boolean, tab?: string, force = false) => cached(theme, `border:${w}:${top}:${tab ?? ''}:${force}`, () => {
		const b = GLYPH.box, line = Math.max(0, w - 2);
		const label = tab && (!narrow || (force && w >= 20)) ? truncateToWidth(tab, Math.max(0, w - 12)) : '';
		if (!top || !label) return inkCols(`${top ? b.tl : b.bl}${b.h.repeat(line)}${top ? b.tr : b.br}`, 0);
		const lw = visibleWidth(label), head = `${b.tl}${b.h.repeat(2)}${GLYPH.notch.left}`;
		const tail = `${GLYPH.notch.right}${b.h.repeat(Math.max(0, w - 4 - lw - 2 - 2))}${b.tr}`;
		return inkCols(head, 0) + ' ' + theme.bold(theme.fg('accent', label)) + ' ' + inkCols(tail, 4 + lw + 2);
	});
	let tabLabel: string | undefined;
	const title = (label: string, search: Input, searching: boolean) => {
		if (!narrow) tabLabel = label;
		const searchWidth = Math.min(34, Math.floor(inner * .45));
		const searchLabel = search.getValue() ? `Filter: ${search.getValue()}` : '/ Search';
		const field = searching ? paint('/ ', 'accent') + search.render(Math.max(1, searchWidth - 2))[0]
			: paint(truncateToWidth(searchLabel, searchWidth), 'muted');
		return narrow ? theme.bold(label) : ' '.repeat(Math.max(0, inner - searchWidth)) +
			(searching ? fit(field, searchWidth) : ' '.repeat(Math.max(0, searchWidth - visibleWidth(field))) + field);
	};
	const searchRow = (search: Input, searching: boolean) => frame(searching ? search.render(Math.max(1, inner))[0]
		: paint(search.getValue() ? `Filter: ${search.getValue()}` : '/ Search', 'muted'));
	// title() moves the label into the top-border tab; finish() swaps the plain border for it.
	const finish = (lines: string[]) => {
		if (tabLabel !== undefined && lines[0] === border(true)) lines = [border(true, tabLabel), ...lines.slice(1)];
		return lines.slice(0, height).map(line => truncateToWidth(line, w));
	};
	return { w, inner, narrow, height, paint, fit, frame, border, title, searchRow, finish };
}

// ── Split layout: the explorer / Git changes look, shared by every list + details panel ──
// Two framed boxes side by side: a list box (title row, rows, status, help) and a detail box
// whose title sits in the notched top-border tab, followed by a muted facts row. Narrow
// terminals show only the focused box at full width.
export type SplitPane = {
	/** Notched tab title (detail box). Narrow boxes show it as a bold first row instead. */
	tab?: string;
	/** First content row: the list box's title/search row, or the detail box's facts row. */
	heading?: string;
	rows: string[];
	status?: string;
	help?: string;
};
export function splitLayout(width: number, host?: PanelHost, terminalRows = host?.terminal.rows ?? 30) {
	const total = Math.max(1, Math.min(PANEL.width, width));
	const narrow = total < PANEL.narrowAt;
	const left = narrow ? total : Math.max(24, Math.min(PANEL.listWidth, Math.floor(total * .34)));
	const right = narrow ? total : total - left;
	const height = panelViewport(host, terminalRows).height;
	return { total, narrow, left, right, leftInner: Math.max(1, left - 4), rightInner: Math.max(1, right - 4), height, body: Math.max(1, height - 5) };
}
function splitBox(theme: Theme, width: number, rows: number, host: PanelHost | undefined, pane: SplitPane, body: number, single: boolean) {
	const c = panelChrome(theme, width, rows, host);
	const muted = (text?: string) => c.frame(theme.fg('muted', text ? ` ${text.trimStart()}` : ''));
	const head = pane.tab === undefined ? [c.border(true), c.frame(pane.heading ?? '')]
		: single && c.narrow ? [c.border(true), c.frame(theme.bold(theme.fg('accent', pane.tab)))]
		: [c.border(true, pane.tab, true), c.frame(pane.heading ?? '')];
	return [...head, ...Array.from({ length: body }, (_, i) => c.frame(pane.rows[i] ?? '')),
		muted(pane.status), muted(pane.help), c.border(false)];
}
/** Render list + detail boxes. `focus` picks the box shown on narrow terminals. */
export function renderSplit(theme: Theme, width: number, host: PanelHost | undefined, left: SplitPane, right: SplitPane,
	focus: 'left' | 'right' = 'left', terminalRows = host?.terminal.rows ?? 30) {
	const L = splitLayout(width, host, terminalRows);
	const full = panelChrome(theme, L.total, terminalRows, host);
	if (L.narrow) return full.finish(splitBox(theme, L.total, terminalRows, host, focus === 'left' ? left : right, L.body, true));
	const a = splitBox(theme, L.left, terminalRows, host, left, L.body, false), b = splitBox(theme, L.right, terminalRows, host, right, L.body, false);
	return full.finish(a.map((line, i) => full.fit(line, L.left) + (b[i] ?? '')));
}
/** List-box title row: bold title on the left, search hint / live filter on the right. */
export function splitHeading(theme: Theme, inner: number, title: string, search?: Input, searching = false) {
	if (search && searching) return theme.fg('accent', '/ ') + (search.render(Math.max(1, inner - 2))[0] ?? '');
	const hint = !search ? '' : search.getValue() ? `filter: ${search.getValue()}` : '/ search';
	const room = Math.max(0, inner - visibleWidth(hint) - 2);
	const label = truncateToWidth(title, room);
	return `${theme.bold(label)}${' '.repeat(Math.max(1, inner - visibleWidth(label) - visibleWidth(hint)))}${theme.fg(search?.getValue() ? 'accent' : 'muted', hint)}`;
}
/** One list row: highlighted when selected in the focused box, underlined when the box is unfocused. */
export function splitItem(theme: Theme, inner: number, text: string, selected = false, focused = true, suffix = '') {
	const room = Math.max(1, inner - 1 - visibleWidth(suffix) - (suffix ? 1 : 0));
	let label = truncateToWidth(text, room);
	if (selected && !focused) label = theme.underline(label);
	const line = ` ${label}${' '.repeat(Math.max(0, room - visibleWidth(label)))}${suffix ? ' ' + suffix : ''}`;
	return selected && focused ? theme.style(truncateToWidth(line, inner) + ' '.repeat(Math.max(0, inner - visibleWidth(line))), { fg: 'text', bg: 'userMessageBg' }) : line;
}
/** Section label inside a list box (Git changes' group style). */
export const splitSection = (theme: Theme, label: string, count?: string | number, inner = 0) => {
	const text = ` ${theme.bold(theme.fg('muted', label))}`;
	if (count === undefined) return text;
	const tail = String(count);
	return text + ' '.repeat(Math.max(1, inner - visibleWidth(text) - tail.length)) + theme.fg('dim', tail);
};

/** Centre a compact card (dialogs, approval gates) inside a full-screen panel. The wrapped
 *  component renders at `maxWidth` columns and receives the available height as a 2nd argument. */
export function panelCard<T extends { render(width: number, maxHeight?: number): string[] }>(component: T,
	host: () => PanelHost | undefined, maxWidth = PANEL.cardWidth) {
	return new Proxy(component, {
		get(target, key) {
			if (key === 'render') return (width: number) => {
				const h = host(), height = panelViewport(h, h?.terminal.rows ?? 30).height;
				const cw = Math.max(1, Math.min(width, maxWidth));
				const lines = target.render(cw, height).slice(0, height);
				const top = Math.max(0, Math.floor((height - lines.length) / 2.5));
				const left = ' '.repeat(Math.max(0, Math.floor((width - cw) / 2)));
				return [...Array(top).fill(''), ...lines.map(line => left + line)];
			};
			const value = Reflect.get(target, key, target);
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
}

/** Conversation/form surface with a bounded body and pinned status/input/help rows. */
export function panelPage(chrome: ReturnType<typeof panelChrome>, title: string, body: string[],
	options: { offset?: number; focusLine?: number; bottom: string[] }) {
	const tabbed = !chrome.narrow;
	const bodyHeight = Math.max(1, chrome.height - (tabbed ? 2 : 3) - options.bottom.length);
	let offset = Math.max(0, Math.min(options.offset ?? 0, Math.max(0, body.length - bodyHeight)));
	if (options.focusLine !== undefined) {
		if (options.focusLine < offset) offset = options.focusLine;
		if (options.focusLine >= offset + bodyHeight) offset = options.focusLine - bodyHeight + 1;
	}
	const visible = Array.from({ length: bodyHeight }, (_, i) => body[offset + i] ?? '');
	const lines = [...(tabbed ? [chrome.border(true, title)] : [chrome.border(true), chrome.frame(chrome.paint(title, 'accent'))]),
		...visible.map(chrome.frame), ...options.bottom.map(chrome.frame), chrome.border(false)];
	return { lines: chrome.finish(lines), offset, bodyHeight };
}

type Keys = { matches(data: string, action: string): boolean };
export function panelKey(data: string, keys: Keys) {
	if (keys.matches(data, 'tui.select.cancel')) return 'cancel';
	if (keys.matches(data, 'tui.select.confirm')) return 'confirm';
	if (keys.matches(data, 'tui.select.up') || data === 'k') return 'up';
	if (keys.matches(data, 'tui.select.down') || data === 'j') return 'down';
	if (matchesKey(data, 'tab') || matchesKey(data, 'shift+tab')) return 'focus';
	if (matchesKey(data, 'left')) return 'left';
	if (matchesKey(data, 'right')) return 'right';
	if (matchesKey(data, 'backspace')) return 'clear';
	if (data === '/') return 'search';
}

/** Searchable browser: extension supplies rows, details, and optional domain actions. */
export function createBrowserPanel<T>(tui: { terminal: { rows: number }; requestRender(): void }, theme: Theme, keys: Keys,
	done: () => void, config: {
	title: string; group: string; items(): readonly T[]; searchText(item: T): string;
	label(item: T): string; details(item: T): string[]; status?(): string;
	help?: string; action?(data: string, items: T[]): boolean;
	initialSelection?(item: T): boolean;
	confirm?(item: T): void;
	// Adjacent items with the same section share a non-selectable heading.
	section?(item: T): string;
	itemAction?(data: string, item: T): boolean;
	/** Detail tab label (defaults to the plain list label). */
	detailTitle?(item: T): string;
	/** Muted facts row under the detail tab. */
	facts?(item: T): string;
}) {
	const search = new Input();
	const confirmHelp = config.confirm ? ' · Enter select' : '';
	let selected = config.initialSelection ? Math.max(0, config.items().findIndex(config.initialSelection)) : 0;
	let detailOffset = 0, detailsFocused = false, searching = false, focused = true;
	let available = 1, detailLength = 0;
	const items = () => config.items().filter(item => config.searchText(item).toLowerCase().includes(search.getValue().toLowerCase()));
	const refresh = () => tui.requestRender();
	return {
		get focused() { return focused; },
		set focused(value: boolean) { focused = value; search.focused = value && searching; },
		capturesViewportInput: true,
		invalidate() { search.invalidate(); },
		handleInput(data: string) { this.handleKey(data); },
		handleKey(data: string) {
			const key = panelKey(data, keys);
			if (searching) {
				if (key === 'cancel' || key === 'confirm') { searching = false; search.focused = false; }
				else search.handleInput(data);
				selected = 0; detailOffset = 0; refresh(); return;
			}
			if (key === 'cancel' || data === 'q') {
				if (detailsFocused) detailsFocused = false; else { panelDismiss(done); return; }
			} else if (key === 'focus') detailsFocused = !detailsFocused;
			else if (key === 'left') detailsFocused = false;
			else if (key === 'confirm' && config.confirm) {
				const item = items()[selected];
				if (item !== undefined) config.confirm(item);
				return;
			} else if (key === 'right' || key === 'confirm') detailsFocused = true;
			else if (key === 'search') { searching = true; detailsFocused = false; search.focused = focused; }
			else if (key === 'clear') { search.setValue(''); selected = 0; detailOffset = 0; }
			else {
				const step = matchesKey(data, 'shift+up') ? -5 : matchesKey(data, 'shift+down') ? 5
					: matchesKey(data, 'pageUp') ? -available : matchesKey(data, 'pageDown') ? available
					: key === 'up' ? -1 : key === 'down' ? 1 : 0;
				if (step) {
					if (detailsFocused) detailOffset = Math.max(0, Math.min(Math.max(0, detailLength - available), detailOffset + step));
					else { selected = Math.max(0, Math.min(items().length - 1, selected + step)); detailOffset = 0; }
				} else {
					const list = items(), item = list[selected];
					if (item !== undefined && config.itemAction?.(data, item)) {
						selected = Math.max(0, items().indexOf(item)); detailOffset = 0;
					} else if (config.action?.(data, list)) { selected = 0; detailOffset = 0; }
				}
			}
			refresh();
		},
		render(width: number) {
			const L = splitLayout(width, tui as PanelHost);
			available = L.body;
			const list = items(); selected = Math.max(0, Math.min(selected, list.length - 1));
			const item = list[selected];
			const measure = Math.max(1, L.rightInner - 1);
			const detail = item !== undefined ? config.details(item).flatMap(line => line ? wrapTextWithAnsi(line, measure) : ['']) : ['No matches. Backspace clears the filter.'];
			detailLength = detail.length; detailOffset = Math.min(detailOffset, Math.max(0, detail.length - available));
			const rows: (number | string)[] = [];
			let previousSection: string | undefined;
			for (let index = 0; index < list.length; index++) {
				const section = config.section?.(list[index]);
				if (available > 1 && section !== undefined && section !== previousSection) rows.push(section);
				previousSection = section;
				rows.push(index);
			}
			const selectedRow = rows.indexOf(selected);
			const start = Math.max(0, Math.min(selectedRow - Math.floor((available - 1) / 2), rows.length - available));
			const listFocused = !detailsFocused;
			const leftRows = Array.from({ length: available }, (_, row) => {
				const entry = rows[start + row];
				if (typeof entry === 'string') return splitSection(theme, entry);
				if (entry === undefined) return row === 0 && !list.length ? theme.fg('dim', ' (no matches)') : '';
				return splitItem(theme, L.leftInner, config.label(list[entry]!), entry === selected, listFocused);
			});
			const rightRows = detail.slice(detailOffset, detailOffset + available).map(line => ' ' + line);
			const tabName = item !== undefined ? (config.detailTitle?.(item) ?? config.label(item)).replace(/\x1b\[[0-9;]*m/g, '').trim() : '';
			const narrowHelp = L.narrow && config.help ? ` · ${config.help}` : '';
			const left: SplitPane = {
				heading: splitHeading(theme, L.leftInner, config.title, search, searching),
				rows: leftRows,
				status: L.narrow && config.status ? `${list.length ? selected + 1 : 0} / ${list.length} · ${config.status()}` : `${list.length ? selected + 1 : 0} / ${list.length}`,
				help: listFocused ? `↑↓ browse${config.confirm ? ' · ⏎ pick' : ''} · → details${narrowHelp}${L.narrow ? ' · esc close' : ''}` : '← list · esc back',
			};
			const end = Math.min(detail.length, detailOffset + available);
			const right: SplitPane = {
				tab: `${detailsFocused ? '● ' : ''}${tabName ? `DETAILS · ${tabName}` : 'DETAILS'}`,
				heading: item !== undefined && config.facts ? theme.fg('muted', ` ${config.facts(item)}`) : '',
				rows: rightRows,
				status: [config.status?.(), detail.length > available ? `${detailOffset + 1}–${end}/${detail.length}` : ''].filter(Boolean).join(' · '),
				help: detailsFocused ? `↑↓ scroll · Shift+↑↓ 5 · PgUp/PgDn${confirmHelp} · ← list`
					: [config.help, 'Tab focus', 'esc close'].filter(Boolean).join(' · '),
			};
			return renderSplit(theme, width, tui as PanelHost, left, right, detailsFocused ? 'right' : 'left');
		},
	};
}
