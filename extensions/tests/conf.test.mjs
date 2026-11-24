import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { panelSource } from './inline-panel.mjs';
const install = process.env.PI_TEST_INSTALL ?? join(homedir(), '.pi/agent/install');
const root = process.env.PI_NODE_MODULES ? join(process.env.PI_NODE_MODULES, '@earendil-works') : join(install,'releases',readFileSync(join(install,'current-version'),'utf8').trim(),'node_modules/@earendil-works');
const agent = await import(pathToFileURL(join(root,'pi-coding-agent/dist/index.js')));
const tui = await import(pathToFileURL(join(root,'pi-tui/dist/index.js')));
const { visibleWidth } = tui;
const { getThemeByName } = await import(pathToFileURL(join(root,'pi-coding-agent/dist/modes/interactive/theme/theme.js')));
agent.initTheme('dark',false);
const strip = path => stripTypeScriptTypes(readFileSync(path,'utf8')).replace(/^import .*;\n/gm,'').replace(/export default function /g,'function ').replace(/export (function|const) /g,'$1 ');
const preferences = vm.runInNewContext(strip(new URL('../extensions-manager/settings.ts',import.meta.url))+'\n({globalSettings,extensionSettings,getSetting,setSetting});');
const source = strip(new URL('../conf.ts',import.meta.url));
const panelUI = vm.runInNewContext(panelSource()+'\n({PANEL,panelChrome,panelOverlay,panelScreen,renderSplit,splitHeading,splitItem,splitLayout,splitSection});', {...tui,process});
function setup(settings = {}, appearance = 'dark') {
 const home = mkdtempSync(join(tmpdir(),'pi-conf-test-'));
 const path = join(home,'settings.json');
 writeFileSync(path,JSON.stringify({unrelated:42,extensionPreferences:{notify:{permission:false}},...settings}));
 const errors = [], commands = new Map(); let closed = false;
 const exports = vm.runInNewContext(source+'\n({createConf,applyDelta,conf});',{
  ...agent,...preferences,...tui,...panelUI,join,getAgentDir:()=>home,
  patchJson:(path,update)=>writeFileSync(path,JSON.stringify(update(JSON.parse(readFileSync(path,'utf8'))))),
 });
 const pi = {getSettings:()=>JSON.parse(readFileSync(path,'utf8')),registerCommand:(name,command)=>commands.set(name,command)};
 const ctx = {mode:'tui',modelRegistry:{getAvailable:()=>[]},ui:{theme:getThemeByName(appearance),getAllThemes:()=>[{name:'dark'},{name:'light'}],notify:(...args)=>errors.push(args)}};
 exports.conf(pi);
 const terminal = {rows:45};
 const component = exports.createConf(pi,ctx,()=>{closed=true;},terminal);
 return {terminal,component,list:component.selector.getSettingsList(),read:()=>JSON.parse(readFileSync(path,'utf8')),errors,commands,ctx,get closed(){return closed;},...exports};
}
test('real Pi loader imports conf and manager before runtime initialization',async()=>{
 const { loadExtensions } = await import(pathToFileURL(join(root,'pi-coding-agent/dist/core/extensions/loader.js')));
 const paths = ['../conf.ts','../extensions-manager/index.ts'].map(p=>new URL(p,import.meta.url).pathname);
 const loaded = await loadExtensions(paths,process.cwd());
 assert.deepEqual(loaded.errors,[]);
 assert.equal(loaded.extensions.length,2);
 assert.ok(loaded.extensions[0].commands.has('conf'));
 assert.ok(loaded.extensions[1].commands.has('extensions'));
 assert.ok(loaded.extensions[1].commands.has('tools'));
});
test('configuration shares top-right search and Tab/Escape focus behavior',()=>{
 const h=setup();
 const top=h.component.render(104).map(l=>l.replace(/\x1b\[[0-9;]*m/g,''));
 assert.match(top[0],/┤ SETTING · /); assert.match(top[1],/^│ Configuration\s+\/ search │/);
 h.component.handleInput('\t'); assert.match(text(h),/● SETTING/);
 h.component.handleInput('\x1b'); assert.equal(h.closed,false);
 h.component.handleInput('\x1b'); assert.equal(h.closed,true);
});
test('native rows, submenus and extra settings are all available',()=>{
 const h=setup();
 const ids=new Set(h.list.items.map(i=>i.id));
 for(const id of ['autocompact','steering-mode','follow-up-mode','transport','share-destination','http-idle-timeout','theme','model-thinking','warnings','tui-mode','terminal-progress','conf:extensionPreferences.prose-width.columns','conf:retry.enabled','conf:extensionPreferences.extensions-manager.compact','conf:extensionPreferences.extensions-manager.rememberTools','conf:extensionPreferences.extensions-manager.expanded']) assert.ok(ids.has(id),id);
 assert.ok(h.list.items.length>45);
 for(const item of h.list.items) assert.notEqual(item.currentValue,undefined,item.id);
 assert.ok(h.list.items.find(i=>i.id==='theme').submenu);
});
test('every native simple setting saves without missing callback errors',()=>{
 const h=setup();
 for(const item of h.list.items.filter(i=>i.values && !i.id.startsWith('conf:'))) {
  const value=item.values.find(v=>v!==item.currentValue) ?? item.values[0];
  h.list.onChange(item.id,value);
 }
 assert.deepEqual(h.errors,[]);
 assert.equal(h.read().unrelated,42);
 assert.equal(h.read().extensionPreferences.notify.permission,false);
 assert.equal(typeof h.read().compaction.enabled,'boolean');
 assert.equal(typeof h.read().quietStartup,'boolean');
});
test('prose width and preferences save shared keys, preserving unrelated values',()=>{
 const h=setup();
 h.list.onChange('conf:extensionPreferences.prose-width.columns','120');
 h.list.onChange('conf:extensionPreferences.notify.completion','false');
 assert.equal(h.read().extensionPreferences['prose-width'].columns,120);
 assert.equal(h.read().extensionPreferences.notify.completion,false);
 assert.equal(h.read().extensionPreferences.notify.permission,false);
 assert.equal(h.read().unrelated,42);
});
test('native warning submenu edits and closes without losing preferences',()=>{
 const h=setup();
 filter(h,'Warnings');
 h.component.handleInput(' '); // Open native warning submenu.
 h.component.handleInput(' '); // Change its first setting.
 h.component.handleInput('\x1b');
 assert.equal(h.closed,false);
 assert.equal(h.read().warnings.anthropicExtraUsage,false);
});
function filter(h,text) {
 h.component.handleInput('/');
 for(const c of text) h.component.handleInput(c);
 h.component.handleInput('\r');
}
const text = h => h.component.render(104).join('\n').replace(/\x1b\[[0-9;]*m/g,'');
test('search finds prose width with its description and cycles the value',()=>{
 const h=setup(); filter(h,'prose width');
 assert.match(text(h),/Prose width/);
 assert.match(text(h),/Maximum displayed columns/);
 h.component.handleInput(' ');
 assert.equal(h.read().extensionPreferences['prose-width'].columns,100);
 assert.match(text(h),/Current value: 100/);
});
test('details focus and Escape return to list before closing',()=>{
 const h=setup(); filter(h,'prose width');
 h.component.handleInput('\x1b[C'); assert.match(text(h),/● SETTING/);
 h.component.handleInput('\r'); assert.equal(h.read().extensionPreferences['prose-width'].columns,100);
 h.component.handleInput('\x1b'); assert.equal(h.closed,false);
 h.component.handleInput('\x1b'); assert.equal(h.closed,true);
});
test('command opens a centered responsive overlay',async()=>{
 const h=setup(); let options;
 h.ctx.ui.custom=async(_factory,opts)=>{options=opts;};
 await h.commands.get('conf').handler('',h.ctx);
 assert.equal(options.overlay,true);
 assert.equal(options.overlayOptions.anchor,'top-left');
 assert.equal(options.overlayOptions.width,180);
});
test('extensions-style frame fits narrow widths; Escape closes',()=>{
 const h=setup();
 for(const width of [25,40,80,120]) for(const line of h.component.render(width)) assert.ok(visibleWidth(line)<=width);
 h.component.handleInput('\x1b'); assert.equal(h.closed,true);
 assert.ok(h.commands.has('conf')); assert.ok(!h.commands.has('settings'));
});
test('light/dark themes, descriptions and panel dimensions survive resizing',()=>{
 for(const appearance of ['light','dark']) {
  const h=setup({},appearance);
  for(const rows of [12,20,45,80]) {
   h.terminal.rows=rows;
   for(const width of [25,40,68,104,160]) {
    const lines=h.component.render(width);
    assert.ok(lines.length<=rows);
    for(const line of lines) assert.ok(visibleWidth(line)<=Math.min(180,width));
   }
  }
  assert.match(text(h),/Automatically compact context/);
  filter(h,'prose width');
  h.component.render(40); h.component.handleInput('\x1b[C');
  assert.match(h.component.render(40).join('\n').replace(/\x1b\[[0-9;]*m/g,''),/Maximum displayed columns/);
 }
});
test('delta preserves literal model IDs and deletes only removed override',()=>{
 const h=setup();
 const target={models:{'provider/model.v1':'high',other:'low'}};
 h.applyDelta(target,{models:{'provider/model.v1':'high'}},{});
 assert.equal(target.models.other,'low'); assert.equal(target.models['provider/model.v1'],undefined);
});
