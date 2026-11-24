/**
	* /conf — a centered, two-pane settings panel styled like /extensions.
	*
	* Reuses Pi's own SettingsSelectorComponent so every native /settings option,
	* theme picker, and model/warning submenu appears identically. Adds prose width
	* and extension preferences (from extensions-manager/settings.ts) as extra rows.
	*
	* Flow: build an in-memory SettingsManager snapshot -> collect every visible
	* field into `config` -> render it in the shared panel chrome -> on any change,
	* diff before/after with applyDelta and write only the changed leaves back to
	* settings.json via patchJson (preserving project-only values and concurrent edits).
	* Changes save globally and require /reload; unlike native /settings there is no
	* live preview (terminal appearance detection is not exposed to extensions).
	*/
import { type ExtensionAPI, type ExtensionContext, SettingsManager, SettingsSelectorComponent, getAgentDir } from '@earendil-works/pi-coding-agent';
import { Input, matchesKey, truncateToWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import { join } from 'node:path';
import { extensionSettings, globalSettings, getSetting, setSetting } from './extensions-manager/settings';
import { patchJson } from './extensions-manager/index';
import { panelScreen, panelOverlay, renderSplit, splitHeading, splitItem, splitLayout } from './shared/panel';

// Apply only changed leaves to fresh global settings, preserving project-only values
// and unrelated concurrent edits. Object keys (including model IDs) stay literal.
export function applyDelta(target: any, before: any, after: any): any {
	// Keys present in either snapshot; missing-from-after keys are deletions,
	// present-in-both keys keep the new value, and nested objects recurse.
	for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
		if (JSON.stringify(before?.[key]) === JSON.stringify(after?.[key])) continue;
		if (!(key in (after ?? {}))) {
			const previous = before?.[key];
			if (previous && typeof previous === 'object' && !Array.isArray(previous) && target[key] && typeof target[key] === 'object') {
				target[key] = applyDelta({ ...target[key] }, previous, {});
				if (!Object.keys(target[key]).length) delete target[key];
			} else delete target[key];
			continue;
		}
		const next = after[key];
		if (next && typeof next === 'object' && !Array.isArray(next)) {
			target[key] = applyDelta({ ...target[key] }, before?.[key] ?? {}, next);
		} else target[key] = next;
	}
	return target;
}

