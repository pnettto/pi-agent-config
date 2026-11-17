import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { createBrowserPanel, panelOverlay, type panelViewport } from './shared/panel';

type Choice = ExtensionContext['scopedModels'][number];
const reference = (model: Choice['model']) => `${model.provider}/${model.id}`;
const count = (value: number) => value.toLocaleString('en-US');

export default function (pi: ExtensionAPI) {
 pi.registerCommand('m', {
  description: 'Browse and switch session models',
  handler: async (_args, ctx) => {
   if (ctx.mode !== 'tui') return ctx.ui.notify('/m needs the TUI', 'warning');
   const scoped = ctx.scopedModels.length > 0;
   const choices: readonly Choice[] = scoped ? ctx.scopedModels : ctx.modelRegistry.getAvailable().map(model => ({ model }));
   if (!choices.length) return ctx.ui.notify('No models available. Use /login or configure a model provider.', 'warning');

   const active = ctx.model && reference(ctx.model);
   const isActive = ({ model }: Choice) => reference(model) === active;
   let host: Parameters<typeof panelViewport>[0];
   const choice = await ctx.ui.custom<Choice | undefined>((tui, theme, keys, done) => {
    host = tui;
    return createBrowserPanel<Choice>(tui, theme, keys, () => done(undefined), {
     title: 'Models', group: 'Models', items: () => choices,
     initialSelection: isActive,
     searchText: ({ model }) => `${reference(model)} ${model.name}`,
     label: entry => `${isActive(entry) ? '● ' : ''}${entry.model.id} · ${entry.model.provider}`,
     status: () => scoped ? 'Session scope' : 'All available models',
     details: entry => {
      const { model, thinkingLevel } = entry;
      const { input, output, cacheRead, cacheWrite } = model.cost;
      return [
       theme.bold(theme.fg('accent', model.name)), reference(model),
       ...(isActive(entry) ? [theme.fg('success', `Active · thinking: ${ctx.thinkingLevel}`)] : []),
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
    });
   }, panelOverlay(() => host));
   if (!choice) return;

   const { model, thinkingLevel } = choice;
   try {
    if (!isActive(choice) && !(await pi.setModel(model))) {
     return ctx.ui.notify(`No authentication configured for ${model.provider}`, 'error');
    }
    if (thinkingLevel !== undefined) pi.setThinkingLevel(thinkingLevel);
    ctx.ui.notify(`Session model: ${reference(model)}`, 'info');
   } catch {
    ctx.ui.notify(`Could not apply ${reference(model)}. Check the provider configuration.`, 'error');
   }
  },
 });
}
