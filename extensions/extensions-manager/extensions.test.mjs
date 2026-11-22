import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
// Pi's bundled node_modules: PI_NODE_MODULES, else the newest installed release.
const releases = join(homedir(), '.pi/agent/install/releases');
const root = process.env.PI_NODE_MODULES ?? join(releases,
 readdirSync(releases).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1), 'node_modules');
const require = createRequire(`${root}/jiti/package.json`);
const { createJiti } = require('jiti');
const tui = await import(`${root}/@earendil-works/pi-tui/dist/index.js`);
const home = mkdtempSync(join(tmpdir(), 'extensions-test-'));
const jiti = createJiti(import.meta.url, { moduleCache: false, interopDefault: false, alias: {
 '@earendil-works/pi-coding-agent': `${home}/agent.cjs`,
 '@earendil-works/pi-tui': `${root}/@earendil-works/pi-tui/dist/index.js`,
} });
writeFileSync(`${home}/agent.cjs`, `exports.getAgentDir = () => ${JSON.stringify(home)};`);
const { default: extension, discover, patchJson } = await jiti.import('./index.ts');
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');
const { getThemeByName } = await import(`${root}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const kb = { matches: (data,id) => tui.matchesKey(data, ({ 'tui.select.up':'up','tui.select.down':'down','tui.select.confirm':'enter','tui.select.cancel':'escape' })[id]) };
function harness({ busy = false, appearance = 'dark', extensionPath = '/tmp/web.ts', settings = {} } = {}) {
 let component, options, active = ['read', 'search'], toolCalls = 0, closed = false, editorChanges = 0, expanded = false;
 const terminal = { rows: 32 };
 const handlers = {}, commands = new Map(), shortcuts = new Map();
 const tools = [
  { name:'read', description:'Read files 中文 🌿. ' + 'Description text. '.repeat(60), parameters:{ type:'object',properties:{path:{type:'string', description:'File path'}},required:['path'] }, sourceInfo:{path:'builtin:read',source:'builtin'}, exposure:'direct' },
  { name:'search', description:'Search the web', parameters:{type:'object',properties:{}}, sourceInfo:{path:'/tmp/web.ts',source:'user'}, exposure:'deferred' },
 ];
 const pi = {
  on:(name,fn) => { handlers[name] = fn; },
  registerCommand:(name,opts) => commands.set(name,opts),
  registerShortcut:(key,opts) => shortcuts.set(key,opts),
  getAllTools:() => tools, getActiveTools:() => active,
  setActiveTools:names => { active = names; toolCalls++; },
  getSettings:() => ({extensions:[],...settings}),
  getCommands:() => [{name:'web',description:'Browse the web',source:'extension',sourceInfo:{path:extensionPath,source:'user'}},{name:'mcp',description:'MCP',source:'extension',sourceInfo:{path:'builtin:mcp',source:'builtin'}}],
 };
 const ctx = { mode:'tui', hasUI:true, cwd:home, isProjectTrusted:() => false, isIdle:() => !busy,
  ui:{ notify:()=>{}, getToolsExpanded:()=>expanded, setToolsExpanded:value=>{expanded=value;}, setEditorText:()=>{editorChanges++;}, confirm:async()=>true,
   custom:async (factory,opts) => { options = opts; component = factory({terminal,requestRender(){}},getThemeByName(appearance),kb,()=>{closed=true;}); },
  },
 };
 extension(pi);
 return { ctx,terminal,commands,shortcuts,handlers,get component(){return component;},get options(){return options;},get active(){return active;},get closed(){return closed;},get toolCalls(){return toolCalls;},get editorChanges(){return editorChanges;} };
}
test('built-ins sort after local extensions', async () => {
 const h = harness(); await h.commands.get('extensions').handler('',h.ctx);
 const output = strip(h.component.render(100).join('\n'));
 assert.ok(output.includes('Custom'));
 assert.ok(output.indexOf('Custom') < output.indexOf('Built-in'));
 assert.ok(output.indexOf('› Web') < output.indexOf('MCP'));
});
test('extension settings save selected values without replacing unrelated fields', async () => {
 writeFileSync(join(home,'settings.json'),JSON.stringify({unrelated:42,extensionPreferences:{notify:{permission:false}}}));
 const h = harness({extensionPath:'/tmp/notify.ts'});
 h.ctx.ui.select = async () => { throw new Error('Settings must stay inside the overlay'); };
 await h.commands.get('extensions').handler('',h.ctx);
 await focusSettings(h);
 assert.ok(text(h).includes('Settings · editing'));
 await h.component.handleInput('\x1b[C');
 await h.component.handleInput('\x1b[B');
 await h.component.handleInput('\x1b[A');
 await h.component.handleInput('\x1b[C');
 await h.component.handleInput('\x1b[D');
 const saved = JSON.parse(readFileSync(join(home,'settings.json'),'utf8'));
 assert.equal(saved.unrelated,42); assert.equal(saved.extensionPreferences.notify.permission,false);
 assert.equal(saved.extensionPreferences.notify.completion,false);
});
test('file explorer exposes and saves the text reader toggle', async () => {
 writeFileSync(join(home,'settings.json'),JSON.stringify({unrelated:42,extensionPreferences:{notify:{permission:false}}}));
 const h = harness({extensionPath:'/tmp/file-explorer.ts'});
 await open(h); await focusSettings(h);
 assert.ok(text(h).includes('Text reader in Pi'));
 await h.component.handleInput('\x1b[C');
 const saved = JSON.parse(readFileSync(join(home,'settings.json'),'utf8'));
 assert.equal(saved.extensionPreferences['file-explorer'].textReader,false);
 assert.equal(saved.unrelated,42);
 assert.equal(saved.extensionPreferences.notify.permission,false);
});
test('prose width settings cycle 80, 100, 120 and off while preserving other preferences', async () => {
 writeFileSync(join(home,'settings.json'),JSON.stringify({unrelated:42,extensionPreferences:{notify:{permission:false}}}));
 const h = harness({extensionPath:'/tmp/prose-width.ts'});
 await open(h); await focusSettings(h);
 assert.ok(text(h).includes('Prose width'));
 for (const columns of [100,120,'off',80]) {
  await h.component.handleInput('\x1b[C');
  const saved = JSON.parse(readFileSync(join(home,'settings.json'),'utf8'));
  assert.equal(saved.extensionPreferences['prose-width'].columns,columns);
  assert.equal(saved.unrelated,42);
  assert.equal(saved.extensionPreferences.notify.permission,false);
 }
 assert.ok(text(h).includes('reload to apply'));
});
test('extensions panel has no Tools or global Settings section', async () => {
 const h = harness(); await open(h);
 for(let i=0;i<6;i++) {
  const output=text(h);
  assert.ok(!output.includes('Extensions only'));
  assert.ok(!output.includes('configuration: /conf'));
  assert.ok(!output.includes('Available tools'));
  assert.ok(!output.includes('List Density'));
  await h.component.handleInput('\t');
 }
});
test('tools command opens a full-screen dedicated tool panel with descriptions', async () => {
 const h=harness(); await open(h,'tools');
 assert.equal(h.options.overlay,true);
 assert.equal(h.options.overlayOptions.anchor,'top-left');
 assert.ok(text(h).includes('Tools only'));
 assert.ok(text(h).includes('Available tools'));
 assert.ok(text(h).includes('Read files'));
 assert.ok(!text(h).includes('Custom'));
 await h.component.handleInput('\x1b[C');
 for(let i=0;i<100 && !text(h).includes('Parameters');i++) await h.component.handleInput('\x1b[B');
 assert.ok(text(h).includes('Parameters'));
});
const text = h => strip(h.component.render(100).join('\n'));
async function open(h,command='extensions') { await h.commands.get(command).handler('',h.ctx); }
async function focusSettings(h) {
 text(h);
 await h.component.handleInput('\x1b[C');
 await h.component.handleInput('\r');
 assert.ok(text(h).includes('Settings · editing'));
}
test('safe JSON patch preserves unrelated settings and refuses malformed JSON', () => {
 const path = join(home,'settings.json'); writeFileSync(path,JSON.stringify({unrelated:42,extensions:[]}));
 patchJson(path, data => ({...data,extensions:['-/tmp/web.ts']}));
 assert.deepEqual(JSON.parse(readFileSync(path,'utf8')), {unrelated:42,extensions:['-/tmp/web.ts']});
 writeFileSync(path,'broken');
 assert.throws(() => patchJson(path, () => ({})));
 assert.equal(readFileSync(path,'utf8'),'broken');
});
test('discovers entrypoints, not helper directories', () => {
 const dir = join(home,'discovery'); mkdirSync(dir); mkdirSync(join(dir,'nested')); mkdirSync(join(dir,'shared'));
 writeFileSync(join(dir,'one.ts'),''); writeFileSync(join(dir,'nested/index.ts'),''); writeFileSync(join(dir,'shared/helper.ts'),'');
 assert.equal(discover(dir).length,2);
});
test('registers /extensions and /tools and preserves the copy shortcut', () => {
 const h = harness(); assert.deepEqual([...h.commands.keys()],['extensions','tools']);
 assert.ok(h.shortcuts.has('ctrl+shift+x')); assert.ok(!h.shortcuts.has('ctrl+x'));
});
test('width and height use shared readability caps', async () => {
 const h = harness(); await open(h); assert.equal(h.options.overlayOptions.width,180);
 for (const width of [28,40,60,90,120,200]) {
  for (const line of h.component.render(width)) assert.ok(tui.visibleWidth(line) <= width);
 }
 for (const rows of [10,16,20,24,40,60,100]) {
  h.terminal.rows = rows;
  assert.ok(h.component.render(100).length === rows, `height ${rows}`);
 }
 assert.equal(h.component.render(100).length,100);
 assert.ok(!text(h).includes('builtin:read'));
});
test('Enter focuses details; arrows scroll without changing selection; Escape returns', async () => {
 const h = harness(); await open(h,'tools');
 const before = text(h); assert.ok(!before.includes('● Items')); assert.ok(!before.includes('● Details · selected'));
 await h.component.handleInput('\r'); const focused = text(h); assert.ok(focused.includes('● Details · selected'));
 await h.component.handleInput('\x1b[B');
 assert.notEqual(text(h),focused);
 assert.equal(h.toolCalls,0); assert.equal(h.editorChanges,0);
 await h.component.handleInput('\x1b[A'); assert.equal(text(h),focused);
 assert.ok(!text(h).includes('Details 1–'));
 await h.component.handleInput('\x1b'); assert.ok(!text(h).includes('● Details · selected')); assert.equal(h.closed,false);
 await h.component.handleInput('\x1b[B'); assert.ok(text(h).includes('Still callable'));
 await h.component.handleInput('\x1b'); assert.equal(h.closed,true);
});
test('Enter on an extension never launches or prepares a command', async () => {
 const h = harness(); await open(h);
 await h.component.handleInput('\r'); await h.component.handleInput('\r');
 assert.equal(h.editorChanges,0); assert.equal(h.closed,false);
 assert.ok(text(h).includes('/web'));
});
test('Space switches tools, but not while the agent is busy', async () => {
 const h = harness(); await open(h,'tools'); await h.component.handleInput(' ');
 assert.deepEqual(h.active,['search']);
 const running = harness({busy:true}); await open(running,'tools');
 await running.component.handleInput(' ');
 assert.equal(running.toolCalls,0); assert.ok(text(running).includes('finish'));
});
test('search sits top-right beside the title, with a separate row on narrow panels', async () => {
 for (const command of ['extensions','tools']) {
  const h=harness(); await open(h,command);
  const wide=strip(h.component.render(104).join('\n')).split('\n');
  // Wide layouts carry the title in the notched top-border tab; the search stays top-right below it.
  assert.match(wide[2],command==='extensions' ? /┤ Extensions ├/ : /┤ Tools ├/);
  assert.match(wide[3],/^│\s+\/ Search\s*│$/);
  assert.ok(wide[3].indexOf('/ Search')>70);
  const narrow=strip(h.component.render(40).join('\n')).split('\n');
  assert.ok(!narrow[3].includes('/ Search'));
  assert.ok(narrow.some((line,index)=>index>1 && line.includes('/ Search')));
  await h.component.handleInput('/');
  for(const char of 'search界'.repeat(12)) await h.component.handleInput(char);
  for(const width of [20,40,67,68,80,104,160]) {
   const lines=h.component.render(width);
   for(const line of lines) assert.ok(tui.visibleWidth(line)<=width);
   assert.ok(lines.length===h.terminal.rows);
  }
  await h.component.handleInput('\r');
  assert.match(strip(h.component.render(104)[3]),/Filter:/);
  await h.component.handleInput('\x7f');
  assert.match(strip(h.component.render(104)[3]),/\/ Search/);
 }
});
test('search and clear work', async () => {
 const h = harness(); await open(h); await h.component.handleInput('/');
 for (const char of 'zzznomatch') await h.component.handleInput(char);
 await h.component.handleInput('\r'); assert.ok(text(h).includes('No matches'));
 await h.component.handleInput('\x7f'); assert.ok(!text(h).includes('No matches'));
});
test('Space toggles loading directly in details, preserves settings and needs no confirmation', async () => {
 writeFileSync(join(home,'settings.json'),JSON.stringify({unrelated:42,extensions:[]}));
 const h = harness();
 h.ctx.ui.confirm = async () => { assert.fail('No confirmation dialog should open'); };
 await open(h); await h.component.handleInput('\x1b[C');
 assert.match(text(h),/\[ Enabled \]/);
 assert.match(text(h),/Space to disable/);
 await h.component.handleInput(' ');
 assert.deepEqual(JSON.parse(readFileSync(join(home,'settings.json'),'utf8')), {unrelated:42,extensions:['-/tmp/web.ts']});
 assert.match(text(h),/\[ Disabled on reload \]/);
 assert.match(text(h),/Space to enable/);
 assert.ok(!text(h).includes('Confirm change'));
 assert.ok(text(h).includes('/web')); // Details remain visible.
 await h.component.handleInput(' ');
 assert.deepEqual(JSON.parse(readFileSync(join(home,'settings.json'),'utf8')), {unrelated:42,extensions:['+/tmp/web.ts']});
 assert.match(text(h),/\[ Enabled on reload \]/);
 assert.equal(h.closed,false);
});
test('failed loading writes leave the status unchanged and the manager cannot disable itself', async () => {
 writeFileSync(join(home,'settings.json'),'broken');
 const h=harness(); await open(h); await h.component.handleInput(' ');
 assert.match(text(h),/Could not save/);
 assert.match(text(h),/\[ Enabled \]/);
 assert.equal(readFileSync(join(home,'settings.json'),'utf8'),'broken');
 writeFileSync(join(home,'settings.json'),JSON.stringify({extensions:[]}));
 const manager=harness({extensionPath:'/tmp/extensions-manager/index.ts'});
 await open(manager); await manager.component.handleInput(' ');
 assert.match(text(manager),/cannot disable itself/);
 assert.deepEqual(JSON.parse(readFileSync(join(home,'settings.json'),'utf8')).extensions,[]);
});
test('status toggle supports both themes and narrow details without a line cursor', async () => {
 for (const appearance of ['light','dark']) {
  const h = harness({appearance}); await open(h); await h.component.handleInput('\x1b[C');
  for (const width of [28,40,68,104]) {
   const lines=h.component.render(width);
   for (const line of lines) assert.ok(tui.visibleWidth(line)<=width);
   assert.match(strip(lines.join('\n')),/Enabled/);
   assert.ok(!strip(lines.join('\n')).includes('› [ Enabled ]'));
   assert.ok(!strip(lines.join('\n')).includes('Details 1–'));
  }
 }
});
test('light and dark themes work without a custom palette or promotional text', async () => {
 for (const appearance of ['light','dark']) {
  const h = harness({appearance}); await open(h);
  h.component.render(40); await h.component.handleInput('\r');
  assert.ok(strip(h.component.render(40).join('\n')).includes('Web'));
  await h.component.handleInput('\t'); await h.component.handleInput('\t');
  const output = text(h);
  assert.ok(!/atelier|clay|sage|Palette|make space|\bwarm\b/i.test(output));
  assert.ok(!output.includes('Extensions only'));
 }
});
test('inline editor stays open and Escape returns through settings and details', async () => {
 const h = harness({extensionPath:'/tmp/notify.ts'}); await open(h);
 await focusSettings(h);
 assert.ok(text(h).includes('Settings · editing'));
 await h.component.handleInput('\x1b'); assert.equal(h.closed,false);
 assert.ok(text(h).includes('● Details · selected'));
 await h.component.handleInput('\x1b'); assert.equal(h.closed,false);
 assert.ok(!text(h).includes('● Items'));
 assert.ok(!text(h).includes('● Details · selected'));
});
test('technical metadata is hidden until requested', async () => {
 const h = harness(); await open(h);
 assert.ok(!text(h).includes('/tmp/web.ts'));
 await h.component.handleInput('d');
 await h.component.handleInput('\x1b[C');
 for(let i=0;i<20 && !text(h).includes('/tmp/web.ts');i++) await h.component.handleInput('\x1b[B');
 assert.ok(text(h).includes('/tmp/web.ts'));
 await h.component.handleInput('d'); assert.ok(!text(h).includes('/tmp/web.ts'));
});
test('right focuses the pane, Enter edits settings, left returns to list', async () => {
 const h = harness({extensionPath:'/tmp/notify.ts'}); await open(h);
 const initial = text(h); assert.ok(!initial.includes('● Items')); assert.ok(!initial.includes('● Details · selected'));
 await h.component.handleInput('\x1b[C');
 const active = text(h); assert.ok(active.includes('● Details · selected'));
 assert.ok(!active.includes('Settings · editing'));
 assert.ok(text(h).includes('Enter edit settings'));
 assert.ok(!text(h).includes('› Settings  →'));
 await h.component.handleInput('\r'); assert.ok(text(h).includes('● Settings · editing'));
 await h.component.handleInput('\x1b'); assert.ok(text(h).includes('Settings  →'));
 await h.component.handleInput('\x1b[D'); assert.ok(!text(h).includes('● Details · selected'));
 assert.equal(h.closed,false);
});
test('conf panel preferences control tool persistence and initial output expansion', async () => {
 const settings={extensionPreferences:{'extensions-manager':{compact:true,rememberTools:true,expanded:true}}};
 const h=harness({settings}); await open(h,'tools');
 await h.component.handleInput(' ');
 assert.deepEqual(h.active,['search']);
 const next=harness({settings});
 next.handlers.session_start({},next.ctx);
 assert.deepEqual(next.active,['search']);
 assert.equal(next.ctx.ui.getToolsExpanded(),true);
});
test('Tab changes focus within tools, never switches to extensions or settings', async () => {
 const h = harness(); await open(h,'tools');
 for(let i=0;i<6;i++) {
  await h.component.handleInput('\t');
  assert.ok(text(h).includes('Tools only'));
  assert.ok(!text(h).includes('Custom'));
 }
 assert.equal(h.toolCalls,0);
});
test('readable sections pair settings with nearby values without losing content', async () => {
 for (const appearance of ['light','dark']) {
  const h = harness({appearance,extensionPath:'/tmp/session-time-limit.ts'});
  h.terminal.rows=60;
  await open(h);
  const output = text(h);
  assert.match(output,/Custom ─+/);
  assert.match(output,/\[ Enabled \]/);
  assert.match(output,/Loaded/);
  assert.match(output,/Settings  → ─+/);
  assert.match(output,/Commands ─+/);
  assert.match(output,/Time limit enabled {2,4}On/);
  assert.match(output,/Default minutes {2,8}5 min/);
  assert.ok(output.includes('Sets a per-prompt time limit.'));
  assert.ok(output.includes('/time-limit off removes the limit for this session.'));
  await focusSettings(h);
  assert.match(text(h),/› Time limit enabled {2,4}‹ On ›/);
 }
});
test('narrow details stack setting labels and values without clipping them', async () => {
 const h = harness({extensionPath:'/tmp/session-time-limit.ts'}); await open(h);
 h.terminal.rows = 45;
 await h.component.handleInput('\x1b[C');
 const output = strip(h.component.render(40).join('\n'));
 assert.match(output,/Time limit enabled/);
 assert.match(output,/Default minutes/);
 assert.match(output,/5 min/);
 for (const width of [20,28,40,60,68,80,104]) {
  for (const line of h.component.render(width)) assert.ok(tui.visibleWidth(line)<=width);
 }
});
if (process.env.EXTENSIONS_PREVIEW) {
 const h = harness({extensionPath:'/tmp/notify.ts'}); await open(h); h.terminal.rows=42;
 await focusSettings(h);
 writeFileSync('/tmp/extensions-preview.txt',strip(h.component.render(104).join('\n')));
}

test('Git Changes exposes a persistent inline/side-by-side layout setting', async () => {
 writeFileSync(join(home,'settings.json'),JSON.stringify({unrelated:42,extensionPreferences:{notify:{permission:false}}}));
 const h = harness({extensionPath:'/tmp/git-changes.ts'});
 await open(h); await focusSettings(h);
 assert.match(text(h),/Diff layout/);
 await h.component.handleInput('\x1b[C');
 let saved = JSON.parse(readFileSync(join(home,'settings.json'),'utf8'));
 assert.equal(saved.extensionPreferences['git-changes'].diffLayout,'side-by-side');
 assert.equal(saved.unrelated,42);assert.equal(saved.extensionPreferences.notify.permission,false);
 await h.component.handleInput('\x1b[C');
 saved = JSON.parse(readFileSync(join(home,'settings.json'),'utf8'));
 assert.equal(saved.extensionPreferences['git-changes'].diffLayout,'inline');
});
