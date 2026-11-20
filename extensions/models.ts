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
 */
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { patchJson } from './extensions-manager/index';
import { createBrowserPanel, panelScreen, panelOverlay, type panelViewport } from './shared/panel';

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
			let host: Parameters<typeof panelViewport>[0];
			const choice = await ctx.ui.custom<Choice | undefined>((tui, theme, keys, done) => {
				host = tui;
				return panelScreen(createBrowserPanel<Choice>(tui, theme, keys, () => done(undefined), {
					title: 'Models', group: 'Models', items: () => choices,
					section: entry => inFocus(entry) ? 'In Focus' : 'Other models',
					initialSelection: entry => isActive(entry) && (!focusedCount || inFocus(entry)),
					searchText: ({ model }) => `${reference(model)} ${model.name}`,
					label: entry => `${isActive(entry) ? '● ' : ''}${entry.model.id} · ${entry.model.provider}`,
					status: () => `${focusedCount} In Focus${scoped ? ' · Session scope' : ''}`,
					help: 'f pin/unpin',
					details: entry => {
						const { model, thinkingLevel } = entry;
						const key = reference(model);
						const { input, output, cacheRead, cacheWrite } = model.cost;
						return [
							theme.bold(theme.fg('accent', model.name)), key,
							theme.fg('muted', inFocus(entry) ? 'In Focus · f to unpin' : 'Other models · f to pin'),
							...(isActive(entry) ? [theme.fg('success', `Active · thinking: ${ctx.thinkingLevel}`)] : []),
							...(recommended.has(key) ? [recommended.get(key)!] : []),
							'', `Context window: ${count(model.contextWindow)} tokens`,
							`Max output: ${count(model.maxTokens)} tokens`, `Inputs: ${model.input.join(', ')}`,
							`Reasoning: ${model.reasoning ? 'supported' : 'not supported'}`,
							...(thinkingLevel !== undefined ? [`Scoped thinking level: ${thinkingLevel}`] : []),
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
				}), () => host);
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
