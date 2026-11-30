/** Collapsed thinking label: the same text everywhere, in the active theme's
 * accent gradient (on the mood's thinking background for moods). Repainted on session/turn start; expanded thinking
 * surfaces are handled by shared/mood-rendering.ts.
 */
import type { ExtensionAPI, ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import { parseColor } from '@earendil-works/pi-tui';
import { THINKING_LABEL, moodByName } from './shared/mood-catalog';
import { borderBands, cached, gradient } from './shared/ornament';

export const LABEL = THINKING_LABEL;

/** Label in stepped xterm-256 bands; plain text when the theme has no concrete colours. */
export function thinkingLabel(theme: Theme | undefined): string {
	if (!theme) return LABEL;
	const mood = moodByName(theme.name);
	return cached(theme, `thinking-label:${mood?.name ?? ''}`, () => {
		const steps = borderBands(theme);
		if (mood) {
			const bg = parseColor(mood.thinkBg);
			return steps.length ? theme.style(gradient(LABEL, steps), {bg}) : theme.style(LABEL, {fg:parseColor(mood.thinkInk), bg});
		}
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
