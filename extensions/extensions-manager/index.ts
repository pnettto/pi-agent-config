/**
	* /extensions and /tools — inspect and manage extensions, tools, and loading rules.
	*
	* /extensions (Ctrl+Shift+X) lists every discovered extension with its commands,
	* settings, and enable/disable (loading) switch. /tools lists the agent's tools
	* with parameter schemas and per-tool model-visibility switches.
	*
	* Both share the same centered two-pane browser (title, search, list/detail, status
	* and help rows). Loading rules (e.g. "-path" exclusions) are written to
	* settings.json; tool visibility toggles write to extensions-manager.json via the
	* `prefs` object. Settings apply after /reload; tool visibility is runtime-only
	* unless "remember tools" is enabled.
	*
	* Exports patchJson() used by several other extensions to write settings.json
	* atomically without clobbering unrelated fields.
	*/
import type { ExtensionAPI, ExtensionContext, ToolInfo } from '@earendil-works/pi-coding-agent';
import { getAgentDir } from '@earendil-works/pi-coding-agent';
import { Input, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import { existsSync, readdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { extensionSettings, getSetting, setSetting, type Setting } from './settings';
import { panelChrome, panelKey, panelScreen, panelOverlay, renderSplit, splitHeading, splitItem, splitLayout, splitSection, type SplitPane } from '../shared/panel';

type Prefs = { compact: boolean; rememberTools: boolean; disabledTools: string[] };
type Item = { id: string; name: string; description: string; path?: string; tool?: ToolInfo; commands?: ReturnType<ExtensionAPI['getCommands']>; observed?: boolean; setting?: Setting };
const defaults: Prefs = { compact: true, rememberTools: false, disabledTools: [] };
const descriptions: Record<string, string> = {
	'extensions': 'Browse extensions, inspect tools, and change loading and display settings.',
	'permission-gate': 'Requests approval before potentially dangerous shell commands.',
	'protected-paths': 'Blocks tool writes and edits to secrets and generated directories.',
	'git-checkpoint': 'Creates stash checkpoints so session forks can restore working code.',
	'clear-on-quit': 'Clears the terminal when Pi exits.',
	'notify': 'Plays a sound when Pi finishes or needs attention.',
	'gondolin': 'Runs tools in a micro-VM. Changes to host-backed workspace files still affect the host.',
	'file-explorer': 'Shows a full-screen file tree, preview and Git status.',
	'git-changes': 'Shows diffs and supports staging and unstaging changes.',
	'session-time-limit': 'Sets a per-prompt time limit.',
	'status-footer': 'Shows Git status, context usage, cost, and model information in the footer.',
	'parallel-web': 'Default Parallel search and page reading. Secure macOS Keychain setup, fast mode, bounded output and a request budget.',
	'questionnaire': 'Asks multiple-choice questions, including multi-question forms.',
	'btw': 'Answers side questions in a full-screen panel without adding them to the conversation context.',
	'models': 'Browses available models, pins favorites in In Focus, and saves model and effort choices as startup defaults.',
	'commit-gate': 'Requests approval before the agent creates a Git commit.',
};
const usage: Record<string, string[]> = {
	'extensions': ['/extensions or Ctrl+Shift+X opens this panel.'],
	'file-explorer': ['Ctrl+F opens the file tree. The . key toggles hidden files.', 'Selecting a file in the left-hand tree automatically previews it on the right. → focuses the preview; ←/Esc/q returns to the browser. ↑↓ scroll, Shift+↑↓ jumps 5 lines. z toggles a full-screen, centered Zen reader (180 content columns); z/Esc returns to the previous pane. Enter adds @path to chat; o explicitly opens unsupported files externally.'],
	'git-changes': ['Ctrl+G opens source control; . toggles ignored files; s/u stages/unstages. Press z for the diff-only Zen view; z/Esc returns. Press d in either pane to toggle and save inline/side-by-side diffs, or change Diff layout in Settings. Side-by-side shows old text left and new text right; narrow previews and combined merge diffs fall back to inline.', 'Select/click files on the left to preview their diff on the right. Enter/Right focuses the diff; Up/Down scrolls, Shift+Up/Down jumps 5 lines, [ / ] jumps hunks. Left/Esc/q returns to the list; Tab switches panes. Ctrl+G closes both.'],
	'session-time-limit': ['/time-limit opens the clock settings.', '/time-limit 10m sets ten minutes per prompt.', '/time-limit off removes the limit for this session.'],
	'parallel-web': ['/web-search setup saves a key through a masked native macOS dialog, without putting it in chat or config files.', 'The first missing key or HTTP 401 opens setup once in interactive macOS Pi. Other errors do not prompt.', '/web-search status shows activation, key source, usage and request budget. /web-search on or /web-search off switches the tools.', 'Keychain is preferred; PARALLEL_API_KEY remains a fallback.'],
	'gondolin': ['/gondolin shows VM status. /web help lists browser-app commands.', '/web and /web list open the shared app panel: o opens, r refreshes, e re-exposes selected, n exposes a new port, c closes selected, a closes all, x shows an inline confirmation: y kills, n/Esc cancels; port input also stays inside the panel. /web expose <port> exposes a running guest server.', '/web close <port> or /web close all removes browser access without stopping servers. Closed apps stay listed for re-exposure. /web kill <port> stops guest listener processes. Multiple apps per VM get distinct automatic host URLs.'],
	'status-footer': ['/footer switches between the custom footer and the built-in footer.'],
	'models': ['/m opens the model picker. Press / to search both sections, f to pin or unpin the highlighted model, and Enter to switch.'],
};

// Read fresh settings for each update, preserving unrelated fields.
export function patchJson(path: string, update: (value: any) => any) {
	const value = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
	const next = update(value);
	const temp = `${path}.extensions-${process.pid}.tmp`;
	writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
	renameSync(temp, path);
}
export function discover(directory: string): string[] {
	if (!existsSync(directory)) return [];
	return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
		if (entry.name.startsWith('.')) return [];
		const path = join(directory, entry.name);
		if (entry.isFile() && /\.[cm]?[jt]s$/.test(entry.name)) return [path];
		if (!entry.isDirectory()) return [];
		for (const name of ['index.ts', 'index.js']) if (existsSync(join(path, name))) return [join(path, name)];
		return [];
	});
}
function title(path: string) { return basename(path).startsWith('index.') ? basename(dirname(path)) : basename(path).replace(/\.[^.]+$/, ''); }
function clean(text: string) { return text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' '); }
function displayName(name: string) { return name.replace(/^builtin:/,'').replace(/[-_]/g,' ').replace(/\b\w/g,c=>c.toUpperCase()).replace(/\bMcp\b/g,'MCP').replace(/\bApi\b/g,'API').replace(/Deepseek/g,'DeepSeek'); }
function displayValue(value: unknown) { return value === true ? 'On' : value === false ? 'Off' : String(value).replace(/-/g,' '); }

