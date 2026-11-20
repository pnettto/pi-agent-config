import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const install = process.env.PI_TEST_INSTALL ?? join(homedir(), '.pi/agent/install');
const root = process.env.PI_NODE_MODULES ?? join(install, 'releases', readFileSync(join(install, 'current-version'), 'utf8').trim(), 'node_modules');
const require = createRequire(`${root}/jiti/package.json`);
const { createJiti } = require('jiti');
const jiti = createJiti(import.meta.url, { moduleCache: false, interopDefault: false, alias: {
 '@earendil-works/pi-tui': `${root}/@earendil-works/pi-tui/dist/index.js`,
 '@earendil-works/pi-coding-agent': `${root}/@earendil-works/pi-coding-agent/dist/index.js`,
 'typebox': `${root}/typebox/build/index.mjs`,
} });
const tui = await import(`${root}/@earendil-works/pi-tui/dist/index.js`);
const { getThemeByName } = await import(`${root}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const { createBrowserPanel, PANEL, panelOverlay, panelViewport } = await jiti.import('../shared/panel.ts');
const { default: toolCalls } = await jiti.import('../tool-calls.ts');
const { registerModelPicker } = await jiti.import('../models.ts');
const { default: questionnaire } = await jiti.import('../questionnaire.ts');
const { default: btw } = await jiti.import('../btw.ts');
const { initTheme } = await import(`${root}/@earendil-works/pi-coding-agent/dist/index.js`);
initTheme('dark',false);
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
function modelPicker({ scoped = true, authorized = true, empty = false } = {}) {
 const cwd = mkdtempSync(join(tmpdir(), 'pi-model-test-'));
 const settingsPath = join(cwd, 'settings.json');
 const model = (id, provider = 'anthropic') => ({
  id, provider, name: id.toUpperCase(), cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 100000, maxTokens: 10000, input: ['text'], reasoning: true,
 });
 const fast = model('gpt-6.2-sol', 'openai'), active = model('claude-opus-5-5');
 const old = model('gpt-4', 'openai'), deepseek = model('deepseek-v4-pro', 'deepseek');
 const calls = [], notices = [], commands = new Map(), events = new Map();
 let panel, options, level = 'low';
 registerModelPicker({
  registerCommand: (name, command) => commands.set(name, command),
  on: (name, handler) => events.set(name, handler),
  async setModel(value) { calls.push(['model', value.id]); return authorized; },
  setThinkingLevel(value) { level = value; calls.push(['thinking', value]); },
  getThinkingLevel: () => level,
 }, settingsPath);
 assert.deepEqual([...commands.keys()], ['m']);
 const ctx = {
  mode: 'tui', model: active, thinkingLevel: 'low',
  scopedModels: scoped ? [{ model: fast, thinkingLevel: 'high' }, { model: active }] : [],
  modelRegistry: { getAvailable: () => empty ? [] : [active, fast, old, deepseek] },
  ui: {
   notify: (...args) => notices.push(args),
   custom: (factory, opts) => new Promise(resolve => {
    options = opts;
    panel = factory({ terminal: { rows: 45 }, requestRender() {} }, getThemeByName('dark'), keys, resolve);
   }),
  },
 };
 return {
  open: (args = '') => commands.get('m').handler(args, ctx), events, ctx, old, calls, notices,
  get panel() { return panel; }, get options() { return options; },
  readSettings: () => existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : {},
  writeSettings: data => writeFileSync(settingsPath, JSON.stringify(data)),
 };
}
test('/m selects the active model initially and saves a scoped model with pinned thinking', async () => {
 const h = modelPicker();
 const result = h.open();
 assert.equal(h.options.overlayOptions.anchor, 'center');
 assert.match(text(h), /2 \/ 2 · 2 In Focus · Session scope/);
 assert.match(text(h), /Active · thinking: low/);
 assert.doesNotMatch(text(h), /deepseek/);
 h.panel.handleInput('/');
 for (const c of 'openai/gpt-6.2-sol') h.panel.handleInput(c);
 h.panel.handleInput('\r');
 assert.match(text(h), /1 \/ 1/);
 assert.match(text(h), /Scoped thinking level: high/);
 assert.deepEqual(h.calls, []);
 h.panel.handleInput('\t');
 assert.match(strip(h.panel.render(50).join('\n')), /Context window: 100,000 tokens/);
 h.panel.handleInput('\r');
 await result;
 assert.deepEqual(h.calls, [['model', 'gpt-6.2-sol'], ['thinking', 'high']]);
 assert.deepEqual(h.readSettings(), {
  defaultProvider: 'openai', defaultModel: 'gpt-6.2-sol', defaultThinkingLevel: 'high',
 });
});
test('/m groups all available models and pins or unpins in place without changing the active model', async () => {
 const h = modelPicker({ scoped: false });
 h.writeSettings({ extensionPreferences: { unrelated: { keep: true } } });
 const sections = () => text(h).split('\n')
  .map(line => line.split('│')[1]?.trim() ?? '')
  .filter(line => /──|claude-opus|gpt-6\.2|gpt-4 |deepseek-v4/.test(line))
  .map(line => line.replace(/ [─]+$/, '').replace(/^[›● ]+/, '').split(' · ')[0]);
 let result = h.open();
 assert.deepEqual(sections(), [
  'In Focus', 'claude-opus-5-5', 'gpt-6.2-sol', 'deepseek-v4-pro',
  'Other models', 'gpt-4',
 ]);
 assert.match(text(h), /1 \/ 4 · 3 In Focus/);
 assert.match(strip(h.panel.render(104).join('\n')), /Enter select · → details · Tab focus · \/ search · f pin\/unpin · Esc close/);
 for (let i = 0; i < 3; i++) h.panel.handleInput('\x1b[B');
 h.panel.handleInput('f');
 assert.match(text(h), /3 \/ 4 · 4 In Focus/);
 assert.match(text(h), /openai\/gpt-4/); // selection follows its row when it moves
 assert.doesNotMatch(text(h), /Other models/);
 h.panel.handleInput('/');
 for (const c of 'claude-opus') h.panel.handleInput(c);
 h.panel.handleInput('\r');
 h.panel.handleInput('f');
 assert.match(text(h), /1 \/ 1 · 3 In Focus/);
 assert.match(text(h), /Other models · f to pin/);
 h.panel.handleInput('\x1b');
 await result;
 assert.deepEqual(h.readSettings().extensionPreferences, {
  unrelated: { keep: true }, models: { visibility: { 'openai/gpt-4': true, 'anthropic/claude-opus-5-5': false } },
 });
 result = h.open();
 assert.deepEqual(sections(), [
  'In Focus', 'gpt-6.2-sol', 'gpt-4', 'deepseek-v4-pro',
  'Other models', 'claude-opus-5-5',
 ]);
 h.panel.handleInput('\x1b');
 await result;
 assert.deepEqual(h.calls, []);
});
test('/m handles empty searches and cancels without changes', async () => {
 const h = modelPicker({ scoped: false });
 const result = h.open();
 h.panel.handleInput('/');
 h.panel.handleInput('z');
 h.panel.handleInput('\r');
 h.panel.handleInput('\r');
 assert.match(text(h), /No matches/);
 h.panel.handleInput('\x1b');
 await result;
 assert.deepEqual(h.readSettings(), {});
 const empty = modelPicker({ scoped: false, empty: true });
 await empty.open();
 assert.equal(empty.panel, undefined);
 assert.match(empty.notices[0][0], /No models available/);
});
test('/m does not change effort or defaults if model authentication fails', async () => {
 const h = modelPicker({ authorized: false });
 const result = h.open();
 h.panel.handleInput('\x1b[A');
 h.panel.handleInput('\r');
 await result;
 assert.deepEqual(h.calls, [['model', 'gpt-6.2-sol']]);
 assert.deepEqual(h.notices, [['No authentication configured for openai', 'error']]);
 assert.deepEqual(h.readSettings(), {});
});
test('native TUI model and thinking changes save the active pair without touching other settings', async () => {
 const h = modelPicker();
 const key = 'anthropic/claude-opus-5-5';
 h.writeSettings({ modelThinkingLevels: { [key]: 'high', 'openai/gpt-4': 'off' }, unrelated: true });
 await h.events.get('model_select')({ model: h.ctx.model }, h.ctx);
 await h.events.get('thinking_level_select')({ level: 'medium' }, h.ctx);
 await h.events.get('model_select')({ model: h.old }, { ...h.ctx, mode: 'rpc' });
 assert.deepEqual(h.readSettings(), {
  defaultProvider: 'anthropic', defaultModel: 'claude-opus-5-5', defaultThinkingLevel: 'medium',
  modelThinkingLevels: { [key]: 'medium', 'openai/gpt-4': 'off' }, unrelated: true,
 });
});
test('shared width change affects browser and overlay defaults without consumer edits', async () => {
 const original = PANEL.width;
 try { PANEL.width = 90; assert.equal(panelOverlay().overlayOptions.width,90); assert.equal(tui.visibleWidth(browser().panel.render(160)[0]),90); }
 finally { PANEL.width = original; }
});
test('panel geometry reserves the live Pi input dock, balanced gaps and updates after resize',()=>{
 let editorRows=3;
 const child=n=>({render:()=>Array(n).fill('')});
 const host={terminal:{rows:40,columns:160},children:[child(100),child(0),child(1),child(1),{render:()=>Array(editorRows).fill('')},child(0),child(2)]};
 const opts=panelOverlay(()=>host).overlayOptions;
 assert.equal(opts.width,144);
 assert.equal(opts.margin.bottom,9); // seven dock rows + two-row gap
 assert.equal(opts.margin.top,2);
 assert.equal(opts.maxHeight,29);
 editorRows=8; assert.equal(opts.margin.bottom,14); assert.equal(opts.maxHeight,24);
 host.terminal.rows=60;assert.equal(opts.maxHeight,43);
 const v=panelViewport(host);
 const panelBottom=v.top+v.height;
 assert.ok(host.terminal.rows-12-panelBottom>=2);
});
function form(questions, appearance = 'dark') {
 let tool, panel, options;
 questionnaire({registerTool:t=>{tool=t;}});
 const terminal = {rows:20,columns:104};
 const result = tool.execute('q',{questions},undefined,undefined,{mode:'tui',ui:{custom:(factory,opts)=>{
  options=opts;
  return new Promise(resolve=>{panel=factory({terminal,requestRender(){}},getThemeByName(appearance),keys,resolve);});
 }}});
 return {result,terminal,get panel(){return panel;},get options(){return options;}};
}
const question = (id='one') => ({id,prompt:'Choose an option 中文 🌿',options:[{value:'a',label:'Alpha'},{value:'b',label:'Beta'}]});
test('questionnaire is centered, submits selection, and handles nested Escape and custom answers',async()=>{
 const h=form([question()]); assert.equal(h.options.overlayOptions.anchor,'center');
 h.panel.handleInput('\x1b[B'); h.panel.handleInput('\r');
 assert.equal((await h.result).details.answers[0].value,'b');
 const custom=form([question()]);
 custom.panel.focused=true; custom.panel.handleInput('\x1b[B'); custom.panel.handleInput('\x1b[B'); custom.panel.handleInput('\r');
 custom.panel.handleInput('\x1b'); // back to options, not cancel
 custom.panel.handleInput('\r');
 for(const c of 'My answer') custom.panel.handleInput(c);
 custom.panel.handleInput('\r');
 assert.equal((await custom.result).details.answers[0].value,'My answer');
 const cancel=form([question()]); cancel.panel.handleInput('\x1b'); assert.equal((await cancel.result).details.cancelled,true);
});
test('questionnaire multi-question completion, resize and long-option scrolling',async()=>{
 const h=form([question('one'),question('two')]);
 h.panel.handleInput('\r'); h.panel.handleInput('\r');
 assert.match(strip(h.panel.render(104).join('\n')),/Ready to submit/);
 h.panel.handleInput('\r'); assert.equal((await h.result).details.answers.length,2);
 for(const appearance of ['light','dark']) {
  const long=form([{...question(),options:Array.from({length:50},(_,i)=>({value:String(i),label:`Option ${i} 中文 🌿`}))}],appearance);
  for(let i=0;i<49;i++) long.panel.handleInput('\x1b[B');
  for(const rows of [10,20,60]) for(const width of [1,24,40,104,160]) {
   long.terminal.rows=rows;
   const lines=long.panel.render(width);
   assert.ok(lines.length<=Math.min(55,rows-2));
   for(const line of lines) assert.ok(tui.visibleWidth(line)<=Math.min(PANEL.width,width));
  }
  assert.match(strip(long.panel.render(104).join('\n')),/Option 49/);
  long.panel.handleInput('\r'); assert.equal((await long.result).details.answers[0].value,'49');
 }
});
test('BTW shares chrome, follows streaming, supports follow-ups and aborts on close without session writes',async()=>{
 let command,panel,options,signal; const requests=[];
 btw({registerCommand:(_name,c)=>{command=c;}});
 const terminal={rows:30,columns:104};
 const ctx={mode:'tui',cwd:'/tmp',model:{provider:'test',id:'model'},sessionManager:{buildSessionProjection:()=>({messages:[]})},
  modelRegistry:{streamSimple:(_model,history,opts)=>{
   signal=opts.signal; requests.push([...history.messages]);
   const stream=(async function*(){yield {type:'text_delta',delta:'Side answer 中文 🌿\n'.repeat(60)};})();
   stream.result=async()=>({role:'assistant',content:[{type:'text',text:'Answer'}],stopReason:'stop'});return stream;
  }},ui:{custom:async(factory,opts)=>{options=opts;panel=factory({terminal,requestRender(){}},getThemeByName('dark'),keys,()=>{});},notify(){}}};
 await command.handler('First question',ctx); await new Promise(resolve=>setImmediate(resolve));
 assert.equal(options.overlayOptions.width,93); assert.equal(panel.busy,false);
 for(const rows of [10,30,80]) for(const width of [1,24,40,104,160]) {
  terminal.rows=rows;const lines=panel.render(width);
  assert.ok(lines.length<=Math.min(55,rows-2));
  for(const line of lines) assert.ok(tui.visibleWidth(line)<=Math.min(PANEL.width,width));
 }
 for(const c of 'Follow up') panel.handleInput(c);panel.handleInput('\r');
 await new Promise(resolve=>setImmediate(resolve));assert.equal(requests.length,2);
 assert.equal(requests[1].at(-1).content[0].text,'Follow up');
 panel.handleInput('\x1b');assert.equal(signal.aborted,true);
 // No-argument /btw opens immediately; no inline dialog or request until Enter.
 requests.length=0;let snapshots=0;
 ctx.ui.input=()=>assert.fail('The initial question belongs in the panel');
 ctx.sessionManager.buildSessionProjection=()=>{snapshots++;return {messages:[]};};
 await command.handler('   ',ctx);
 assert.equal(requests.length,0);assert.equal(snapshots,0);assert.equal(panel.busy,false);
 assert.match(strip(panel.render(120).join('\n')),/Ask a side question/);
 panel.handleInput('\r');assert.equal(requests.length,0);
 for(const c of 'First panel question')panel.handleInput(c);panel.handleInput('\r');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests.length,1);assert.equal(snapshots,1);
 assert.match(requests[0][0].content[0].text,/<side_question>\nFirst panel question\n<\/side_question>/);
 panel.handleInput('\x1b');assert.equal(signal.aborted,true);
});
test('real Pi fullscreen renderer keeps overlays clear of its live editor through input growth and resize',async t=>{
 const {createChatViewport}=await import(`${root}/@earendil-works/pi-coding-agent/dist/modes/interactive/chat-viewport.js`);
 const {createInteractiveTuiReference}=await import(`${root}/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js`);
 const terminal={rows:40,columns:160,kittyProtocolActive:false,start(){},stop(){},write(){},hideCursor(){},showCursor(){},moveBy(){},clearLine(){},clearFromCursor(){},clearScreen(){}};
 const renderer=new tui.TuiAltScreen(terminal,false);
 t.after(()=>renderer.stop());
 const host=createInteractiveTuiReference(()=>renderer);
 const theme=getThemeByName('dark');
 const editor=new tui.Editor(host,{borderColor:s=>s,selectList:{selectedPrefix:s=>s,selectedText:s=>s,description:s=>s,scrollInfo:s=>s,noMatch:s=>s}});
 const container=(component)=>{const c=new tui.Container();if(component)c.addChild(component);return c;};
 const document=container(new tui.Text('Short transcript',0,0));
 const pendingMessages=container(),status=container(),widgetsAbove=container(),editorContainer=container(editor),widgetsBelow=container(),footer=container(new tui.Text('Pi footer',0,0));
 const components=[document,pendingMessages,status,widgetsAbove,editorContainer,widgetsBelow,footer];
 for(const c of components)renderer.addChild(c);
 renderer.setLayoutRoot(createChatViewport({document,pendingMessages,status,widgetsAbove,editor:editorContainer,widgetsBelow,footer}).root);
 const panel=createBrowserPanel(host,theme,keys,()=>{},{title:'Placement test',group:'Items',items:()=>['One'],label:x=>x,searchText:x=>x,details:x=>[x]});
 let overlay=renderer.showOverlay(panel,panelOverlay(()=>host).overlayOptions);
 renderer.start();
 const sizes=[[40,160,'PI_INPUT'],[40,160,'PI_INPUT\nsecond\nthird\nfourth'],[24,90,'PI_INPUT\nsecond'],[65,180,'PI_INPUT'],[30,120,'PI_INPUT '+'wrap '.repeat(60)]];
 const checkPlacement=()=>{
  const {rows,columns}=terminal;
  renderer.renderNow();
  const bounds=overlay.getBounds();assert.ok(bounds);
  const screen=renderer.getScreenLines().map(strip);
  const inputRow=screen.findIndex(line=>line.includes('PI_INPUT'));
  assert.ok(inputRow>=0,'Pi input remains visible');
  const dockHeight=components.slice(1).reduce((sum,c)=>sum+c.render(columns).length,0);
  const dockTop=rows-dockHeight;
  const topGap=bounds.row;
  const bottomGap=dockTop-bounds.row-bounds.height;
  assert.ok(bottomGap>=PANEL.gap,`gap before input dock: ${bottomGap}`);
  assert.ok(Math.abs(topGap-bottomGap)<=1,`balanced gaps: ${topGap}/${bottomGap}`);
  assert.equal(bounds.width,Math.min(PANEL.width,Math.floor(columns*.9),columns-2));
  assert.equal(bounds.height,Math.max(1,Math.min(PANEL.maxRows,Math.floor((rows-dockHeight)*.9),rows-dockHeight-2*PANEL.gap)));
  return {bounds,screen};
 };
 for(const [rows,columns,text] of sizes){
  terminal.rows=rows;terminal.columns=columns;editor.setText(text);checkPlacement();
 }
 overlay.hide();
 let tool;
 questionnaire({registerTool:value=>{tool=value;}});
 const result=tool.execute('placement',{questions:[question()]},undefined,undefined,{mode:'tui',ui:{custom:(factory,options)=>new Promise(resolve=>{
  const form=factory(host,theme,keys,resolve);
  overlay=renderer.showOverlay(form,options.overlayOptions);
 })}});
 for(const [rows,columns,text] of sizes){
  terminal.rows=rows;terminal.columns=columns;editor.setText(text);
  const {bounds,screen}=checkPlacement();
  assert.ok(screen.slice(bounds.row,bounds.row+bounds.height).some(line=>line.includes('answered')),'questionnaire progress footer stays pinned');
 }
 renderer.getFocusedComponent().handleInput('\x1b');await result;
});


test('all shared overlays allocate 90% width and height once, cap readability, and recompute live geometry', () => {
 let dock = 7;
 const child = render => ({render});
 const host = {terminal:{columns:100,rows:40},children:[child(()=>[]),child(()=>Array(dock).fill('')), ...Array.from({length:5},()=>child(()=>[]))]};
 const options = panelOverlay(()=>host).overlayOptions;
 assert.equal(options.width,90);
 assert.equal(options.maxHeight,29); // 90% of 33 usable rows, bounded by two-row gaps
 host.terminal.columns=180;host.terminal.rows=100;
 assert.equal(options.width,162);assert.equal(options.maxHeight,55);
 host.terminal.columns=120;host.terminal.rows=40;dock=17;
 assert.equal(options.width,108);assert.equal(options.maxHeight,19);
 assert.equal(options.margin.bottom,19);
 for(const columns of [1,8,40,90,120,180,300]) for(const rows of [1,8,20,40,100,200]) {
  host.terminal.columns=columns;host.terminal.rows=rows;
  const view=panelViewport(host);
  assert.equal(view.width,Math.max(1,Math.min(180,Math.floor(columns*.9),columns-2)));
  assert.equal(view.height,Math.max(1,Math.min(55,Math.floor(Math.max(0,rows-dock)*.9),rows-dock-4)));
 }
 const h=browser();h.terminal.columns=100;
 // A width already allocated by the overlay must not be reduced by another 10%.
 assert.equal(tui.visibleWidth(h.panel.render(panelOverlay(()=>({terminal:h.terminal})).overlayOptions.width)[0]),90);
});
