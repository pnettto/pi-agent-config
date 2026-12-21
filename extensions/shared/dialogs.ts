import type { ExtensionContext } from '@earendil-works/pi-coding-agent';

/**
 * Light entry point for panel dialogs (see panel-dialog.ts). Import this from extensions:
 * it has no runtime dependencies, decides native vs panel up front, and loads the TUI
 * implementation lazily only when a panel is actually shown (keeps non-TUI imports cheap).
 */
type Opts = { signal?: AbortSignal; timeout?: number };
export type PanelSelectOpts = Opts & { blockedKind?: 'question' | 'permission' };
const impl = () => import('./panel-dialog.ts');
const native = (ctx: ExtensionContext) =>
	ctx.mode !== 'tui' || !ctx.hasUI || typeof (ctx.ui as { custom?: unknown }).custom !== 'function';

export async function panelSelect(ctx: ExtensionContext, title: string, options: string[], opts?: PanelSelectOpts) {
	return native(ctx) ? ctx.ui.select(title, options, opts) : (await impl()).panelSelect(ctx, title, options, opts);
}
export async function panelConfirm(ctx: ExtensionContext, title: string, message: string, opts?: Opts) {
	return native(ctx) ? ctx.ui.confirm(title, message, opts) : (await impl()).panelConfirm(ctx, title, message, opts);
}
export async function panelInput(ctx: ExtensionContext, title: string, placeholder?: string, opts?: Opts) {
	return native(ctx) ? ctx.ui.input(title, placeholder, opts) : (await impl()).panelInput(ctx, title, placeholder, opts);
}
export async function panelEditor(ctx: ExtensionContext, title: string, prefill?: string) {
	return native(ctx) ? ctx.ui.editor(title, prefill) : (await impl()).panelEditor(ctx, title, prefill);
}
/** Read-only scrollable text; falls back to the native editor (edits ignored). */
export async function panelView(ctx: ExtensionContext, title: string, text: string) {
	if (native(ctx)) { await ctx.ui.editor(title, text); return; }
	await (await impl()).panelView(ctx, title, text);
}
/** ctx.ui-shaped facade: `ctx.ui.select(…)` becomes `panelUi(ctx).select(…)`. */
export const panelUi = (ctx: ExtensionContext) => ({
	select: (title: string, options: string[], opts?: PanelSelectOpts) => panelSelect(ctx, title, options, opts),
	confirm: (title: string, message: string, opts?: Opts) => panelConfirm(ctx, title, message, opts),
	input: (title: string, placeholder?: string, opts?: Opts) => panelInput(ctx, title, placeholder, opts),
	editor: (title: string, prefill?: string) => panelEditor(ctx, title, prefill),
});
/** A ctx whose ui dialogs open as panels (for helpers that call ctx.ui.* themselves). */
export function withPanelDialogs<C extends ExtensionContext>(ctx: C): C {
	const ui = Object.assign(Object.create(ctx.ui), panelUi(ctx));
	return new Proxy(ctx, { get: (target, key) => key === 'ui' ? ui : Reflect.get(target, key, target) });
}