// Reuse Pi's exact rows, choices, theme picker and model/warning submenus.
// Browse them in an extensions-style centered panel with persistent descriptions.
// The row/callback adapter depends on private SettingsList fields (Pi 1.5.2).
export function createConf(pi: ExtensionAPI, ctx: ExtensionContext, done: () => void, terminal = { rows: 45 }, theme = ctx.ui.theme, host?: any) {
	const effective: any = pi.getSettings();
	const manager: any = SettingsManager.inMemory(effective);
	const settingsPath = join(getAgentDir(), 'settings.json');
	// Apply a manager mutation, then write only the resulting diff back to disk.
	const save = (method: string, ...args: any[]) => {
		const before = manager.getSettings();
		manager[method](...args);
		const after = manager.getSettings();
		patchJson(settingsPath, data => applyDelta(data, before, after));
	};
	// Fields whose native getter/setter name does not match the camelCase key.
	// Everything else is derived by capitalizing the first letter.
	const getters: Record<string, string> = {
		autoCompact: 'CompactionEnabled', autoResizeImages: 'ImageAutoResize', cacheWarmingMode: 'CacheWarmingMode',
		currentTheme: 'ThemeSetting', thinkingLevel: 'DefaultThinkingLevel', modelThinkingLevels: 'AllModelThinkingLevels',
	};
	// Plain boolean/string fields exposed by the native settings component.
	const fields = ['showImages', 'imageWidthCells', 'blockImages', 'enableSkillCommands', 'steeringMode', 'followUpMode', 'transport', 'sessionShareDestination', 'httpIdleTimeoutMs', 'hideThinkingBlock', 'mermaidRenderingMode', 'showCacheMissNotices', 'collapseChangelog', 'enableInstallTelemetry', 'doubleEscapeAction', 'treeFilterMode', 'showHardwareCursor', 'editorPaddingX', 'outputPad', 'autocompleteMaxVisible', 'quietStartup', 'defaultProjectTrust', 'clearOnShrink', 'showTerminalProgress', 'tuiMode', 'fullscreenExitOutput', 'fullscreenScrollbar', 'fullscreenCopyOnSelect', 'fullscreenWheelScrollLines', 'warnings'];
	const config: any = {};
	for (const field of [...fields, ...Object.keys(getters)]) {
		const suffix = getters[field] ?? field[0].toUpperCase() + field.slice(1);
		config[field] = manager[`get${suffix}`]();
	}
	config.currentTheme ??= 'system';
	config.thinkingLevel ??= 'medium';
	config.defaultModel = `${effective.defaultProvider ?? ''}/${effective.defaultModel ?? ''}`;
	config.currentModel = ctx.model;
	config.availableDefaultModels = ctx.modelRegistry.getAvailable();
	config.availableThinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
	config.availableThemes = ctx.ui.getAllThemes().map(t => t.name);
	config.terminalTheme = /light/i.test(ctx.ui.theme?.name ?? '') ? 'light' : 'dark';
	// Terminal appearance detection and live native-setting application are not exposed
	// to extensions. Theme selection is saved without preview; /reload applies it.
	const callbacks: any = { onCancel: done };
	// Native setter names that do not match the field's capitalised key.
	const aliases: Record<string, string> = {
		AutoCompact: 'CompactionEnabled', AutoResizeImages: 'ImageAutoResize', CacheWarmingMode: 'CacheWarmingMode',
		Theme: 'Theme', ModelThinkingLevel: 'ModelThinkingLevel',
	};
	for (const field of [...fields, 'autoCompact', 'autoResizeImages', 'cacheWarmingMode', 'theme']) {
		const suffix = field[0].toUpperCase() + field.slice(1);
		callbacks[`on${suffix}Change`] = (...args: any[]) => save(`set${aliases[suffix] ?? suffix}`, ...args);
	}
	callbacks.onModelThinkingLevelChange = (...args: any[]) => save('setModelThinkingLevel', ...args);
	callbacks.onModelThinkingLevelRemove = (...args: any[]) => save('removeModelThinkingLevel', ...args);
	const selector = new SettingsSelectorComponent(config, callbacks);
	const list: any = selector.getSettingsList();
	if (!Array.isArray(list.items) || typeof list.onChange !== 'function') throw new Error('Unsupported Pi settings component; use /settings.');
	// Extra rows beyond native settings: retry toggle + every extension preference.
	const extras = new Map([...globalSettings.filter(s => s.key === 'retry.enabled'), ...Object.values(extensionSettings).flat()].map(s => [s.key, s]));
	const originalChange = list.onChange;
	const extraIds = new Map<string, any>();
	for (const setting of extras.values()) {
		const id = `conf:${setting.key}`;
		extraIds.set(id, setting);
		const extension = setting.key.startsWith('extensionPreferences.') ? setting.key.split('.')[1] : 'agent';
		list.items.push({ id, label: setting.name === 'Prose width' ? 'Prose width' : `${extension}: ${setting.name}`, description: setting.description, currentValue: String(getSetting(effective, setting.key) ?? setting.fallback), values: setting.values.map(String) });
	}
	list.onChange = (id: string, value: string) => {
		try {
			const setting = extraIds.get(id);
			if (setting) {
				const typed = setting.values.find((v: any) => String(v) === value);
				patchJson(settingsPath, data => setSetting(data, setting.key, typed));
				setSetting(effective, setting.key, typed);
			} else originalChange(id, value);
		} catch (error) { ctx.ui.notify(`Could not save setting: ${String(error)}`, 'error'); }
	};
	// Extensions-style browser; retain the native submenu factories and callbacks.
	const search = new Input();
	let selected = 0, detailsFocused = false, searching = false, detailOffset = 0, focused = true;
	let submenu: any, status = '', detailLength = 0, viewport = 20;
	const items = () => list.items.filter((item: any) => `${item.label} ${item.description ?? ''}`.toLowerCase().includes(search.getValue().toLowerCase()));
	const current = () => items()[selected];
	// Toggle a scalar value, or open a native submenu for model/theme/warning pickers.
	const change = () => {
		const item = current(); if (!item) return;
		if (item.submenu) {
			detailsFocused = true;
			submenu = item.submenu(item.currentValue, (value: string | undefined) => {
				if (value !== undefined) { item.currentValue = value; list.onChange(item.id,value); status = 'Saved globally · /reload to apply'; }
				submenu = undefined; detailOffset = 0;
			});
		} else if (item.values?.length) {
			const next = item.values[(item.values.indexOf(item.currentValue)+1)%item.values.length];
			list.onChange(item.id,next); item.currentValue = next;
			status = 'Saved globally · /reload to apply';
		}
	};
	return {
		capturesViewportInput: true,
		get focused() { return focused; },
		set focused(value: boolean) { focused = value; search.focused = value && searching; },
		render(width: number) {
			const L = splitLayout(width, host, terminal.rows);
			viewport = L.body;
			const measure = Math.max(1, L.rightInner - 1);
			const filtered = items(); selected = Math.max(0,Math.min(selected,filtered.length-1));
			const item = current();
			const details: string[] = [];
			const add = (text: string) => details.push(...wrapTextWithAnsi(text,measure));
			if (item) {
				add(item.description || 'No description supplied by this Pi version.'); details.push('');
				add(`${theme.fg('muted','Current value:')} ${theme.bold(theme.fg('accent',String(item.currentValue)))}`); details.push('');
				if (submenu) details.push(...submenu.render(measure));
				else {
					if (item.values) { add(`${theme.fg('muted','Choices:')} ${item.values.join(' · ')}`); details.push(''); }
					add(theme.fg('muted', item.submenu ? 'Enter or Space opens the editor.' : 'Enter or Space changes the value.'));
					add(theme.fg('muted', 'Saved globally. Run /reload to apply. Project settings may override this value.'));
				}
			} else add('No matching settings. Backspace clears the filter.');
			detailLength = details.length;
			detailOffset = Math.min(detailOffset,Math.max(0,details.length-viewport));
			const start = Math.max(0,Math.min(selected-Math.floor(viewport/2),filtered.length-viewport));
			const value = (entry: any) => theme.fg('muted', truncateToWidth(String(entry.currentValue ?? ''), 12));
			const rows = Array.from({ length: viewport }, (_, row) => {
				const index = start+row, entry = filtered[index];
				if (!entry) return row === 0 && !filtered.length ? theme.fg('dim',' (no matches)') : '';
				return splitItem(theme, L.leftInner, entry.label, index===selected, !detailsFocused, value(entry));
			});
			const end = Math.min(details.length, detailOffset+viewport);
			return renderSplit(theme, width, host, {
				heading: splitHeading(theme, L.leftInner, 'Configuration', search, searching),
				rows,
				status: status || `${filtered.length ? selected+1 : 0}/${filtered.length} · reload to apply`,
				help: detailsFocused ? '← list · Tab focus · esc back' : '↑↓ browse · → details · Space edit',
			}, {
				tab: `${detailsFocused ? '● ' : ''}${submenu ? 'EDIT' : 'SETTING'}${item ? ` · ${item.label}` : ''}`,
				heading: item ? theme.fg('muted', ` ${item.id.startsWith('conf:') ? 'Extension preference' : 'Pi setting'} · saved globally`) : '',
				rows: details.slice(detailOffset, detailOffset+viewport).map(line => ' '+line),
				status: details.length > viewport ? `${detailOffset+1}–${end}/${details.length}` : '',
				help: submenu ? '↑↓ select · ⏎ change · esc back' : detailsFocused ? '↑↓ read · ⏎/Space edit · ← list · esc back' : 'Tab focus · / search · esc close',
			}, detailsFocused ? 'right' : 'left', terminal.rows);
		},
		invalidate() { selector.invalidate(); search.invalidate(); submenu?.invalidate?.(); },
		handleInput(data: string) {
			if (searching) {
				if (matchesKey(data,'escape') || matchesKey(data,'enter')) { searching=false; search.focused=false; }
				else search.handleInput(data);
				selected=0; detailOffset=0; return;
			}
			if (submenu) { submenu.handleInput?.(data); return; }
			if (matchesKey(data,'escape')) { if (detailsFocused) detailsFocused=false; else done(); }
			else if (matchesKey(data,'tab') || matchesKey(data,'shift+tab')) detailsFocused=!detailsFocused;
			else if (data==='/') { searching=true; search.focused=focused; }
			else if (matchesKey(data,'backspace')) { search.setValue(''); selected=0; detailOffset=0; }
			else if (matchesKey(data,'up') || data==='k') {
				if (detailsFocused) detailOffset=Math.max(0,detailOffset-1);
				else { selected=Math.max(0,selected-1); detailOffset=0; status=''; }
			} else if (matchesKey(data,'down') || data==='j') {
				if (detailsFocused) detailOffset=Math.min(Math.max(0,detailLength-viewport),detailOffset+1);
				else { selected=Math.min(items().length-1,selected+1); detailOffset=0; status=''; }
			} else if (matchesKey(data,'left')) detailsFocused=false;
			else if (matchesKey(data,'right') || matchesKey(data,'enter')) {
				if (detailsFocused) change(); else detailsFocused=true;
			} else if (data===' ') change();
		},
		selector,
	};
}

export default function conf(pi: ExtensionAPI) {
	pi.registerCommand('conf', {
		description: 'All native Pi settings plus prose width and extension preferences',
		handler: async (_args, ctx) => {
			if (ctx.mode !== 'tui') { ctx.ui.notify('/conf requires interactive mode.', 'info'); return; }
			let panelTui: any;
			await ctx.ui.custom((tui, theme, _keys, done) => {
				panelTui = tui;
				const component = createConf(pi,ctx,done,tui.terminal,theme,tui);
				const handleInput = component.handleInput;
				component.handleInput = data => { handleInput(data); tui.requestRender(); };
				return panelScreen(component, () => panelTui);
			}, panelOverlay(() => panelTui));
		},
	});
}
