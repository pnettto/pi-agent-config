/**
 * /ctx: context treemap. Shows what fills the model context, split into four groups
 * (system / tool results / files / chat), sized by estimated tokens (chars ÷ 4, images
 * a flat 1,200), computed once when the panel opens. Nothing is sent to the model.
 *
 * Keys: ←→ group · ↑↓ item · b jump to biggest · Enter preview item · Esc back/close
 */

import type { ExtensionAPI, ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import { matchesKey, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import { bands, cached, ink, inkBg, palette, xterm256, xtermLuma, GLYPH } from './shared/ornament';
export { xtermLuma };
import { panelDismiss, panelKey, panelOverlay, panelScreen, renderSplit, splitItem, splitLayout, splitSection } from './shared/panel';

export const IMAGE_TOKENS = 1200;
export const tokens = (chars: number) => Math.ceil(chars / 4);

export type Group = 'system' | 'tools' | 'files' | 'chat';
export const GROUPS: { id: Group; label: string }[] = [
	{ id: 'system', label: 'System' }, { id: 'tools', label: 'Tool results' },
	{ id: 'files', label: 'Files' }, { id: 'chat', label: 'Chat' },
];
export type Item = { group: Group; label: string; tokens: number; text: string };
export type Model = { items: Item[]; groups: { id: Group; label: string; tokens: number; items: Item[] }[]; total: number };

const oneLine = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const FILE_TOOLS = new Set(['read']);

type Block = { type: string; text?: string; thinking?: string; name?: string; id?: string; arguments?: unknown };
function blocksText(content: unknown): { text: string; images: number } {
	if (typeof content === 'string') return { text: content, images: 0 };
	let text = '', images = 0;
	for (const b of (Array.isArray(content) ? content : []) as Block[]) {
		if (b?.type === 'text') text += (text ? '\n' : '') + (b.text ?? '');
		else if (b?.type === 'thinking') text += (text ? '\n' : '') + (b.thinking ?? '');
		else if (b?.type === 'toolCall') text += (text ? '\n' : '') + `${b.name} ${JSON.stringify(b.arguments ?? {})}`;
		else if (b?.type === 'image') images++;
	}
	return { text, images };
}
const item = (group: Group, label: string, text: string, images = 0): Item =>
	({ group, label: oneLine(label) || '(empty)', text, tokens: tokens(text.length) + images * IMAGE_TOKENS });

/** Split the system prompt into named sections: top-level `<tag>` blocks plus the text around them. */
export function systemSections(prompt: string): { name: string; text: string }[] {
	const out: { name: string; text: string }[] = [];
	const re = /^<([A-Za-z_][\w-]*)(?:\s[^>]*)?>[\s\S]*?^<\/\1>/gm;
	let last = 0, m: RegExpExecArray | null;
	const plain = (text: string, name: string) => { if (text.trim()) out.push({ name, text }); };
	while ((m = re.exec(prompt))) {
		plain(prompt.slice(last, m.index), last ? 'prompt text' : 'preamble');
		out.push({ name: `<${m[1]}>`, text: m[0] });
		last = m.index + m[0].length;
	}
	plain(prompt.slice(last), last ? 'prompt text' : 'system prompt');
	return out;
}

/** Build the treemap model from model-visible messages, the system prompt and the active tool schemas. */
export function buildModel(messages: readonly any[], systemPrompt = '', tools: readonly { name: string; description?: string; parameters?: unknown }[] = []): Model {
	const items: Item[] = [];
	for (const s of systemSections(systemPrompt)) items.push(item('system', s.name, s.text));
	for (const t of tools) items.push(item('system', `tool schema: ${t.name}`, `${t.name}\n${t.description ?? ''}\n${JSON.stringify(t.parameters ?? {})}`));
	const calls = new Map<string, Block>();
	for (const m of messages) {
		if (!m || m.role === 'system') continue;
		if (m.role === 'user') {
			const { text, images } = blocksText(m.content);
			items.push(item('chat', `you: ${text.split('\n')[0]}`, text, images));
		} else if (m.role === 'assistant') {
			const { text, images } = blocksText(m.content);
			const blocks = (Array.isArray(m.content) ? m.content : []) as Block[];
			for (const b of blocks) if (b?.type === 'toolCall' && b.id) calls.set(b.id, b);
			const said = blocks.find(b => b?.type === 'text' && oneLine(b.text))?.text;
			const call = blocks.find(b => b?.type === 'toolCall');
			items.push(item('chat', said ? `model: ${said}` : call ? `model → ${call.name}` : 'model: thinking', text, images));
		} else if (m.role === 'toolResult') {
			const { text, images } = blocksText(m.content);
			const args = (calls.get(m.toolCallId)?.arguments ?? {}) as Record<string, unknown>;
			const name = String(m.toolName ?? calls.get(m.toolCallId)?.name ?? 'tool');
			const hint = oneLine(args.path ?? args.command ?? args.pattern ?? args.query ?? args.url ?? '');
			items.push(item(FILE_TOOLS.has(name) ? 'files' : 'tools', FILE_TOOLS.has(name) ? hint || name : `${name}${hint ? `: ${hint}` : ''}`, text, images));
		} else if (m.role === 'bashExecution') {
			if (!m.excludeFromContext) items.push(item('tools', `! ${m.command}`, `${m.command}\n${m.output ?? ''}`));
		} else if (m.role === 'custom') {
			const { text, images } = blocksText(m.content);
			items.push(item('chat', `${m.customType ?? 'custom'}: ${text.split('\n')[0]}`, text, images));
		} else if (m.role === 'compactionSummary' || m.role === 'branchSummary') {
			items.push(item('chat', m.role === 'compactionSummary' ? 'compaction summary' : 'branch summary', String(m.summary ?? '')));
		}
	}
	const groups = GROUPS.map(g => {
		const own = items.filter(i => i.group === g.id).sort((a, b) => b.tokens - a.tokens);
		return { ...g, items: own, tokens: own.reduce((n, i) => n + i.tokens, 0) };
	});
	return { items, groups, total: groups.reduce((n, g) => n + g.tokens, 0) };
}

export const fmt = (n: number) => n < 1000 ? `${n}` : n < 100_000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : n < 1e6 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(1)}M`;

/** Largest-remainder split of `total` cells, at least `min` per non-zero size; drops the smallest if they can't fit. */
export function allocate(sizes: readonly number[], total: number, min = 1): number[] {
	const out = sizes.map(() => 0);
	let live = sizes.map((s, i) => [s, i] as const).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0]);
	while (live.length * min > total && live.length) live = live.slice(0, -1);
	if (!live.length) return out;
	const free = total - live.length * min, sum = live.reduce((n, [s]) => n + s, 0);
	const raw = live.map(([s]) => s / sum * free);
	live.forEach(([, i], k) => { out[i] = min + Math.floor(raw[k]!); });
	let left = total - out.reduce((a, b) => a + b, 0);
	const order = live.map(([, i], k) => [raw[k]! - Math.floor(raw[k]!), i] as const).sort((a, b) => b[0] - a[0]);
	for (let k = 0; left > 0 && order.length; k = (k + 1) % order.length, left--) out[order[k]![1]]!++;
	return out;
}

/** Plain-text clip with an ellipsis (truncateToWidth inserts resets, which would break the block background). */
export function clip(text: string, width: number) {
	if (visibleWidth(text) <= width) return text;
	let out = '';
	for (const ch of Array.from(text)) { if (visibleWidth(out + ch) > width - 1) break; out += ch; }
	return width > 0 ? out + '…' : '';
}
const onBand = (bg: number, text: string, bold = false) =>
	inkBg(bg, ink(xtermLuma(bg) > 0.5 ? 16 : 231, bold ? `\x1b[1m${text}\x1b[22m` : text));

function groupShades(theme: Theme) {
	return cached(theme, 'ctx:shades', () => {
		const p = palette(theme);
		if (!p?.accent) return undefined;
		const base = { system: p.accent, tools: p.warning, files: p.success, chat: p.muted } as const;
		const out = {} as Record<Group, { shades: number[]; hot: number }>;
		for (const g of GROUPS) out[g.id] = { shades: bands(base[g.id], p.dim, 4).slice(0, 3), hot: xterm256(p.text) };
		return out;
	});
}

export type View = { group: number; item: number; preview: boolean; previewOffset: number };
export const initialView = (model: Model): View => ({ ...jumpBiggest(model), preview: false, previewOffset: 0 });
export function jumpBiggest(model: Model) {
	let best = { group: 0, item: 0 }, size = -1;
	model.groups.forEach((g, gi) => { if (g.items[0] && g.items[0].tokens > size) { size = g.items[0].tokens; best = { group: gi, item: 0 }; } });
	return best;
}

/** Render the panel body (pure: model + view + size → lines). */
export function renderCtx(theme: Theme, model: Model, view: View, width: number, rows: number,
	usage?: { tokens: number | null; contextWindow: number } | null, host?: any) {
	const L = splitLayout(width, host, rows);
	const muted = (text: string) => theme.fg('muted', text);
	const group = model.groups[view.group], sel = group?.items[view.item];
	const reported = usage?.tokens != null ? ` · reported ${fmt(usage.tokens)} / ${fmt(usage.contextWindow)} (${Math.round(usage.tokens / usage.contextWindow * 100)}%)` : '';
	const shades = groupShades(theme);
	const swatch = (g: Group, i = 0) => shades ? ink(shades[g].shades[i]!, GLYPH.shade[3]!) : theme.fg('accent', GLYPH.shade[3]!);
	const legend = ' ' + model.groups.map((g, gi) => {
		const text = `${g.label} ${fmt(g.tokens)} ${model.total ? Math.round(g.tokens / model.total * 100) : 0}%`;
		return `${swatch(g.id)} ${gi === view.group ? theme.bold(theme.fg('text', text)) : muted(text)}`;
	}).join('   ');
	// List box: every group as a section, its items below (largest first), the selection kept in view.
	const list: { text: string; selected?: boolean; suffix?: string; section?: boolean }[] = [];
	model.groups.forEach((g, gi) => {
		list.push({ text: g.label, suffix: fmt(g.tokens), section: true });
		g.items.forEach((item, ii) => list.push({ text: item.label, suffix: fmt(item.tokens), selected: gi === view.group && ii === view.item }));
	});
	const at = Math.max(0, list.findIndex(r => r.selected));
	const start = Math.max(0, Math.min(at - Math.floor(L.body / 2), list.length - L.body));
	const leftRows = list.slice(start, start + L.body).map(r => r.section ? splitSection(theme, r.text, r.suffix, L.leftInner)
		: splitItem(theme, L.leftInner, ' ' + r.text, r.selected, !view.preview, muted(r.suffix ?? '')));
	const facts = sel ? `${group!.label} · ≈${fmt(sel.tokens)} tok · ${model.total ? (sel.tokens / model.total * 100).toFixed(1) : 0}% · ${view.item + 1}/${group!.items.length}` : 'Nothing in this group.';
	const height = Math.max(1, L.body - 2);
	let body: string[];
	if (view.preview && sel) {
		const lines = sel.text.split('\n').flatMap(l => wrapTextWithAnsi(l.replace(/\t/g, '  ').replace(/\x1b/g, '␛'), Math.max(1, L.rightInner - 1)));
		view.previewOffset = Math.max(0, Math.min(view.previewOffset, lines.length - L.body));
		body = Array.from({ length: L.body }, (_, i) => ' ' + (lines[view.previewOffset + i] ?? ''));
	} else body = [legend, '', ...treemap(theme, model, view, L.rightInner - 1, height).map(line => ' ' + line)];
	return renderSplit(theme, width, host, {
		heading: theme.bold(`Context · ≈${fmt(model.total)} tok`),
		rows: leftRows,
		status: facts,
		help: view.preview ? '← back · esc back' : '↑↓ item · ←→ group · b biggest',
	}, {
		tab: view.preview && sel ? `PREVIEW · ${sel.label}` : `TREEMAP · ≈${fmt(model.total)} tok`,
		heading: muted(` ≈${model.total.toLocaleString('en-US')} tokens estimated (chars ÷ 4)${reported}`),
		rows: body,
		status: sel ? `${sel.label}` : '',
		help: view.preview ? '↑↓ scroll · PgUp/PgDn page · esc back' : '⏎ preview · esc close',
	}, 'right', rows);
}

/** Columns per group (sized by tokens); items stacked inside each column. */
export function treemap(theme: Theme, model: Model, view: View, width: number, height: number): string[] {
	const shades = groupShades(theme);
	const live = model.groups.filter(g => g.tokens > 0);
	if (!live.length) return Array.from({ length: height }, (_, i) => i === 0 ? theme.fg('muted', 'Context is empty.') : '');
	const gaps = live.length - 1;
	const widths = allocate(model.groups.map(g => g.tokens), Math.max(live.length, width - gaps), Math.min(6, Math.floor((width - gaps) / live.length)));
	const columns: string[][] = [];
	model.groups.forEach((g, gi) => {
		const w = widths[gi]!;
		if (!w) return;
		const fits = g.items.length <= height ? g.items.length : height - 1;
		const sizes = [...g.items.slice(0, fits).map(i => i.tokens)];
		const rest = g.items.slice(fits);
		if (rest.length) sizes.push(rest.reduce((n, i) => n + i.tokens, 0) || 1);
		const heights = allocate(sizes, height, 1);
		const col: string[] = [];
		heights.forEach((h, k) => {
			if (!h) return;
			const isRest = k === fits && rest.length > 0;
			const selected = gi === view.group && (isRest ? view.item >= fits : view.item === k);
			const label = isRest ? `+${rest.length} more ${fmt(sizes[k]!)}` : `${g.items[k]!.label} ${fmt(g.items[k]!.tokens)}`;
			const bg = shades ? (selected ? shades[g.id].hot : shades[g.id].shades[k % 3]!) : undefined;
			for (let r = 0; r < h; r++) {
				let text = r === 0 ? `${selected ? GLYPH.caret : ' '}${label}` : '';
				text = clip(text, w);
				text += ' '.repeat(Math.max(0, w - visibleWidth(text)));
				col.push(bg === undefined ? (selected ? theme.inverse(text) : theme.fg('accent', text)) : onBand(bg, text, selected));
			}
		});
		columns.push(col);
	});
	return Array.from({ length: height }, (_, r) => columns.map(col => col[r] ?? '').join(' '));
}

export function moveView(model: Model, view: View, key: string | undefined, data: string, pageRows = 10): 'close' | 'render' | undefined {
	if (view.preview) {
		if (key === 'cancel' || key === 'left' || data === 'q' || key === 'confirm') { view.preview = false; return 'render'; }
		const step = key === 'up' ? -1 : key === 'down' ? 1 : matchesKey(data, 'pageUp') ? -pageRows : matchesKey(data, 'pageDown') ? pageRows : 0;
		if (!step) return;
		view.previewOffset = Math.max(0, view.previewOffset + step); return 'render';
	}
	if (key === 'cancel' || data === 'q') return 'close';
	const nonEmpty = model.groups.map((g, i) => g.items.length ? i : -1).filter(i => i >= 0);
	if (key === 'left' || key === 'right' || data === 'h' || data === 'l') {
		const at = nonEmpty.indexOf(view.group), dir = key === 'left' || data === 'h' ? -1 : 1;
		const next = nonEmpty[(Math.max(0, at) + dir + nonEmpty.length) % Math.max(1, nonEmpty.length)];
		if (next !== undefined) { view.group = next; view.item = 0; }
		return 'render';
	}
	const count = model.groups[view.group]?.items.length ?? 0;
	if (key === 'up' || key === 'down') { view.item = Math.max(0, Math.min(count - 1, view.item + (key === 'up' ? -1 : 1))); return 'render'; }
	if (data === 'b') { Object.assign(view, jumpBiggest(model)); return 'render'; }
	if (key === 'confirm' && count) { view.preview = true; view.previewOffset = 0; return 'render'; }
}

export function collectModel(pi: ExtensionAPI, ctx: ExtensionContext): Model {
	const messages = ctx.sessionManager.buildSessionProjection().messages;
	const active = new Set(pi.getActiveTools?.() ?? []);
	const tools = (pi.getAllTools?.() ?? []).filter(t => active.has(t.name));
	return buildModel(messages, ctx.getSystemPrompt?.() ?? '', tools);
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand('ctx', {
		description: 'Context treemap: what fills the model context (estimate)',
		handler: async (_args, ctx) => {
			if (ctx.mode !== 'tui') return ctx.ui.notify('/ctx needs the TUI', 'warning');
			const model = collectModel(pi, ctx);
			const usage = ctx.getContextUsage?.();
			const view = initialView(model);
			let host: any;
			await ctx.ui.custom<void>((tui, theme, keys, done) => {
				host = tui;
				return panelScreen({
					render: (width: number) => renderCtx(theme, model, view, width, tui.terminal.rows, usage, tui),
					handleInput(data: string) {
						const result = moveView(model, view, panelKey(data, keys), data, Math.max(1, tui.terminal.rows - 12));
						if (result === 'close') panelDismiss(done);
						else if (result) tui.requestRender();
					},
					invalidate() {},
				}, () => host);
			}, panelOverlay(() => host));
		},
	});
}
