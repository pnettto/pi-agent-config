import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const install = process.env.PI_TEST_INSTALL ?? join(homedir(), '.pi/agent/install');
const version = readFileSync(join(install, 'current-version'), 'utf8').trim();
const root = join(install, 'releases', version, 'node_modules');
const require = createRequire(`${root}/jiti/package.json`);
const { createJiti } = require('jiti');
const jiti = createJiti(import.meta.url, { moduleCache: false, interopDefault: false, alias: {
 '@earendil-works/pi-tui': `${root}/@earendil-works/pi-tui/dist/index.js`,
} });
const tui = await import(`${root}/@earendil-works/pi-tui/dist/index.js`);
const { getThemeByName } = await import(`${root}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const { createBrowserPanel, PANEL, panelOverlay } = await jiti.import('../shared/panel.ts');
const { default: toolCalls } = await jiti.import('../tool-calls.ts');
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');
const keys = { matches: (data, id) => tui.matchesKey(data, ({'tui.select.up':'up','tui.select.down':'down','tui.select.confirm':'enter','tui.select.cancel':'escape'})[id]) };
function browser(appearance = 'dark') {
 let closed = false;
 const terminal = { rows: 45 };
 const panel = createBrowserPanel({ terminal, requestRender() {} }, getThemeByName(appearance), keys, () => { closed = true; }, {
  title:'Example', group:'Items', items:()=>['alpha', 'beta 中文 🌿'], searchText:x=>x, label:x=>x,
  details:x=>[x, ...Array.from({length:100}, (_,i)=>`line ${i}`)],
 });
 return { panel, terminal, get closed() { return closed; } };
}
const text = h => strip(h.panel.render(104).join('\n'));
test('shared browser respects dimensions and both themes, including focused narrow details', () => {
 for (const appearance of ['light', 'dark']) {
  const h = browser(appearance);
  for (const rows of [8,12,20,45,80]) for (const width of [1,20,40,67,68,104,160]) {
   h.terminal.rows = rows;
   for (const focus of [false,true]) {
    if (focus) h.panel.handleInput('\x1b[C'); else h.panel.handleInput('\x1b[D');
    const lines = h.panel.render(width);
    assert.ok(lines.length <= Math.min(PANEL.maxRows, rows - 2));
    for (const line of lines) assert.ok(tui.visibleWidth(line) <= Math.min(PANEL.width, width));
   }
  }
 }
 assert.equal(panelOverlay().overlayOptions.anchor, 'center');
});
test('shared browser search, clear, pane focus, scrolling and Escape contract', () => {
 const h = browser();
 assert.match(strip(h.panel.render(104)[1]), /Example\s+\/ Search/);
 h.panel.handleInput('/'); for (const c of 'beta') h.panel.handleInput(c);
 h.panel.handleInput('\r'); assert.match(text(h), /1 \/ 1/);
 h.panel.handleInput('\x7f'); assert.match(text(h), /1 \/ 2/);
 h.panel.handleInput('\t'); const before = text(h);
 assert.match(before, /● Details/);
 h.panel.handleInput('\x1b[1;2B'); assert.notEqual(text(h), before);
 h.panel.handleInput('\x1b'); assert.equal(h.closed, false);
 h.panel.handleInput('\x1b'); assert.equal(h.closed, true);
});
test('tool-calls uses framework, keeps error filtering and filtered Markdown export', async () => {
 const cwd = mkdtempSync(join(tmpdir(), 'pi-panel-test-'));
 const commands = new Map(); let panel, options;
 toolCalls({registerCommand:(name,c)=>commands.set(name,c), getAllTools:()=>[{name:'read',description:'Read files.'}]});
 assert.ok(commands.has('tool-calls')); assert.ok(!commands.has('toolcalls'));
 const ctx = {mode:'tui',cwd, sessionManager:{getBranch:()=>[
  {type:'message',message:{role:'assistant',content:[{type:'toolCall',id:'ok',name:'read',arguments:{path:'good'}},{type:'toolCall',id:'bad',name:'read',arguments:{path:'bad'}}]}},
  {type:'message',message:{role:'toolResult',toolCallId:'bad',isError:true,content:[{type:'text',text:'failed'}]}},
 ]},ui:{notify(){},custom:async(factory,opts)=>{options=opts;panel=factory({terminal:{rows:45},requestRender(){}},getThemeByName('dark'),keys,()=>{});}}};
 await commands.get('tool-calls').handler('',ctx);
 assert.equal(options.overlayOptions.width,PANEL.width);
 panel.handleInput('e'); assert.match(strip(panel.render(104).join('\n')), /1 \/ 1/);
 panel.handleInput('x');
 const markdown = readFileSync(join(cwd,'toolcalls.md'),'utf8');
 assert.match(markdown,/Read files\./); assert.match(markdown,/failed/); assert.ok(!markdown.includes('"good"'));
});
test('shared width change affects browser and overlay defaults without consumer edits', async () => {
 const original = PANEL.width;
 try { PANEL.width = 90; assert.equal(panelOverlay().overlayOptions.width,90); assert.equal(tui.visibleWidth(browser().panel.render(160)[0]),90); }
 finally { PANEL.width = original; }
});
