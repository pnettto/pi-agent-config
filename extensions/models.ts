/**
 * /m — browse every model available this session and pin favorites.
 *
 * Splits models into two sections: “In Focus” (pinned or hard-coded recommended
 * shortlist) above “Other models”. Press `f` to move a model between the two;
 * the choice is persisted to settings.json under extensionPreferences.models.visibility.
 * If the session is scoped (e.g. a project pin), scopedModels win over the full
 * registry. Selecting a model (and its thinking level) also saves the pair as
 * global startup defaults via saveDefaults(), unless the change came from the
 * picker itself (guarded by applyingPicker to avoid an echo).
 *
 * Details render as a retro model card: stepped-gradient frame with a notched title
 * tab (★ In Focus / ☆ other), context/output bars on a log scale and cost bars
 * scaled to the priciest listed model (registry data only), plus a drop shadow.
 */
import { getAgentDir, type ExtensionAPI, type ExtensionContext, type Theme } from '@earendil-works/pi-coding-agent';
import { mixColors, truncateToWidth, visibleWidth, wrapTextWithAnsi, type Color } from '@earendil-works/pi-tui';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { patchJson } from './extensions-manager/index';
import { PANEL, createBrowserPanel, panelScreen, panelOverlay, type panelViewport } from './shared/panel';
import { GLYPH, bands, cached, ink, xterm256 } from './shared/ornament';

type Choice = ExtensionContext['scopedModels'][number];
const reference = (model: Choice['model']) => `${model.provider}/${model.id}`;
const count = (value: number) => value.toLocaleString('en-US');
// Models shown in “In Focus” by default (before any explicit pin/unpin).
const recommended = new Map([
	['openai/gpt-6.2-sol', 'Everyday coding, debugging, tests and docs'],
	['anthropic/claude-sonnet-5-5', 'Fast iteration and well-scoped coding tasks'],
	['anthropic/claude-opus-5-5', 'Architecture, tricky refactors and second opinions'],
	['openai/gpt-6.2-astra', 'Hard implementation tasks and polished frontends'],
	['anthropic/claude-fable-5-2', 'Large migrations and open-ended technical work'],
	['deepseek/deepseek-chat', 'Quick text tasks and routine edits'],
	['deepseek/deepseek-reasoner', 'Deliberate text reasoning'],
	['deepseek/deepseek-flash', 'Long inputs and image-assisted work'],
	['deepseek/deepseek-v4-pro', 'Long-context text reasoning'],
]);

// ── Model card (local helpers; candidates for shared/ornament.ts in Wave 3) ──
// Mirrors createBrowserPanel's detail column so the card never wraps.
export function detailMeasure(width: number) {
	const w = Math.max(1, Math.min(PANEL.width, width)), inner = Math.max(0, w - 4);
	if (w < PANEL.narrowAt) return Math.max(1, inner - 3);
	const lw = Math.min(PANEL.listWidth, Math.max(22, Math.floor(inner * .32)));
	return Math.max(1, inner - lw - 6);
}
type Tones = { frame: number[]; context: number[]; cost: number[]; track: number; shadow: number; star: number };
// Keyed on theme.colors (a new object per theme instance), so live theme switches repaint.
const tones = (theme: Theme): Tones | undefined => {
	const c = (theme as { colors?: Record<string, Color> }).colors;
	if (!c?.accent || !c.success) return undefined;
	return cached(c, 'models:tones', () => {
		const muted = c.borderMuted ?? c.border ?? c.dim!;
		return {
			frame: bands(c.accent!, c.success!, 6), context: bands(c.accent!, c.success!, 5),
			cost: [...new Set([...bands(c.success!, c.warning ?? c.accent!, 3), ...bands(c.warning ?? c.accent!, c.error ?? c.accent!, 3)])],
			track: xterm256(muted), shadow: xterm256(mixColors(c.dim ?? muted, muted, .5, 'oklch')), star: xterm256(c.warning ?? c.accent!),
		};
	});
};
const logScale = (value: number, floor: number, max: number) =>
	value <= 0 ? 0 : max <= floor ? 1 : Math.max(0, Math.min(1, Math.log(Math.max(value, floor) / floor) / Math.log(max / floor)));
