import { colorToRgb, mixColors, type Color } from '@earendil-works/pi-tui';
import type { Theme } from '@earendil-works/pi-coding-agent';

/**
 * Retro-terminal ornament kit for every panel. Frozen during Wave 2; Wave 3 merged
 * the lanes' shared helpers (heatBands, depthBands, xtermLuma).
 *
 * Colour (stepped, xterm-256; never smooth truecolor):
 *   palette(theme)            Concrete theme colours: accent, border, borderAccent, borderMuted,
 *                             text, muted, dim, success, warning, error, selectedBg.
 *   xterm256(color)           Nearest xterm-256 index (6x6x6 cube or grey ramp).
 *   bands(from, to, n = 5)    n stepped xterm-256 indexes from `from` to `to` (oklch mix).
 *   ink(index, text)          Paint text with an xterm-256 foreground (resets fg only).
 *   inkBg(index, text)        Same for background.
 *   gradient(text, idx[])     Split text into equal runs, one band per run (width-aware).
 *   faint(text)               SGR 2 dim that survives embedded resets (unfocused panes).
 *   borderBands(theme)        Frame gradient preset: accent → success, 6 bands (cached).
 *   pulseBands(theme)         Focus pulse preset: text → accent, 5 bands (bright → settled).
 *   heatBands(theme)          Heat scale: success → warning → error, 6 bands (footer context bar).
 *   depthBands(theme)         Tree depth walk: accent → success → warning → accent (explorer guides).
 *                             Both return [] when the theme has no concrete colours; callers then
 *                             fall back to theme.fg('accent').
 *   xtermLuma(index)          Rough 0..1 luminance of an xterm-256 index (black/white text on a band).
 *
 * Glyphs: GLYPH.box (rounded frame), GLYPH.notch (title tab), GLYPH.shade (░▒▓█),
 *   GLYPH.bar (▁…█ sparkline), GLYPH.hazard (hazard tape), GLYPH.dot, GLYPH.star.
 *
 * Motion (short bursts only; timers are unref'd and stop themselves):
 *   createMotion(requestRender, { duration = 150, fps = 30 })
 *     .start(onDone?)  .stop()  .active  .progress (0..1, eased)
 *   createAmbient(requestRender, intervalMs)   slow ambient tick: .start() .stop() .frame
 *   motionEnabled()   false in tests (NODE_TEST_CONTEXT), non-TTY output, or when
 *                     globalThis[Symbol.for('pi.ornament.motion')] is false. Not a user setting.
 *
 * Cache: cached(theme, key, build)   per-Theme memo (WeakMap, ≤ 256 entries per theme).
 *   Include width and any content in `key`. Keyed on theme.colors, so a theme switch
 *   through Pi's global theme Proxy still gets fresh entries.
 */

export interface Palette {
	accent: Color; border: Color; borderAccent: Color; borderMuted: Color;
	text: Color; muted: Color; dim: Color; success: Color; warning: Color; error: Color; selectedBg: Color;
}

