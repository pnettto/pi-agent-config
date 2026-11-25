import assert from 'node:assert/strict';
import test from 'node:test';
import { jiti, keys, getThemeByName, tui, strip } from './visual-fixtures.mjs';
const { showWebPanel } = await jiti.import('../gondolin/web-panel.ts');
const { registerWebCommand } = await jiti.import('../gondolin/apps.ts');
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(appearance = 'dark', initiallyRunning = true) {
 let records = [3000, 5173].map(guestPort => ({vmId: 'vm-panel', exposed: true, guestPort, url: `http://127.0.0.1:${guestPort + 10000}`, ready: true, guestStatus: 200, hostStatus: 200, checkedAt: '2026-01-01T00:00:00Z'}));
 let component, finish, running = initiallyRunning, checks = 0;
 const opened = [], statuses = [], closed = [], exposed = [], killed = [];
 let killError, killWait;
 const host = {terminal: {rows: 32, columns: 120}, requestRender() {}};
 const apps = {
  status: () => ({apps: records}),
  check: async (signal, port) => { signal?.throwIfAborted(); checks++; return port === undefined ? {apps: records} : records.find(a => a.guestPort === port); },
  close: async port => {closed.push(port); const app = records.find(a => a.guestPort === port); app.exposed = app.ready = false;},
  expose: async (port, path, wait, signal) => {signal?.throwIfAborted(); exposed.push({port, path}); let app = records.find(a => a.guestPort === port); if (!app) {app = {guestPort: port, vmId: 'vm-panel', url: `http://127.0.0.1:${port + 10000}`}; records.push(app);} app.exposed = app.ready = true; app.stopped = false;},
  kill: async (port, signal) => {signal?.throwIfAborted(); if (killWait) await killWait; const app = records.find(a => a.guestPort === port); app.exposed = app.ready = false; if (killError) throw new Error(killError); killed.push(port); records = records.filter(a => a.guestPort !== port);},
  closeAll: async () => {closed.push('all'); for (const app of records) app.exposed = app.ready = false;},
  footerStatus: () => `${records.length} apps`,
 };
 const pi = {exec: async (command, args) => {opened.push({command, args}); return {code: 0};}};
 const ctx = {mode: 'tui', hasUI: true, ui: {
  setStatus: (_key, value) => statuses.push(value),
  confirm: () => {throw new Error('Nested confirmation must not be used inside the overlay');},
  input: () => {throw new Error('Nested input must not be used inside the overlay');},
  custom: (factory, options) => {
   assert.equal(options.overlay, true);
   return new Promise(resolve => {finish = resolve; component = factory(host, getThemeByName(appearance), keys, resolve);});
  },
 }};
 const getApps = () => running ? apps : undefined;
 return {pi, ctx, getApps, host, opened, statuses, closed, exposed, killed, setKillError: value => {killError = value;}, setKillWait: value => {killWait = value;}, get component() {return component;}, get checks() {return checks;},
  text: () => strip(component.render(host.terminal.columns).join('\n')),
  finish: () => {component.dispose(); finish();}, setRunning: () => {running = true;}, unhealthy: () => {records[0].ready = false;}};
}