const costScale = (value: number, max: number) => value <= 0 || max <= 0 ? 0 : Math.min(1, Math.log1p(value) / Math.log1p(max));
export type CardMetric = { label: string; fraction: number; kind: 'context' | 'cost' };
export type CardData = { title: string; focus: boolean; lines: string[]; metrics: (CardMetric | string)[] };

/** Framed card with a notched title tab, stepped bars and a drop shadow; [] if `measure` is too narrow. */
export function renderModelCard(theme: Theme, measure: number, card: CardData): string[] {
	const width = Math.min(64, measure - 1);
	if (width < 30) return [];
	const t = tones(theme), b = GLYPH.box, cw = width - 4;
	const band = (steps: number[], col: number, span: number) => steps[Math.min(steps.length - 1, Math.floor(col * steps.length / Math.max(1, span)))]!;
	const edge = (text: string, start: number) => {
		if (!t) return theme.fg('accent', text);
		let out = '', run = '', current = -1, col = start;
		for (const ch of Array.from(text)) {
			const next = band(t.frame, col++, width);
			if (next !== current && run) { out += ink(current, run); run = ''; }
			current = next; run += ch;
		}
		return out + (run ? ink(current, run) : '');
	};
	const fit = (text: string, size: number) => {
		const clipped = truncateToWidth(text, Math.max(0, size));
		return clipped + ' '.repeat(Math.max(0, size - visibleWidth(clipped)));
	};
	const shade = (text: string) => t ? ink(t.shadow, text) : theme.fg('dim', text);
	const bar = (fraction: number, size: number, kind: CardMetric['kind']) => {
		const filled = fraction > 0 ? Math.max(1, Math.round(fraction * size)) : 0;
		if (!t) return theme.fg('accent', GLYPH.shade[3].repeat(filled)) + theme.fg('dim', GLYPH.shade[0].repeat(size - filled));
		const steps = kind === 'cost' ? t.cost : t.context;
		let out = '';
		for (let col = 0; col < filled; col++) out += ink(band(steps, col, size), GLYPH.shade[3]);
		return out + ink(t.track, GLYPH.shade[0].repeat(size - filled));
	};
	const star = card.focus ? (t ? ink(t.star, GLYPH.star) : theme.fg('warning', GLYPH.star)) : theme.fg('muted', '☆');
	const label = truncateToWidth(card.title, Math.max(1, width - 12));
	const head = `${b.tl}${b.h}${GLYPH.notch.left}`, used = 3 + 1 + 2 + visibleWidth(label) + 1;
	const top = edge(head, 0) + ' ' + star + ' ' + theme.bold(theme.fg('accent', label)) + ' '
		+ edge(`${GLYPH.notch.right}${b.h.repeat(Math.max(0, width - used - 2))}${b.tr}`, used);
	const labels = card.metrics.filter((m): m is CardMetric => typeof m !== 'string').map(m => visibleWidth(m.label));
	const labelCol = Math.max(0, ...labels), inline = cw - labelCol - 2 >= 6, barWidth = Math.min(24, inline ? cw - labelCol - 2 : cw);
	const body: string[] = [...card.lines.flatMap(line => line ? wrapTextWithAnsi(line, cw) : [''])];
	for (const metric of card.metrics) {
		if (typeof metric === 'string') { body.push(metric); continue; }
		if (inline) body.push(fit(metric.label, labelCol + 2) + bar(metric.fraction, barWidth, metric.kind));
		else body.push(metric.label, bar(metric.fraction, barWidth, metric.kind));
	}
	const left = edge(`${b.v} `, 0), right = edge(` ${b.v}`, width - 2);
	return [top + ' ', ...body.map(line => left + fit(line, cw) + right + shade(GLYPH.shade[1])),
		edge(`${b.bl}${b.h.repeat(width - 2)}${b.br}`, 0) + shade(GLYPH.shade[1]), ' ' + shade(GLYPH.shade[1].repeat(width))];
}

export default function (pi: ExtensionAPI) {
	registerModelPicker(pi, join(getAgentDir(), 'settings.json'));
}