export const GLYPH = {
	box: { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│', teeDown: '┬', teeUp: '┴' },
	notch: { left: '┤', right: '├' },
	shade: ['░', '▒', '▓', '█'],
	bar: ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'],
	hazard: ['▚', '▞'],
	dot: '●', star: '★', caret: '›',
};

const caches = new WeakMap<object, Map<string, unknown>>();
export function cached<T>(theme: object, key: string, build: () => T): T {
	// Key on theme.colors: ctx.ui.custom hands panels Pi's global theme Proxy, whose identity never
	// changes on a theme switch, while every Theme instance has its own frozen colors object.
	const id = ((theme as { colors?: object }).colors ?? theme) as object;
	let map = caches.get(id);
	if (!map) { map = new Map(); caches.set(id, map); }
	if (map.has(key)) return map.get(key) as T;
	const value = build();
	if (map.size >= 256) map.delete(map.keys().next().value as string);
	map.set(key, value);
	return value;
}

export function palette(theme: Theme): Palette {
	return cached(theme, 'palette', () => {
		const c = theme.colors as unknown as Record<string, Color>;
		return {
			accent: c.accent, border: c.border, borderAccent: c.borderAccent ?? c.accent,
			borderMuted: c.borderMuted ?? c.border, text: c.text, muted: c.muted, dim: c.dim,
			success: c.success, warning: c.warning, error: c.error, selectedBg: c.selectedBg ?? c.userMessageBg ?? c.borderMuted,
		};
	});
}

const LEVELS = [0, 95, 135, 175, 215, 255];
const nearestLevel = (v: number) => {
	let best = 0;
	for (let i = 1; i < 6; i++) if (Math.abs(LEVELS[i]! - v) < Math.abs(LEVELS[best]! - v)) best = i;
	return best;
};
export function xterm256(color: Color): number {
	if ((color as { kind: string }).kind === 'indexed') return (color as { index: number }).index;
	const { r, g, b } = colorToRgb(color);
	const ri = nearestLevel(r), gi = nearestLevel(g), bi = nearestLevel(b);
	const cube = 16 + 36 * ri + 6 * gi + bi;
	const cubeDist = (LEVELS[ri]! - r) ** 2 + (LEVELS[gi]! - g) ** 2 + (LEVELS[bi]! - b) ** 2;
	const greyStep = Math.max(0, Math.min(23, Math.round(((r + g + b) / 3 - 8) / 10)));
	const grey = 8 + greyStep * 10;
	const greyDist = (grey - r) ** 2 + (grey - g) ** 2 + (grey - b) ** 2;
	return greyDist < cubeDist ? 232 + greyStep : cube;
}

export function bands(from: Color, to: Color, n = 5): number[] {
	const count = Math.max(1, Math.min(6, Math.round(n)));
	if (count === 1) return [xterm256(from)];
	return Array.from({ length: count }, (_, i) => xterm256(mixColors(from, to, i / (count - 1), 'oklch')));
}

const hasColors = (theme: Theme) => !!(theme as { colors?: Record<string, unknown> }).colors?.accent;
export const borderBands = (theme: Theme): number[] => !hasColors(theme) ? [] : cached(theme, 'bands:border', () => {
	const p = palette(theme);
	return bands(p.accent, p.success, 6);
});
export const pulseBands = (theme: Theme): number[] => !hasColors(theme) ? [] : cached(theme, 'bands:pulse', () => {
	const p = palette(theme);
	return bands(p.text, p.accent, 5);
});

/** Context/heat scale: success → warning → error, 6 bands (status footer). */
export const heatBands = (theme: Theme): number[] => !hasColors(theme) ? [] : cached(theme, 'bands:heat', () => {
	const p = palette(theme);
	return [...bands(p.success, p.warning, 3), ...bands(p.warning, p.error, 4).slice(1)];
});
/** Tree-depth walk: accent → success → warning → back toward accent, ≤ 6 distinct bands (explorer guides). */
export const depthBands = (theme: Theme): number[] => !hasColors(theme) ? [] : cached(theme, 'bands:depth', () => {
	const p = palette(theme);
	const walk = [...bands(p.accent, p.success, 3), ...bands(p.success, p.warning, 3).slice(1), bands(p.warning, p.accent, 3)[1]!];
	return walk.filter((band, i) => band !== walk[i - 1]);
});

/** Rough luminance (0..1) of an xterm-256 index, to pick black (16) or white (231) text on a band. */
export function xtermLuma(index: number): number {
	if (index >= 232) return (8 + (index - 232) * 10) / 255;
	if (index < 16) return [0, .3, .3, .5, .2, .4, .4, .75, .5, .6, .7, .9, .5, .7, .8, 1][index]!;
	const n = index - 16;
	const r = LEVELS[Math.floor(n / 36)]!, g = LEVELS[Math.floor(n / 6) % 6]!, b = LEVELS[n % 6]!;
	return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

export const ink = (index: number, text: string) => text ? `\x1b[38;5;${index}m${text}\x1b[39m` : '';
export const inkBg = (index: number, text: string) => text ? `\x1b[48;5;${index}m${text}\x1b[49m` : '';

/** Paint plain text (no ANSI) in equal runs, one band per run. */
export function gradient(text: string, indexes: readonly number[]): string {
	const chars = Array.from(text);
	if (!chars.length || !indexes.length) return text;
	let out = '', run = '', current = -1;
	chars.forEach((ch, i) => {
		const band = indexes[Math.min(indexes.length - 1, Math.floor(i * indexes.length / chars.length))]!;
		if (band !== current && run) { out += ink(current, run); run = ''; }
		current = band; run += ch;
	});
	return out + ink(current, run);
}

/** Dim everything, re-asserting faint after any reset or bold/faint-off inside the text. */
export const faint = (text: string) => text ? `\x1b[2m${text.replace(/\x1b\[(0|22)?m/g, m => `${m}\x1b[2m`)}\x1b[22m` : '';

const MOTION = Symbol.for('pi.ornament.motion');
export function motionEnabled(): boolean {
	const override = (globalThis as Record<symbol, unknown>)[MOTION];
	if (typeof override === 'boolean') return override;
	return !process.env.NODE_TEST_CONTEXT && !!process.stdout?.isTTY;
}

const ease = (t: number) => 1 - (1 - t) ** 3;
export function createMotion(requestRender: () => void, options: { duration?: number; fps?: number } = {}) {
	const duration = Math.max(1, Math.min(200, options.duration ?? 150));
	const interval = Math.round(1000 / Math.max(1, Math.min(30, options.fps ?? 30)));
	let timer: ReturnType<typeof setInterval> | undefined, started = 0, finish: (() => void) | undefined;
	const stop = () => {
		if (timer) clearInterval(timer);
		timer = undefined;
		const callback = finish; finish = undefined; callback?.();
	};
	return {
		get active() { return timer !== undefined; },
		get progress() { return timer ? ease(Math.min(1, (Date.now() - started) / duration)) : 1; },
		start(onDone?: () => void) {
			if (timer) { clearInterval(timer); timer = undefined; finish = undefined; }
			if (!motionEnabled()) { onDone?.(); return; }
			finish = onDone; started = Date.now();
			timer = setInterval(() => { if (Date.now() - started >= duration) stop(); requestRender(); }, interval);
			(timer as { unref?(): void }).unref?.();
			requestRender();
		},
		stop,
	};
}

export function createAmbient(requestRender: () => void, intervalMs: number) {
	let timer: ReturnType<typeof setInterval> | undefined, frame = 0;
	return {
		get frame() { return frame; },
		get active() { return timer !== undefined; },
		start() {
			if (timer || !motionEnabled()) return;
			timer = setInterval(() => { frame++; requestRender(); }, Math.max(250, intervalMs));
			(timer as { unref?(): void }).unref?.();
		},
		stop() { if (timer) clearInterval(timer); timer = undefined; },
	};
}
