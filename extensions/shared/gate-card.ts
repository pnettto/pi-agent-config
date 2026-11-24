import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import type { ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import { GLYPH, bands, cached, createMotion, ink, palette } from './ornament';
import { panelCard, panelChrome, panelDismiss, panelOverlay, panelScreen } from './panel';

/**
 * Approval card for the gates (lane C, #9). Same choices and semantics as `ctx.ui.select`:
 * ↑↓ (or j/k) move, Enter picks, Esc cancels (resolves undefined). Two looks:
 *   danger  hazard-tape frame (▚▞ stepped warning → error), for dangerous/deletion prompts
 *   calm    the shared gradient panel frame with a notched tab, for routine prompts (commit)
 * askGate() uses the card in the TUI and falls back to `ctx.ui.select(fallbackTitle, options)`
 * elsewhere (RPC/print, tests), so the gate logic stays identical.
 */

export type GateTone = 'danger' | 'calm';
export interface GateSpec {
	tone: GateTone;
	/** Short label for the frame, e.g. "Dangerous command" or "Commit". */
	title: string;
	/** Optional one-line detail after the title (reasons). */
	subtitle?: string;
	/** Preformatted body lines (may contain ANSI); wrapped to the card width. */
	body: string[];
	question: string;
	options: string[];
	/** Small print under the choices (dim, wrapped). */
	notes?: string[];
}
type Keys = { matches(data: string, action: string): boolean };

// Hazard tape: alternating ▚▞ in stepped bands from warning to error, offset by `phase`.
const hazardTape = (theme: Theme, width: number, phase: number, label?: string) =>
	cached(theme, `gate:tape:${width}:${phase % 2}:${label ?? ''}`, () => buildTape(theme, width, phase % 2, label));
function buildTape(theme: Theme, width: number, phase: number, label?: string) {
	const p = palette(theme);
	const steps = p.warning && p.error ? cached(theme, 'gate:hazard', () => bands(p.warning, p.error, 6)) : [];
	const tape = (start: number, count: number) => {
		if (!steps.length) return theme.fg('warning', Array.from({ length: count }, (_, i) => GLYPH.hazard[(start + i + phase) % 2]).join(''));
		let out = '', run = '', current = -1;
		for (let i = 0; i < count; i++) {
			const col = start + i, band = steps[Math.min(steps.length - 1, Math.floor(col * steps.length / Math.max(1, width)))]!;
			if (band !== current && run) { out += ink(current, run); run = ''; }
			current = band; run += GLYPH.hazard[(col + phase) % 2];
		}
		return out + (run ? ink(current, run) : '');
	};
	if (!label || width < 24) return tape(0, width);
	const text = truncateToWidth(label, width - 10);
	const lw = visibleWidth(text);
	return tape(0, 3) + ' ' + text + ' ' + tape(5 + lw, Math.max(0, width - 5 - lw));
}

export function createGateCard(tui: { requestRender(): void }, theme: Theme, keys: Keys, done: (choice: string | undefined) => void, spec: GateSpec) {
	let selected = 0, offset = 0, bodyRows = 0, bodyLength = 0;
	const scroll = (step: number) => { offset = Math.max(0, Math.min(Math.max(0, bodyLength - bodyRows), offset + step)); };
	// Short open burst: the tape crawls a few steps, then settles (≤ 200 ms).
	const motion = createMotion(() => tui.requestRender(), { duration: 180, fps: 20 });
	let started = false;
	const pick = (choice: string | undefined) => { motion.stop(); done(choice); };
	return {
		invalidate() {},
		dispose() { motion.stop(); },
		handleInput(data: string) {
			if (matchesKey(data, 'pageUp')) { scroll(-Math.max(1, bodyRows - 1)); tui.requestRender(); return; }
			if (matchesKey(data, 'pageDown')) { scroll(Math.max(1, bodyRows - 1)); tui.requestRender(); return; }
			if (keys.matches(data, 'tui.select.cancel')) return pick(undefined);
			if (keys.matches(data, 'tui.select.confirm')) return pick(spec.options[selected]);
			if (keys.matches(data, 'tui.select.up') || data === 'k') selected = (selected - 1 + spec.options.length) % spec.options.length;
			else if (keys.matches(data, 'tui.select.down') || data === 'j') selected = (selected + 1) % spec.options.length;
			else return;
			tui.requestRender();
		},
		render(width: number, maxHeight = 1000): string[] {
			if (!started) { started = true; motion.start(); }
			const danger = spec.tone === 'danger';
			const w = Math.max(10, width);
			const chrome = panelChrome(theme, w, 200);
			const inner = danger ? Math.max(1, w - 4) : chrome.inner;
			const accent = danger ? 'error' : 'accent';
			const wrap = (line: string) => line ? wrapTextWithAnsi(line, inner) : [''];
			const choice = (option: string, i: number) => {
				const on = i === selected;
				const text = `${on ? GLYPH.caret : ' '} ${option}`;
				return on ? theme.style(chrome.fit(text, inner), { fg: 'text', bg: 'userMessageBg' }) : theme.fg('text', text);
			};
			const heading = `${danger ? '⚠ ' : '✓ '}${spec.title}`;
			const titleText = theme.bold(theme.fg(accent, danger ? heading.toUpperCase() : heading))
				+ (spec.subtitle ? theme.fg(danger ? 'warning' : 'muted', ` · ${spec.subtitle}`) : '');
			const lead = [
				...(danger && w < 24 ? [titleText, ''] : []),
				...(danger || chrome.narrow ? [] : spec.subtitle ? [theme.fg('muted', spec.subtitle), ''] : []),
			];
			const tail = ['', theme.bold(theme.fg(accent, spec.question)), ...spec.options.map(choice), '',
				...(spec.notes ?? []).flatMap(n => wrap(theme.fg('dim', n)))];
			// Long bodies scroll inside the card so the question and choices always stay visible.
			const body = spec.body.flatMap(wrap);
			bodyLength = body.length;
			const frameRows = danger ? 2 : chrome.narrow ? 4 : 2;
			bodyRows = Math.max(1, Math.min(body.length, maxHeight - frameRows - lead.length - tail.length - 1));
			offset = Math.max(0, Math.min(offset, body.length - bodyRows));
			const more = body.length > bodyRows ? ` · PgUp/PgDn ${offset + 1}–${offset + bodyRows}/${body.length}` : '';
			const content = [...lead, ...body.slice(offset, offset + bodyRows), ...tail,
				theme.fg('muted', `↑↓ select · Enter confirm · Esc cancel${more}`)];
			if (!danger) {
				const top = chrome.narrow ? [chrome.border(true), chrome.frame(titleText), chrome.frame('')] : [chrome.border(true, heading)];
				return [...top, ...content.map(chrome.frame), chrome.border(false)].map(l => truncateToWidth(l, w));
			}
			// Hazard frame: tape top and bottom, warning-banded rails on the sides.
			const phase = motion.active ? Math.floor(motion.progress * 4) : 0;
			const rail = (glyph: string) => theme.fg('warning', glyph);
			const fit = (line: string) => { const t = truncateToWidth(line, inner); return t + ' '.repeat(Math.max(0, inner - visibleWidth(t))); };
			const frame = (line: string) => `${rail('▌')} ${fit(line)} ${rail('▐')}`;
			return [hazardTape(theme, w, phase, titleText), ...content.map(frame), hazardTape(theme, w, phase + 1)].map(l => truncateToWidth(l, w));
		},
	};
}

/** Ask through the card in the TUI, else `ctx.ui.select`. Resolves the chosen option or undefined. */
export async function askGate(ctx: ExtensionContext, spec: (theme: Theme) => GateSpec, fallbackTitle: string, options: string[]): Promise<string | undefined> {
	const ui = ctx.ui as ExtensionContext['ui'] & { custom?: unknown };
	if (ctx.mode !== 'tui' || typeof ui.custom !== 'function') return ctx.ui.select(fallbackTitle, options);
	if (ctx.signal?.aborted) return undefined;
	let host: any;
	return ctx.ui.custom<string | undefined>((tui, theme, keys, done) => {
		host = tui;
		let settled = false;
		const finish = (choice: string | undefined) => {
			if (settled) return; settled = true; ctx.signal?.removeEventListener('abort', onAbort);
			panelDismiss(() => done(choice));
		};
		const onAbort = () => finish(undefined);
		ctx.signal?.addEventListener('abort', onAbort, { once: true });
		// Full-screen panel like every other surface; the card sits centred inside it.
		return panelScreen(panelCard(createGateCard(tui, theme, keys, finish, { ...spec(theme), options }), () => host), () => host);
	}, { ...panelOverlay(() => host), blocked: { kind: 'question', message: fallbackTitle.split('\n')[0]! } });
}