export function registerModelPicker(pi: ExtensionAPI, settingsPath: string) {
	const saveDefaults = (ctx: ExtensionContext, model: Choice['model'], level: ReturnType<ExtensionAPI['getThinkingLevel']>) => {
		try {
			patchJson(settingsPath, settings => {
				const key = reference(model);
				settings.defaultProvider = model.provider;
				settings.defaultModel = model.id;
				settings.defaultThinkingLevel = level;
				// Pi gives an existing per-model override priority over global effort at startup.
				if (settings.modelThinkingLevels && Object.hasOwn(settings.modelThinkingLevels, key)) {
					settings.modelThinkingLevels[key] = level;
				}
				return settings;
			});
			return true;
		} catch {
			ctx.ui.notify('Session updated, but Pi could not save the startup defaults.', 'error');
			return false;
		}
	};
	// /m persists after applying scoped effort. Observe native selections too,
	// without saving during startup or when merely resuming a session.
	let applyingPicker = false;
	pi.on('model_select', (event, ctx) => {
		if (!applyingPicker && ctx.mode === 'tui') saveDefaults(ctx, event.model, ctx.thinkingLevel);
	});
	pi.on('thinking_level_select', (event, ctx) => {
		if (!applyingPicker && ctx.mode === 'tui' && ctx.model) saveDefaults(ctx, ctx.model, event.level);
	});

	pi.registerCommand('m', {
		description: 'Browse all available models and pin favorites in In Focus',
		handler: async (_args, ctx) => {
			if (ctx.mode !== 'tui') return ctx.ui.notify('/m needs the TUI', 'warning');
			const scoped = ctx.scopedModels.length > 0;
			const eligible: readonly Choice[] = scoped ? ctx.scopedModels : ctx.modelRegistry.getAvailable().map(model => ({ model }));
			if (!eligible.length) return ctx.ui.notify('No models available. Use /login or configure a model provider.', 'warning');
			// Keep existing model visibility preferences as the In Focus overrides.
			let focusOverrides: Record<string, boolean>;
			try {
				const settings = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : {};
				focusOverrides = settings.extensionPreferences?.models?.visibility ?? {};
			} catch {
				return ctx.ui.notify('Could not read model preferences from Pi settings.', 'error');
			}
			const inFocus = ({ model }: Choice) => {
				const key = reference(model);
				return typeof focusOverrides[key] === 'boolean' ? focusOverrides[key] : recommended.has(key);
			};
			let choices: Choice[] = [], focusedCount = 0;
			const regroup = () => {
				const focused = eligible.filter(inFocus);
				focusedCount = focused.length;
				choices = [...focused, ...eligible.filter(entry => !inFocus(entry))];
			};
			regroup();

			const active = ctx.model && reference(ctx.model);
			const isActive = ({ model }: Choice) => reference(model) === active;
			// Bars compare against the largest values in this list (registry data only).
			const scale = eligible.reduce((max, { model }) => ({
				context: Math.max(max.context, model.contextWindow || 0), output: Math.max(max.output, model.maxTokens || 0),
				input: Math.max(max.input, model.cost.input || 0), outputCost: Math.max(max.outputCost, model.cost.output || 0),
			}), { context: 0, output: 0, input: 0, outputCost: 0 });
			let host: Parameters<typeof panelViewport>[0], lastWidth: number = PANEL.width;
			const choice = await ctx.ui.custom<Choice | undefined>((tui, theme, keys, done) => {
				host = tui;
				const browser = createBrowserPanel<Choice>(tui, theme, keys, () => done(undefined), {
					title: 'Models', group: 'Models', items: () => choices,
					section: entry => inFocus(entry) ? 'In Focus' : 'Other models',
					initialSelection: entry => isActive(entry) && (!focusedCount || inFocus(entry)),
					searchText: ({ model }) => `${reference(model)} ${model.name}`,
					label: entry => `${isActive(entry) ? '● ' : ''}${inFocus(entry) ? GLYPH.star + ' ' : ''}${entry.model.id} · ${entry.model.provider}`,
					status: () => `${focusedCount} In Focus${scoped ? ' · Session scope' : ''}`,
					help: 'f pin/unpin',
					details: entry => {
						const { model, thinkingLevel } = entry;
						const key = reference(model), focus = inFocus(entry);
						const { input, output, cacheRead, cacheWrite } = model.cost;
						const status = theme.fg('muted', focus ? 'In Focus · f to unpin' : 'Other models · f to pin');
						const active = isActive(entry) ? [theme.fg('success', `Active · thinking: ${ctx.thinkingLevel}`)] : [];
						const scopedLevel = thinkingLevel !== undefined ? [`Scoped thinking level: ${thinkingLevel}`] : [];
						const measure = detailMeasure(lastWidth);
						const card = cached((theme as { colors?: object }).colors ?? theme,
							`models:card:${measure}:${key}:${focus}:${isActive(entry) && ctx.thinkingLevel}`, () => renderModelCard(theme, measure, {
								title: model.name, focus, lines: [theme.fg('muted', key), status, ...active, ...(recommended.has(key) ? [recommended.get(key)!] : [])],
								metrics: ['', { label: `Context window: ${count(model.contextWindow)} tokens`, fraction: logScale(model.contextWindow, 4096, scale.context), kind: 'context' },
									{ label: `Max output: ${count(model.maxTokens)} tokens`, fraction: logScale(model.maxTokens, 1024, scale.output), kind: 'context' },
									'', theme.fg('accent', 'Listed cost (USD per million tokens)'),
									{ label: `Input: $${input}`, fraction: costScale(input, scale.input), kind: 'cost' },
									{ label: `Output: $${output}`, fraction: costScale(output, scale.outputCost), kind: 'cost' }],
							}));
						if (card.length) return [...card, `Inputs: ${model.input.join(', ')} · Reasoning: ${model.reasoning ? 'supported' : 'not supported'}`,
							...scopedLevel, `Cache read: $${cacheRead} · Cache write: $${cacheWrite}`];
						return [
							theme.bold(theme.fg('accent', `${focus ? GLYPH.star + ' ' : ''}${model.name}`)), key, status, ...active,
							...(recommended.has(key) ? [recommended.get(key)!] : []),
							'', `Context window: ${count(model.contextWindow)} tokens`,
							`Max output: ${count(model.maxTokens)} tokens`, `Inputs: ${model.input.join(', ')}`,
							`Reasoning: ${model.reasoning ? 'supported' : 'not supported'}`, ...scopedLevel,
							'', theme.fg('accent', 'Listed cost (USD per million tokens)'),
							`Input: $${input} · Output: $${output}`,
							`Cache read: $${cacheRead} · Cache write: $${cacheWrite}`,
						];
					},
					confirm: done,
					itemAction: (data, entry) => {
						if (data !== 'f') return false;
						const key = reference(entry.model), next = !inFocus(entry);
						try {
							let updated = focusOverrides;
							patchJson(settingsPath, settings => {
								const models = ((settings.extensionPreferences ??= {}).models ??= {});
								updated = models.visibility = { ...models.visibility, [key]: next };
								return settings;
							});
							focusOverrides = updated;
							regroup();
						} catch {
							ctx.ui.notify('Could not save In Focus preferences.', 'error');
						}
						return true;
					},
				});
				// The card is sized to the detail column, so remember the width the panel renders at.
				const render = browser.render.bind(browser);
				browser.render = (width: number) => { lastWidth = width; return render(width); };
				return panelScreen(browser, () => host);
			}, panelOverlay(() => host));
			if (!choice) return;

			const { model, thinkingLevel } = choice;
			applyingPicker = true;
			try {
				if (!isActive(choice) && !(await pi.setModel(model))) {
					return ctx.ui.notify(`No authentication configured for ${model.provider}`, 'error');
				}
				if (thinkingLevel !== undefined) pi.setThinkingLevel(thinkingLevel);
				const level = pi.getThinkingLevel();
				if (saveDefaults(ctx, model, level)) ctx.ui.notify(`Default model: ${reference(model)} · ${level}`, 'info');
			} catch {
				ctx.ui.notify(`Could not apply ${reference(model)}. Check the provider configuration.`, 'error');
			} finally {
				applyingPicker = false;
			}
		},
	});
}