test('web panel uses shared split layout, theme, resize, search and per-app actions', async () => {
 for (const appearance of ['dark', 'light']) {
  const h = fixture(appearance);
  const pending = showWebPanel(h.pi, h.ctx, h.getApps);
  await tick();
  assert.match(h.text(), /Web apps/);
  assert.match(h.text(), /DETAILS · Guest 3000/);
  assert.match(h.text(), /http:\/\/127.0.0.1:13000/);
  for (const width of [1, 40, 67, 120, 200]) {
   h.host.terminal.columns = width;
   const lines = h.component.render(width);
   assert.equal(lines.length, h.host.terminal.rows);
   assert.ok(lines.every(line => tui.visibleWidth(line) <= width));
  }
  h.host.terminal.columns = 120;
  h.component.handleInput('/'); for (const c of '5173') h.component.handleInput(c); h.component.handleInput('\r');
  assert.match(h.text(), /DETAILS · Guest 5173/);
  h.component.handleInput('o'); await tick(); await tick();
  assert.equal(h.opened[0].args[0], 'http://127.0.0.1:15173');
  h.component.handleInput('c'); await tick(); await tick();
  assert.deepEqual(h.closed, [5173]);
  h.component.handleInput('\x7f');
  assert.match(h.text(), /Guest 3000/);
  h.unhealthy(); h.component.handleInput('r'); await tick(); await tick();
  assert.match(h.text(), /Unreachable or unhealthy/);
  h.component.handleInput('o'); await tick(); await tick();
  assert.equal(h.opened.length, 1, 'unhealthy app must not open');
  assert.match(h.text(), /App is not ready/);
  h.component.handleInput('a'); await tick(); await tick();
  assert.deepEqual(h.closed, [5173, 'all']);
  assert.match(h.text(), /0 exposed/);
  assert.match(h.text(), /closed/);
  h.finish(); await pending;
 }
});

test('/web and /web list open the panel without starting a VM; refresh can discover later exposures', async () => {
 for (const args of ['', 'list']) {
  const h = fixture('dark', false);
  let command;
  registerWebCommand({registerCommand: (_name, value) => {command = value;}}, h.getApps);
  const pending = command.handler(args, h.ctx);
  await tick(); await tick();
  assert.match(h.text(), /Gondolin is not running/);
  assert.equal(h.checks, 0);
  h.setRunning(); h.component.handleInput('r'); await tick(); await tick();
  assert.match(h.text(), /Guest 3000/);
  h.finish(); await pending;
 }
});


test('panel can re-expose a closed app and confirm or cancel guest kill', async () => {
 const h = fixture();
 const pending = showWebPanel(h.pi, h.ctx, h.getApps); await tick();
 h.component.handleInput('c'); await tick(); await tick();
 assert.match(h.text(), /Guest 3000 · closed/);
 h.component.handleInput('o'); await tick(); await tick();
 assert.match(h.text(), /press e to re-expose/);
 assert.equal(h.opened.length, 0);
 h.component.handleInput('e'); await tick(); await tick();
 assert.deepEqual(h.exposed, [{port: 3000, path: undefined}]);
 h.component.handleInput('o'); await tick(); await tick();
 assert.equal(h.opened[0].args[0], 'http://127.0.0.1:13000');
 h.component.handleInput('x');
 assert.match(h.text(), /Confirm guest kill/);
 assert.match(h.text(), /port 3000/);
 h.component.handleInput('\r'); // Enter must not accidentally confirm a destructive action.
 assert.equal(h.killed.length, 0);
 h.component.handleInput('n');
 assert.match(h.text(), /Web apps/);
 h.component.handleInput('x'); h.component.handleInput('y'); await tick(); await tick();
 assert.deepEqual(h.killed, [3000]);
 assert.doesNotMatch(h.text(), /Guest 3000/);
 assert.match(h.text(), /Guest 5173/);
 h.component.handleInput('n');
 assert.match(h.text(), /Web apps/);
 assert.doesNotMatch(h.text(), /Expose guest port|n new/);
 assert.equal(h.exposed.length, 1, 'n must not expose a new app');
 h.finish(); await pending;
});


test('inline prompts retain overlay focus, fit resize/theme changes, cancel, and recover from kill failure', async () => {
 for (const appearance of ['dark', 'light']) {
  const h = fixture(appearance);
  const pending = showWebPanel(h.pi, h.ctx, h.getApps); await tick();
  h.component.focused = true;
  h.component.handleInput('x');
  for (const width of [1, 40, 67, 120, 200]) {
   h.host.terminal.columns = width;
   const lines = h.component.render(width);
   assert.equal(lines.length, h.host.terminal.rows);
   assert.ok(lines.every(line => tui.visibleWidth(line) <= width));
  }
  h.host.terminal.columns = 120;
  h.component.handleInput('\x1b');
  assert.match(h.text(), /Web apps/);
  h.setKillError('Guest kill failed');
  h.component.handleInput('x'); h.component.handleInput('y'); await tick(); await tick();
  assert.match(h.text(), /Guest kill failed/);
  h.component.handleInput('r'); await tick(); await tick();
  assert.match(h.text(), /1 exposed/);
  assert.match(h.text(), /Guest 3000 · closed/);
  h.setKillError(undefined);
  h.component.focused = false; h.component.focused = true;
  h.component.handleInput('x'); h.component.handleInput('y'); await tick(); await tick();
  assert.deepEqual(h.killed, [3000], 'actions still work after an error');
  h.finish(); await pending;
 }
});

