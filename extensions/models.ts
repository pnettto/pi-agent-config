import { getAgentDir, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { patchJson } from './extensions-manager/index';
import { createBrowserPanel, panelOverlay, type panelViewport } from './shared/panel';

type Choice = ExtensionContext['scopedModels'][number];
const reference = (model: Choice['model']) => `${model.provider}/${model.id}`;
const count = (value: number) => value.toLocaleString('en-US');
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
  description: 'Switch and save your model · /m settings manages the shortlist',
  getArgumentCompletions: prefix => 'settings'.startsWith(prefix) ? [{ value: 'settings', label: 'settings' }] : null,
  handler: async (args, ctx) => {
   if (ctx.mode !== 'tui') return ctx.ui.notify('/m needs the TUI', 'warning');
   const mode = args.trim();
   if (mode && mode !== 'settings') return ctx.ui.notify('Use /m or /m settings.', 'warning');
   const managing = mode === 'settings';
   const scoped = ctx.scopedModels.length > 0;
   const eligible: readonly Choice[] = scoped ? ctx.scopedModels : ctx.modelRegistry.getAvailable().map(model => ({ model }));
   // Include every available model in settings, even when this session is scoped.
   const catalog = new Map(eligible.map(entry => [reference(entry.model), entry]));
   if (managing && scoped) for (const model of ctx.modelRegistry.getAvailable()) {
    const key = reference(model);
    if (!catalog.has(key)) catalog.set(key, { model });
   }
   let visibility: Record<string, boolean>;
   try {
    const settings = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : {};
    visibility = settings.extensionPreferences?.models?.visibility ?? {};
   } catch {
    return ctx.ui.notify('Could not read model preferences from Pi settings.', 'error');
   }
   const surfaced = (key: string) => typeof visibility[key] === 'boolean' ? visibility[key] : recommended.has(key);
   const choices = managing ? [...catalog.values()] : [...catalog].filter(([key]) => surfaced(key)).map(([, entry]) => entry);
   if (!choices.length) return ctx.ui.notify(catalog.size ? 'No surfaced models in scope. Use /m settings to show more.' : 'No models available. Use /login or configure a model provider.', 'warning');

   const active = ctx.model && reference(ctx.model);
   const isActive = ({ model }: Choice) => reference(model) === active;
   let host: Parameters<typeof panelViewport>[0];
   const choice = await ctx.ui.custom<Choice | undefined>((tui, theme, keys, done) => {
    host = tui;
    return createBrowserPanel<Choice>(tui, theme, keys, () => done(undefined), {
     title: managing ? 'Model visibility' : 'Models', group: 'Models', items: () => choices,
     initialSelection: isActive,
     searchText: ({ model }) => `${reference(model)} ${model.name}`,
     label: entry => {
      const { model } = entry;
      const marker = managing ? (surfaced(reference(model)) ? '✓ ' : '· ') : (isActive(entry) ? '● ' : '');
      return `${marker}${model.id} · ${model.provider}`;
     },
     status: () => managing ? 'Enter toggles visibility' : `${scoped ? 'Session scope · ' : ''}Shortlist · /m settings to edit`,
     confirmLabel: managing ? 'Enter toggle' : 'Enter select',
     details: entry => {
      const { model, thinkingLevel } = entry;
      const key = reference(model);
      const { input, output, cacheRead, cacheWrite } = model.cost;
      return [
       theme.bold(theme.fg('accent', model.name)), key,
       ...(managing ? [surfaced(key) ? 'Shown in /m' : 'Hidden from /m'] : []),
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
     confirm: entry => {
      if (!managing) return done(entry);
      const key = reference(entry.model);
      const next = !surfaced(key);
      try {
       let updated = visibility;
       patchJson(settingsPath, settings => {
        const models = ((settings.extensionPreferences ??= {}).models ??= {});
        updated = models.visibility = { ...models.visibility, [key]: next };
        return settings;
       });
       visibility = updated;
      } catch {
       ctx.ui.notify('Could not save model visibility.', 'error');
      }
      tui.requestRender();
     },
    });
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
