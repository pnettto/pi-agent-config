import { Editor, Input, matchesKey, truncateToWidth, wrapTextWithAnsi, type EditorTheme } from '@earendil-works/pi-tui';
import type { ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import type { PanelSelectOpts } from './dialogs.ts';
import { GLYPH } from './ornament';
import { panelCard, panelChrome, panelDismiss, panelOverlay, panelScreen } from './panel';

/**
 * Panel dialog implementation (TUI only). Extensions import ./dialogs.ts, which falls back to
 * native dialogs and loads this file lazily.
 *
 * Panel dialogs: drop-in replacements for ctx.ui.select / confirm / input / editor that open
 * as a compact card centred in a full-screen panel (same frame as every other panel), instead
 * of Pi's inline dialog above the input. Outside the TUI they fall back to the native dialogs,
 * so RPC/print modes and tests keep identical behaviour.
 *
 *   const ui = panelUi(ctx);
 *   const choice = await ui.select('Title\n\nBody lines…', ['Yes', 'No'], { timeout });
 *
 * The first line of a title becomes the card's tab; the remaining lines form a scrollable body.
 */

type Keys = { matches(data: string, action: string): boolean };
type Opts = { signal?: AbortSignal; timeout?: number };
type Field =
	| { kind: 'select'; options: string[] }
	| { kind: 'input'; placeholder?: string }
	| { kind: 'editor'; prefill?: string }
	| { kind: 'view' };
export type DialogSpec = { title: string; body: string[]; question?: string; notes?: string[] };

const split = (title: string) => {
	const [head = '', ...rest] = title.split('\n');
	while (rest[0] === '') rest.shift();
	return { title: head, body: rest };
};

/** The card component. `done(undefined)` means cancelled. Exported for tests and previews. */
export function createDialogCard(tui: { requestRender(): void }, theme: Theme, keys: Keys, done: (value: string | undefined) => void,
	spec: DialogSpec, field: Field, timeout?: number) {
	let selected = 0, offset = 0, bodyRows = 0, bodyLength = 0, focused = true, settled = false;
	let remaining = timeout && timeout > 0 ? Math.ceil(timeout / 1000) : 0;
	const input = field.kind === 'input' ? new Input() : undefined;
	const editorTheme: EditorTheme = {
		borderColor: (s) => theme.fg('accent', s),
		selectList: {
			selectedPrefix: (t) => theme.fg('accent', t), selectedText: (t) => theme.fg('accent', t),
			description: (t) => theme.fg('muted', t), scrollInfo: (t) => theme.fg('dim', t), noMatch: (t) => theme.fg('warning', t),
		},
	};
	const editor = field.kind === 'editor' ? new Editor(tui as any, editorTheme) : undefined;
	if (editor && field.kind === 'editor' && field.prefill) editor.setText(field.prefill);
	const finish = (value: string | undefined) => {
		if (settled) return;
		settled = true;
		if (timer) clearInterval(timer);
		done(value);
	};
	if (editor) editor.onSubmit = (text) => finish(text);
	const timer = remaining ? setInterval(() => {
		remaining -= 1;
		if (remaining <= 0) finish(undefined); else tui.requestRender();
	}, 1000) : undefined;
	(timer as any)?.unref?.();
	const scroll = (step: number) => { offset = Math.max(0, Math.min(Math.max(0, bodyLength - bodyRows), offset + step)); };
	return {
		get focused() { return focused; },
		set focused(value: boolean) { focused = value; if (input) input.focused = value; if (editor) editor.focused = value; },
		invalidate() { input?.invalidate(); editor?.invalidate(); },
		dispose() { if (timer) clearInterval(timer); },
		handleInput(data: string) {
			const page = Math.max(1, bodyRows - 1);
			if (matchesKey(data, 'pageUp')) scroll(-page);
			else if (matchesKey(data, 'pageDown')) scroll(page);
			else if (matchesKey(data, 'shift+up')) scroll(-5);
			else if (matchesKey(data, 'shift+down')) scroll(5);
			else if (keys.matches(data, 'tui.select.cancel')) return finish(undefined);
			else if (field.kind === 'select') {
				const n = field.options.length;
				if (keys.matches(data, 'tui.select.confirm')) return finish(field.options[selected]);
				if (keys.matches(data, 'tui.select.up') || data === 'k') selected = (selected - 1 + n) % n;
				else if (keys.matches(data, 'tui.select.down') || data === 'j') selected = (selected + 1) % n;
				else return;
			} else if (field.kind === 'view') {
				if (keys.matches(data, 'tui.select.confirm') || data === 'q' || matchesKey(data, 'left')) return finish('');
				if (keys.matches(data, 'tui.select.up') || data === 'k') scroll(-1);
				else if (keys.matches(data, 'tui.select.down') || data === 'j') scroll(1);
				else return;
			} else if (input) {
				if (keys.matches(data, 'tui.select.confirm')) return finish(input.getValue());
				input.handleInput(data);
			} else editor?.handleInput(data);
			tui.requestRender();
		},
		render(width: number, maxHeight = 200): string[] {
			const c = panelChrome(theme, width, 200);
			const inner = c.inner;
			const wrap = (line: string) => line ? wrapTextWithAnsi(line, inner) : [''];
			const head = c.narrow ? [c.border(true), c.frame(theme.bold(theme.fg('accent', spec.title))), c.frame('')] : [c.border(true, spec.title)];
			const lines: string[] = [];
			if (spec.question) lines.push('', theme.bold(theme.fg('accent', spec.question)));
			else if (field.kind !== 'view' && spec.body.length) lines.push('');
			if (field.kind === 'select') field.options.forEach((option, i) => {
				const on = i === selected;
				for (const [k, part] of wrapTextWithAnsi(option, Math.max(1, inner - 2)).entries()) {
					const text = `${on && k === 0 ? GLYPH.caret : ' '} ${part}`;
					lines.push(on ? theme.style(c.fit(text, inner), { fg: 'text', bg: 'userMessageBg' }) : theme.fg('text', text));
				}
			});
			if (input) {
				lines.push(input.render(Math.max(1, inner))[0] ?? '');
				if (field.kind === 'input' && field.placeholder && !input.getValue()) lines.push(theme.fg('dim', `  e.g. ${field.placeholder}`));
			}
			if (editor) lines.push(...editor.render(inner));
			const notes = (spec.notes ?? []).flatMap(n => wrap(theme.fg('dim', n)));
			const body = spec.body.flatMap(wrap);
			bodyLength = body.length;
			const help = field.kind === 'select' ? '↑↓ select · Enter confirm · Esc cancel'
				: field.kind === 'input' ? 'Enter submit · Esc cancel'
				: field.kind === 'editor' ? 'Enter submit · Shift+Enter newline · Esc cancel' : '↑↓ scroll · Esc back';
			const fixed = head.length + lines.length + 1 + notes.length + 1 + 1;
			bodyRows = Math.max(1, Math.min(body.length, maxHeight - fixed));
			offset = Math.max(0, Math.min(offset, body.length - bodyRows));
			const more = body.length > bodyRows ? ` · PgUp/PgDn ${offset + 1}–${offset + bodyRows}/${body.length}` : '';
			const countdown = remaining ? ` · closes in ${remaining}s` : '';
			const content = [...body.slice(offset, offset + bodyRows), ...lines, '', ...notes, theme.fg('muted', help + more + countdown)];
			return [...head, ...content.map(c.frame), c.border(false)].map(l => truncateToWidth(l, width));
		},
	};
}

function useNative(ctx: ExtensionContext) {
	const ui = ctx.ui as ExtensionContext['ui'] & { custom?: unknown };
	return ctx.mode !== 'tui' || !ctx.hasUI || typeof ui.custom !== 'function';
}

/** Open a card in a full-screen panel. Resolves undefined when cancelled, aborted or timed out. */
export function openDialog(ctx: ExtensionContext, spec: DialogSpec, field: Field, opts: Opts = {},
	blocked: { kind: 'question' | 'permission'; message: string } = { kind: 'question', message: spec.title }): Promise<string | undefined> {
	if (opts.signal?.aborted) return Promise.resolve(undefined);
	let host: any;
	return ctx.ui.custom<string | undefined>((tui, theme, keys, done) => {
		host = tui;
		let closed = false;
		const close = (value: string | undefined) => {
			if (closed) return;
			closed = true;
			opts.signal?.removeEventListener('abort', onAbort);
			panelDismiss(() => done(value));
		};
		const onAbort = () => close(undefined);
		opts.signal?.addEventListener('abort', onAbort, { once: true });
		const card = createDialogCard(tui, theme, keys, close, spec, field, opts.timeout);
		return panelScreen(panelCard(card, () => host), () => host);
	}, { ...panelOverlay(() => host), blocked: blocked as any });
}

export async function panelSelect(ctx: ExtensionContext, title: string, options: string[], opts?: PanelSelectOpts) {
	if (useNative(ctx)) return ctx.ui.select(title, options, opts);
	const spec = split(title);
	return openDialog(ctx, spec, { kind: 'select', options }, opts,
		{ kind: opts?.blockedKind ?? 'question', message: spec.title });
}
export async function panelConfirm(ctx: ExtensionContext, title: string, message: string, opts?: Opts) {
	if (useNative(ctx)) return ctx.ui.confirm(title, message, opts);
	const value = await openDialog(ctx, { title, body: message.split('\n') }, { kind: 'select', options: ['Yes', 'No'] }, opts,
		{ kind: 'permission', message: title });
	return value === 'Yes';
}
export async function panelInput(ctx: ExtensionContext, title: string, placeholder?: string, opts?: Opts) {
	if (useNative(ctx)) return ctx.ui.input(title, placeholder, opts);
	return openDialog(ctx, split(title), { kind: 'input', placeholder }, opts);
}
export async function panelEditor(ctx: ExtensionContext, title: string, prefill?: string) {
	if (useNative(ctx)) return ctx.ui.editor(title, prefill);
	return openDialog(ctx, split(title), { kind: 'editor', prefill });
}
/** Read-only scrollable text. Falls back to the native editor (edits ignored). */
export async function panelView(ctx: ExtensionContext, title: string, text: string) {
	if (useNative(ctx)) { await ctx.ui.editor(title, text); return; }
	await openDialog(ctx, { title, body: text.split('\n') }, { kind: 'view' });
}