test('waiting for confirmation does not enter busy state; pending kill ignores duplicate actions', async () => {
 const h = fixture();
 const pending = showWebPanel(h.pi, h.ctx, h.getApps); await tick();
 const checks = h.checks;
 h.component.handleInput('x'); await tick();
 assert.match(h.text(), /Confirm guest kill/);
 assert.equal(h.checks, checks);
 assert.equal(h.killed.length, 0);
 h.component.handleInput('n');
 h.component.handleInput('r'); await tick(); await tick();
 assert.ok(h.checks > checks, 'cancelled prompt does not leave the panel busy');
 let release;
 h.setKillWait(new Promise(resolve => {release = resolve;}));
 h.component.handleInput('x'); h.component.handleInput('y');
 h.component.handleInput('x'); h.component.handleInput('n');
 assert.match(h.text(), /Stopping guest server on port 3000/);
 release(); await tick(); await tick();
 assert.deepEqual(h.killed, [3000]);
 assert.doesNotMatch(h.text(), /Guest 3000/);
 assert.match(h.text(), /Guest 5173/);
 h.finish(); await pending;
});

test('real Pi overlay focus dispatches kill confirmation without an underlying dialog', async t => {
 const h = fixture();
 let input, component, handle, finish;
 const terminal = {rows: 32, columns: 120, kittyProtocolActive: false,
  start: callback => {input = callback;}, stop() {}, write() {}, moveBy() {}, hideCursor() {}, showCursor() {},
  clearLine() {}, clearFromCursor() {}, clearScreen() {}, setTitle() {}, setProgress() {}, setProgramStatus() {},
  drainInput: async () => {}};
 const screen = new tui.TuiMainScreen(terminal);
 screen.start();
 t.after(() => {handle?.hide(); component?.dispose(); screen.stop();});
 h.ctx.ui.custom = (factory, options) => new Promise(resolve => {
  finish = resolve;
  component = factory(screen, getThemeByName('dark'), keys, resolve);
  handle = screen.showOverlay(component, options.overlayOptions);
 });
 const pending = showWebPanel(h.pi, h.ctx, h.getApps); await tick();
 const text = () => strip(component.render(120).join('\n'));
 input('x');
 assert.equal(screen.getFocusedComponent(), component);
 assert.match(text(), /Confirm guest kill/);
 input('\x1b');
 assert.match(text(), /Web apps/);
 input('x'); input('y'); await tick(); await tick();
 assert.deepEqual(h.killed, [3000]);
 input('n');
 assert.match(text(), /Web apps/);
 assert.doesNotMatch(text(), /Expose guest port|n new/);
 assert.equal(h.exposed.length, 0);
 assert.equal(screen.getFocusedComponent(), component);
 handle.hide(); component.dispose();
 finish(); await pending;
});

test('empty panel directs exposure through the command, not a New action', async () => {
 const h = fixture();
 const apps = h.getApps();
 await apps.kill(3000); await apps.kill(5173);
 const pending = showWebPanel(h.pi, h.ctx, h.getApps); await tick();
 assert.match(h.text(), /No known apps · use \/web expose <port>/);
 h.component.handleInput('n');
 assert.doesNotMatch(h.text(), /Expose guest port|n new/);
 assert.equal(h.exposed.length, 0);
 h.finish(); await pending;
});
