/** Collapsed thinking labels: mood-specific ink/background, otherwise the
 * existing retro gradient. Repainted on session/turn start; expanded thinking
 * surfaces are handled by shared/mood-rendering.ts.
 */
import type { ExtensionAPI, ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import { parseColor } from '@earendil-works/pi-tui';
import { moodByName } from './shared/mood-catalog';
import { borderBands, cached, gradient } from './shared/ornament';

export const LABEL = '░▒▓ thinking ▓▒░';

/** Label in stepped xterm-256 bands; plain text when the theme has no concrete colours. */
export function thinkingLabel(theme: Theme | undefined): string {
	if (!theme) return LABEL;
	const mood = moodByName(theme.name);
	if (mood) return theme.style(`[ ${mood.thought} ]`, {fg:parseColor(mood.thinkInk), bg:parseColor(mood.thinkBg)});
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
