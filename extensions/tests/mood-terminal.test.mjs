import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createMoodTerminalColors } from '../shared/mood-terminal.ts';
import { MOODS } from '../shared/mood-catalog.ts';

const foreground = color => `\x1b]10;${color}\x1b\\`;
const background = color => `\x1b]11;${color}\x1b\\`;
const set = colors => foreground(colors.foreground) + background(colors.background);
const reset = '\x1b]110\x1b\\\x1b]111\x1b\\';
const palettes = new Map(MOODS.map(mood => {
  const theme = JSON.parse(readFileSync(new URL(`../../themes/${mood.name}.json`, import.meta.url), 'utf8'));
  let text = theme.colors.text;
  while (theme.vars[text]) text = theme.vars[text];
  return [mood.name, { background: mood.bg, foreground: text }];
}));
function harness(t, { isTTY = true, term = 'xterm-ghostty' } = {}) {
  const writes = [];
  let name = 'newsprint';
  const sync = createMoodTerminalColors({
    isTTY, write: data => writes.push(data),
  }, term);
  t.after(() => sync.stop());
  return { sync, writes, start: () => sync.start(() => palettes.get(name)), choose: n => { name = n; } };
}

test('startup and all 21 moods apply catalog backgrounds and theme text colors; repeated syncs are quiet', t => {
  const h = harness(t);
  h.start();
  assert.deepEqual(h.writes, [set(palettes.get('newsprint'))]);
  for (const mood of MOODS) {
    h.choose(mood.name);
    h.sync.sync();
    const colors = palettes.get(mood.name);
    assert.match(colors.foreground, /^#[\da-f]{6}$/i);
    assert.equal(h.writes.at(-1), set(colors));
    const count = h.writes.length;
    h.sync.sync();
    assert.equal(h.writes.length, count);
  }
});

test('native theme previews, cancellation and non-mood themes are detected while idle', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness(t);
  h.start();
  h.choose('ocean-depths');
  t.mock.timers.tick(100);
  assert.equal(h.writes.at(-1), set(palettes.get('ocean-depths')));
  h.choose('newsprint'); // cancelling a native theme preview
  t.mock.timers.tick(100);
  assert.equal(h.writes.at(-1), set(palettes.get('newsprint')));
  h.choose('pnetto-dark');
  t.mock.timers.tick(100);
  assert.equal(h.writes.at(-1), reset);
  const count = h.writes.length;
  t.mock.timers.tick(500);
  assert.equal(h.writes.length, count);
});

test('shutdown/reload restores both colors once, stops polling, removes exit fallback and can restart', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness(t);
  const before = process.listenerCount('exit');
  h.start();
  assert.equal(process.listenerCount('exit'), before + 1);
  h.sync.stop();
  assert.deepEqual(h.writes, [set(palettes.get('newsprint')), reset]);
  assert.equal(process.listenerCount('exit'), before);
  h.choose('green-phosphor');
  t.mock.timers.tick(1000);
  h.sync.stop();
  assert.equal(h.writes.length, 2);
  h.start();
  assert.equal(h.writes.at(-1), set(palettes.get('green-phosphor')));
});

test('base theme startup and non-TTY/dumb outputs emit no terminal controls', t => {
  for (const options of [{ isTTY: false }, { term: 'dumb' }]) {
    const h = harness(t, options);
    h.start();
    h.sync.sync();
    h.sync.stop();
    assert.deepEqual(h.writes, []);
  }
  const h = harness(t);
  h.choose('system');
  h.start();
  h.sync.stop();
  assert.deepEqual(h.writes, []);
});

test('exit fallback restores both colors without keeping the process alive', () => {
  const moduleURL = new URL('../shared/mood-terminal.ts', import.meta.url).href;
  const colors = palettes.get('newsprint');
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { createMoodTerminalColors } from ${JSON.stringify(moduleURL)};
    createMoodTerminalColors({
      isTTY: true, write: data => process.stdout.write(data),
    }, 'xterm-ghostty').start(() => (${JSON.stringify(colors)}));
  `], { encoding: 'utf8', timeout: 5000 });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, set(colors) + reset);
});

test('foreground-only edits apply without a theme-name/background change and leave explicit styling alone', () => {
  const writes = [];
  const colors = { ...palettes.get('newsprint') };
  const sync = createMoodTerminalColors({ isTTY: true, write: s => writes.push(s) });
  try {
    sync.start(() => colors);
    colors.foreground = '#223344';
    sync.sync();
    assert.deepEqual(writes, [set(palettes.get('newsprint')), foreground('#223344')]);
    colors.background = '#eeeeee';
    sync.sync();
    assert.equal(writes.at(-1), background('#eeeeee'));
    sync.sync();
    assert.equal(writes.length, 3);
    assert.ok(writes.every(s => !s.includes('\x1b[')), 'only terminal defaults change; no SGR text styling');
  } finally { sync.stop(); }
});

test('invalid foreground/background strings cannot inject terminal escapes or partially apply a palette', () => {
  for (const key of ['foreground', 'background']) {
    const writes = [];
    let colors = { ...palettes.get('newsprint'), [key]: '#fff\x07injection' };
    const sync = createMoodTerminalColors({ isTTY: true, write: s => writes.push(s) });
    try {
      sync.start(() => colors);
      assert.deepEqual(writes, []);
      colors = palettes.get('newsprint');
      sync.sync();
      colors = { ...colors, [key]: '#fff\x07injection' };
      sync.sync();
      assert.deepEqual(writes, [set(palettes.get('newsprint')), reset]);
      sync.sync();
      assert.equal(writes.length, 2);
    } finally { sync.stop(); }
  }
});
