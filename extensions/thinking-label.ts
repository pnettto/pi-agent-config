/**
 * Retro label for collapsed thinking blocks (Ctrl+T hides thinking).
 *
 * Uses the public `ctx.ui.setHiddenThinkingLabel`; the text is painted with the stepped
 * frame gradient of the active theme. Re-applied on every turn so a theme switch
 * (/mood, /settings) repaints new blocks. Fading the live thinking text is out of scope
 * (no public hook).
 */
import type { ExtensionAPI, ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import { borderBands, cached, gradient } from './shared/ornament';

export const LABEL = '░▒▓ thinking ▓▒░';

/** Label in stepped xterm-256 bands; plain text when the theme has no concrete colours. */
export function thinkingLabel(theme: Theme | undefined): string {
	if (!theme) return LABEL;
	return cached(theme, 'thinking-label', () => {
		const steps = borderBands(theme);
		return steps.length ? gradient(LABEL, steps) : LABEL;
	});
}

export default function (pi: ExtensionAPI) {
	let last = '';
	const apply = (ctx: ExtensionContext) => {
		if (!ctx.hasUI) return;
		let theme: Theme | undefined;
		try { theme = ctx.ui.theme; } catch { theme = undefined; }
		const label = thinkingLabel(theme);
		if (label === last) return;
		last = label;
		ctx.ui.setHiddenThinkingLabel(label);
	};
	pi.on('session_start', (_event, ctx) => apply(ctx));
	pi.on('turn_start', (_event, ctx) => apply(ctx));
}