export default function extensionsManager(pi: ExtensionAPI) {
	const agentDir = getAgentDir();
	const configPath = join(agentDir, 'extensions-manager.json');
	const settingsPath = join(agentDir, 'settings.json');
	let prefs = { ...defaults };
	try {
		// Read the previous config once if this is an upgrade; never use its palette.
		const source = existsSync(configPath) ? configPath : join(agentDir, 'atelier.json');
		const saved = JSON.parse(readFileSync(source, 'utf8'));
		prefs = { compact: saved.compact !== false, rememberTools: saved.rememberTools === true,
			disabledTools: Array.isArray(saved.disabledTools) ? saved.disabledTools.filter((n: unknown) => typeof n === 'string') : [] };
	} catch { /* Missing or invalid preferences: use defaults. */ }
	let open = false;
	const save = () => patchJson(configPath, () => prefs);
	const loadPreferences = () => {
		const configured = pi.getSettings().extensionPreferences?.['extensions-manager'];
		if (typeof configured?.compact === 'boolean') prefs.compact = configured.compact;
		if (typeof configured?.rememberTools === 'boolean') prefs.rememberTools = configured.rememberTools;
		return configured;
	};
	const restore = () => {
		if (prefs.rememberTools) pi.setActiveTools(pi.getActiveTools().filter(name => !prefs.disabledTools.includes(name)));
	};
	// Runtime APIs are unavailable during factory execution.
	pi.on('session_start', (_event, ctx) => {
		const configured = loadPreferences();
		restore();
		if (typeof configured?.expanded === 'boolean') ctx.ui.setToolsExpanded(configured.expanded);
	});
	pi.on('before_agent_start', restore);

	async function show(ctx: ExtensionContext, tab: number = 0) {
		if (ctx.mode !== 'tui') { ctx.ui.notify('Extensions requires interactive mode.', 'info'); return; }
		if (open) return;
		open = true;
		try {
			loadPreferences();
			const tools = pi.getAllTools();
			const commands = pi.getCommands().filter(c => c.source === 'extension');
			const paths = new Set(discover(join(agentDir, 'extensions')));
			if (ctx.isProjectTrusted()) for (const p of discover(join(ctx.cwd, '.pi', 'extensions'))) paths.add(p);
			for (const entry of [...tools, ...commands]) {
				const path = entry.sourceInfo.path;
				if (path && !path.startsWith('<') && entry.sourceInfo.source !== 'sdk' &&
					(entry.sourceInfo.source !== 'builtin' || ['builtin:mcp', 'builtin:codemode', 'builtin:tool-search', 'builtin:llama.cpp'].includes(path))) paths.add(path);
			}
			const extensions: Item[] = [...paths].map(path => {
				const owned = commands.filter(c => c.sourceInfo.path === path);
				const name = title(path) === 'extensions-manager' ? 'extensions' : title(path);
				return { id: path, path, name, commands: owned,
					observed: owned.length > 0 || tools.some(t => t.sourceInfo.path === path),
					description: descriptions[name] ?? (owned.map(c => c.description).filter(Boolean).join(' · ') || 'No description registered. See the extension source or README.') };
			}).sort((a,b) => Number(a.path?.startsWith('builtin:')) - Number(b.path?.startsWith('builtin:')) || a.name.localeCompare(b.name));
			const exclusions = new Set<string>((pi.getSettings().extensions ?? []).filter((p: string) => p.startsWith('-')).map((p: string) => p.slice(1)));
			let panelTui: any;
			await ctx.ui.custom<void>((tui, theme, kb, done) => {
				panelTui = tui;
				let selected = 0, detailOffset = 0, searching = false, detailsFocused = false, focused = true;
				let message = '', settingsFocused = false, selectedSetting = 0, technical = false;
				let detailLength = 1;
				const changedLoading = new Set<string>();
				const effective: any = pi.getSettings();
				const currentSetting = (s: Setting) => getSetting(effective,s.key) ?? s.fallback;
				const changeSetting = (setting: Setting, direction = 1) => {
					const index = setting.values.indexOf(currentSetting(setting));
					const next = setting.values[(Math.max(0,index)+direction+setting.values.length)%setting.values.length];
					patchJson(settingsPath,data=>setSetting(data,setting.key,next));
					setSetting(effective,setting.key,next);
					message = 'Saved · reload to apply';
				};
				const search = new Input();
				const panelTitle = tab === 0 ? 'Extensions' : 'Tools';
				const list = (): Item[] => (tab === 0 ? extensions : tools.map(tool => ({ id: tool.name, name: tool.name, description: tool.description, tool })))
					.filter(item => `${item.name} ${item.description}`.toLowerCase().includes(search.getValue().toLowerCase()));
				const refresh = () => tui.requestRender();
				const disabled = (item: Item) => item.path ? exclusions.has(item.path) : item.tool ? !pi.getActiveTools().includes(item.id) : false;
				const toggle = async () => {
					const item = list()[selected]; if (!item) return;
					if (tab === 0) {
						if (item.name === 'extensions') { message = 'This panel cannot disable itself.'; return; }
						const enabling = disabled(item);
						patchJson(settingsPath, data => ({ ...data, extensions: [...(data.extensions ?? []).filter((p: string) => p !== `-${item.path}` && p !== `+${item.path}`), `${enabling ? '+' : '-'}${item.path}`] }));
						enabling ? exclusions.delete(item.path!) : exclusions.add(item.path!);
						changedLoading.add(item.id);
						message = 'Saved. Run /reload to apply.';
					} else if (tab === 1) {
						if (!ctx.isIdle()) { message = 'Wait for the current response to finish before changing tools.'; return; }
						if (item.tool?.exposure === 'hidden') { message = 'Hidden tools cannot be activated.'; return; }
						const active = pi.getActiveTools();
						const off = active.includes(item.id);
						pi.setActiveTools(off ? active.filter(n => n !== item.id) : [...active, item.id]);
						prefs.disabledTools = off ? [...new Set([...prefs.disabledTools, item.id])] : prefs.disabledTools.filter(n => n !== item.id);
						save();
						message = `${item.name}: ${off ? 'off' : 'on'}. ${prefs.rememberTools ? 'Saved for future sessions.' : 'Current runtime only.'}`;
					}
				};
				let busy = false;
				return panelScreen({
					get focused() { return focused; },
					set focused(value: boolean) { focused = value; search.focused = value && searching; },
					capturesViewportInput: true,
					invalidate() { search.invalidate(); },
					async handleInput(data: string) {
						if (busy) return;
						const key = panelKey(data, kb);
						if (searching) {
							if (key === 'cancel' || key === 'confirm') { searching = false; search.focused = false; }
							else search.handleInput(data);
							selected = 0; detailOffset = 0; refresh(); return;
						}
						if (key === 'cancel' && settingsFocused) { settingsFocused = false; refresh(); return; }
						if (key === 'cancel' && detailsFocused) { detailsFocused = false; refresh(); return; }
						if (key === 'cancel' || matchesKey(data, 'ctrl+shift+x')) { done(); return; }
						if (key === 'focus') {
							detailsFocused = !detailsFocused; settingsFocused = false;
						} else if (key === 'up') {
							if (settingsFocused) selectedSetting = Math.max(0,selectedSetting-1);
							else if (detailsFocused) detailOffset = Math.max(0, detailOffset - 1);
							else { selected = Math.max(0, selected - 1); detailOffset = 0; message = ''; }
						} else if (key === 'down') {
							if (settingsFocused) selectedSetting = Math.min((extensionSettings[list()[selected]?.name] ?? []).length-1,selectedSetting+1);
							else if (detailsFocused) detailOffset = Math.min(detailLength-1, detailOffset+1);
							else { selected = Math.min(list().length - 1, selected + 1); detailOffset = 0; message = ''; }
						} else if (settingsFocused && (matchesKey(data,'left') || matchesKey(data,'right') || kb.matches(data,'tui.select.confirm') || data === ' ')) {
							const setting = (extensionSettings[list()[selected]?.name] ?? [])[selectedSetting];
							if (setting) { try { changeSetting(setting,matchesKey(data,'left') ? -1 : 1); } catch(error) { message = `Could not save: ${String(error)}`; } }
						} else if (matchesKey(data, 'left') && detailsFocused) detailsFocused = false;
						else if (kb.matches(data, 'tui.select.confirm') || matchesKey(data, 'right')) {
							if (detailsFocused && (extensionSettings[list()[selected]?.name] ?? []).length && tab === 0) { settingsFocused = true; selectedSetting = 0; }
							detailsFocused = true;
						} else if (data === 'd') technical = !technical;
						else if (key === 'search') { searching = true; detailsFocused = false; settingsFocused = false; search.focused = focused; }
						else if (key === 'clear') { search.setValue(''); selected = 0; detailOffset = 0; }
						else if (data === ' ') {
							busy = true;
							try { await toggle(); } catch (error) { message = `Could not save: ${String(error)}`; }
							finally { busy = false; }
						}
						refresh();
					},
					render(width: number) {
						const chrome = panelChrome(theme, width, tui.terminal.rows, tui);
						const { paint, fit } = chrome;
						const L = splitLayout(width, tui);
						const available = L.body;
						const items = list(); selected = Math.max(0, Math.min(selected, items.length-1));
						const item = items[selected];
						const measure = Math.max(1, L.rightInner-1);
						const details: string[] = [], settingPositions: number[] = [];
						const add = (text: string) => details.push(...wrapTextWithAnsi(clean(text),measure));
						const heading = (text: string) => details.push(paint(theme.bold(text),'accent'));
						const section = (text: string) => {
							const rule = '─'.repeat(Math.max(0,measure-visibleWidth(text)-1));
							details.push(truncateToWidth(paint(theme.bold(text),'accent')+paint(` ${rule}`,'border'),measure));
						};
						const commandText = (text: string) => {
							for (const line of wrapTextWithAnsi(clean(text),measure)) {
								details.push(line.replace(/\/[a-z][\w-]*(?::\d+)?/gi, command => paint(command,'accent')));
							}
						};
						if (item) {
							heading(displayName(item.name)); details.push(''); add(item.description); details.push('');
							if (tab === 0) {
								const off = exclusions.has(item.id);
								const status = off ? 'Disabled on reload' : changedLoading.has(item.id) ? 'Enabled on reload' : 'Enabled';
								for (const line of wrapTextWithAnsi(`[ ${status} ]`,measure)) details.push(paint(line,off ? 'warning' : 'success'));
								for (const line of wrapTextWithAnsi(item.name === 'extensions' ? 'This panel cannot disable itself.' : `Space to ${off ? 'enable' : 'disable'} · reload to apply`,measure)) details.push(paint(line,'muted'));
								add(item.observed ? 'Loaded' : 'Local extension · load status unverified');
								const options = extensionSettings[item.name] ?? [];
								if (options.length) {
									details.push(''); section('Settings  →');
									for (const line of wrapTextWithAnsi(settingsFocused ? 'Reload to apply changes' : 'Enter to edit · reload to apply',measure)) details.push(paint(line,'muted'));
									details.push('');
									// Keep values near their labels, not at the far edge of the pane.
									const labelWidth = Math.min(26,Math.max(...options.map(setting=>visibleWidth(setting.name))));
									options.forEach((setting,index) => {
										settingPositions.push(details.length);
										const selected = settingsFocused && index === selectedSetting;
										const raw = currentSetting(setting);
										const value = setting.key.endsWith('.volume') ? `${Number((Number(raw)*100).toFixed(1))}%` : setting.key.endsWith('.minutes') ? `${raw} min` : displayValue(raw);
										const prefix = selected ? '› ' : '  ';
										const label = fit(setting.name,labelWidth);
										const controls = selected ? `‹ ${value} ›` : value;
										if (measure >= 2+labelWidth+3+visibleWidth(controls)) {
											const row = selected ? `${prefix}${label}   ${controls}` : `${prefix}${label}   ${paint(theme.bold(value),'accent')}`;
											details.push(paint(fit(row,measure),'text',selected));
										} else {
											// Narrow panes stack the value instead of clipping either field.
											for (const line of wrapTextWithAnsi(`${prefix}${setting.name}`,measure)) details.push(paint(fit(line,measure),'text',selected));
											for (const line of wrapTextWithAnsi(`  ${controls}`,measure)) details.push(paint(fit(line,measure),selected ? 'text' : 'accent',selected));
										}
									});
									if (settingsFocused) { details.push(''); add(options[selectedSetting]?.description ?? ''); }

								}
								details.push(''); section('Commands');
								for (const c of item.commands ?? []) { details.push(''); commandText(`/${c.name} — ${c.description ?? ''}`); }
								if (!item.commands?.length) { details.push(''); add('Runs automatically; no commands.'); }
								for (const hint of usage[item.name] ?? []) { details.push(''); commandText(hint); }
								if (technical) { details.push(''); section('Technical details'); add('Global loading rules apply after reload. Project and CLI rules can override them.'); details.push(''); add(item.path!); }
							} else if (tab === 1) {
								details.push(paint(`Model access: ${disabled(item) ? 'Off' : 'On'}`,'muted'));
								if (technical) add(`Exposure: ${item.tool!.exposure ?? 'direct'}`);
								if (['codemode','deferred'].includes(item.tool!.exposure ?? '')) add('Still callable through other tools when model visibility is off.');
								details.push(''); section('Parameters'); details.push('');
								const schema = item.tool!.parameters as any;
								for (const [name, prop] of Object.entries(schema?.properties ?? {}) as [string, any][]) {
									heading(`${name}${schema.required?.includes(name) ? ' · required' : ' · optional'}`);
									details.push(paint(`${prop.type ?? 'value'}${prop.enum ? ` · ${prop.enum.join(', ')}` : ''}`,'muted'));
									if (prop.description) add(prop.description);
									details.push('');
								}
								if (technical) { details.push(''); section('Technical details'); add('Model visibility is not a security permission.'); add(item.tool!.sourceInfo.path); }
							}
						} else add('No matches. Backspace clears the filter.');
						detailLength = Math.max(1,details.length);
						if (settingsFocused) {
							const position = settingPositions[selectedSetting] ?? 0;
							if (position < detailOffset) detailOffset = position;
							if (position >= detailOffset+available-1) detailOffset = Math.max(0,position-available+2);
						}
						detailOffset = Math.min(detailOffset, Math.max(0, details.length-available));
						const navigation: {index?:number;heading?:string}[] = [];
						let previousGroup = '';
						items.forEach((entry,index) => {
							const group = tab === 0 ? (entry.path?.startsWith('builtin:') ? 'Built-in' : 'Custom') : tab === 1 ? 'Available tools' : 'Preferences';
							if (group !== previousGroup) { navigation.push({heading:group}); previousGroup=group; }
							navigation.push({index});
							if (!prefs.compact) navigation.push({});
						});
						const selectedRow = navigation.findIndex(row=>row.index===selected);
						const start = Math.max(0,Math.min(selectedRow-Math.floor(available/2),navigation.length-available));
						const leftRows = Array.from({ length: available }, (_, row) => {
							const nav = navigation[start+row];
							if (nav?.heading) return splitSection(theme, nav.heading);
							const entry = nav?.index === undefined ? undefined : items[nav.index];
							if (!entry) return row === 0 && !items.length ? theme.fg('dim',' (no matches)') : '';
							const off = disabled(entry);
							return splitItem(theme, L.leftInner, off ? theme.fg('dim', displayName(entry.name)) : displayName(entry.name), nav!.index === selected, !detailsFocused,
								off ? theme.fg('warning','off') : theme.fg('success','on'));
						});
						const end = Math.min(details.length, detailOffset+available);
						const left: SplitPane = {
							heading: splitHeading(theme, L.leftInner, tab === 0 ? 'Extensions' : 'Tools', search, searching),
							rows: leftRows,
							status: L.narrow && message ? message : `${items.length ? selected+1 : 0} / ${items.length}`,
							help: detailsFocused ? '← list · Tab focus · esc back' : L.narrow ? '↑↓ browse · → details · Space switch · esc' : '↑↓ browse · → details · Space switch',
						};
						const right: SplitPane = {
							tab: `${detailsFocused ? '● ' : ''}${settingsFocused ? 'SETTINGS' : 'DETAILS'}${item ? ` · ${displayName(item.name)}` : ''}`,
							heading: item ? theme.fg('muted', ' ' + (tab === 0 ? (item.path?.startsWith('builtin:') ? 'Built-in' : 'Custom') + ` · ${disabled(item) ? 'off' : 'on'}` : `Model access: ${disabled(item) ? 'off' : 'on'} · ${item.tool!.exposure ?? 'direct'} · configuration in /conf`)) : '',
							rows: details.slice(detailOffset, detailOffset+available).map(line => ' '+line),
							status: [message, details.length > available ? `${detailOffset+1}–${end}/${details.length}` : ''].filter(Boolean).join(' · '),
							help: settingsFocused ? '↑↓ choose · ←→ change · esc details'
								: detailsFocused ? (tab === 0 && (extensionSettings[item?.name ?? ''] ?? []).length ? '⏎ edit settings · ↑↓ scroll · Space switch · esc back' : '↑↓ scroll · Space switch · ← list · esc back')
								: 'Tab focus · d technical · esc close',
						};
						return renderSplit(theme, width, tui, left, right, detailsFocused ? 'right' : 'left');
					},
				}, () => panelTui);
			}, panelOverlay(() => panelTui));
		} finally { open = false; }
	}
	pi.registerCommand('extensions', { description: 'Manage extensions and loading rules', handler: async (_args,ctx) => show(ctx) });
	pi.registerCommand('tools', { description: 'Inspect tools and switch model visibility', handler: async (_args,ctx) => show(ctx, 1) });
	pi.registerShortcut('ctrl+shift+x', { description: 'Open Extensions', handler: ctx => show(ctx) });
}
