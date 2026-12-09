import assert from "node:assert/strict";
import * as fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { moodByName } from "../shared/mood-catalog.ts";
import * as zlib from "node:zlib";
import { Worker } from "node:worker_threads";

// Exercise the real extension with a fake terminal, clock and Git process runner.
const source = stripTypeScriptTypes(fs.readFileSync(new URL("../file-explorer.ts", import.meta.url), "utf8"))
	.replace(/^import .*;\n/gm, "")
	.replace("export default function fileExplorer", "function fileExplorer");

const gitSource = stripTypeScriptTypes(fs.readFileSync(new URL("../git-changes.ts", import.meta.url), "utf8"))
	.replace(/^import .*;\n/gm, "")
	.replace("export default function gitChanges", "function gitChanges");

function bundledModules() {
	if (process.env.PI_NODE_MODULES) return process.env.PI_NODE_MODULES;
	const releases = path.join(os.homedir(), '.pi/agent/install/releases');
	return path.join(releases, fs.readdirSync(releases).sort((a, b) => a.localeCompare(b, undefined, {numeric: true})).at(-1), 'node_modules');
}

import { panelSource as inlinePanel } from './inline-panel.mjs';
// The image helper is inlined the same way (imports dropped, `export` removed).
const imageSource = stripTypeScriptTypes(fs.readFileSync(new URL("../shared/image-preview.ts", import.meta.url), "utf8"))
	.replace(/^import [^;]*;\n/gm, "").replace(/export (const|function|interface|type) /g, "$1 ");
const panelSource = inlinePanel() + "\n" + imageSource;
function setup(t, settings = {}, tuiUtils = {}, gitPanel = false) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-explorer-test-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	fs.mkdirSync(path.join(root, "folder"));
	fs.writeFileSync(path.join(root, "b.txt"), "b");
	const handlers = new Map(), commands = new Map(), timers = new Set(), calls = [], reads = [];
	let component, reader, panelOptions, hidden = false, focused = false, renders = 0, editorText = "", closed = 0, restoredTarget;
	const editor = {};
	const notices = [];
	const tui = { terminal: { rows: 30, columns: 120 }, requestRender: () => renders++, getFocusedComponent: () => editor };
	const theme = tuiUtils.theme ?? { fg: (_c, s) => s, bg: (_c, s) => s, bold: s => s, style: s => s, underline: (s) => `<selected>${s}</selected>` };
	const ctx = { cwd: root, hasUI: true, mode: "tui", ui: {
		custom(factory, options) {
			if (!options.onHandle) {
				reader = factory(tui, theme, {}, () => { reader?.dispose(); reader = undefined; });
				return Promise.resolve();
			}
			panelOptions = options;
			component = factory(tui, theme, {}, () => { closed++; component.dispose(); });
			options.onHandle({ isHidden: () => hidden, setHidden: (v) => hidden = v,
				isFocused: () => focused, focus: () => focused = true, unfocus: (options) => { focused = false; restoredTarget = options?.target; } });
			return Promise.resolve();
		},
		getEditorText: () => editorText,
		pasteToEditor: (text) => editorText += text,
		notify: (...args) => notices.push(args),
	} };
	const pi = {
		getSettings: () => settings,
		on: (name, handler) => handlers.set(name, handler),
		registerCommand: (name, command) => commands.set(name, command),
		registerShortcut() {}, events: { on() {}, emit() {} },
	};
	const factory = vm.runInNewContext(panelSource + '\n' + (gitPanel ? gitSource + "\ngitChanges;" : source + "\nfileExplorer;"), {
		fs: { ...fs, readdirSync: (...args) => { reads.push(args[0]); return fs.readdirSync(...args); } },
		os, path, process, AbortController, zlib, Worker, moodByName, colorToRgb: (c) => c,
		getAgentDir: () => root, patchJson: (_path, update) => update(settings),
		matchesKey: (data, key) => data === key,
		replaceControlCharacters: s => s.replace(/[\x00-\x1f\x7f-\x9f]/g, ""),
		truncateToWidth: (s, width) => s.slice(0, width), visibleWidth: (s) => s.length,
		wrapTextWithAnsi: (s, width) => Array.from({ length: Math.ceil(s.length / width) }, (_, i) => s.slice(i * width, (i + 1) * width)),
		execFile: (cmd, args, options, callback) => calls.push({ cmd, args, options, callback }),
		setInterval: (callback, ms) => { const timer = { callback, ms, unref() {} }; timers.add(timer); return timer; },
		clearInterval: (timer) => timers.delete(timer),
		...tuiUtils,
	});
	factory(pi);
	const open = () => commands.get(gitPanel ? "changes" : "explorer").handler("", ctx);
	const tick = () => { for (const timer of timers) timer.callback(); };
	const finishGit = (out = "") => {
		calls.at(-1).callback(null, root + "\n");
		calls.at(-1).callback(null, out);
	};
	return { root, handlers, commands, timers, calls, reads, open, tick, finishGit, tui, get options() { return panelOptions; },
		component: () => component, reader: () => reader, notices, editorText: () => editorText,
		render: () => component.render(panelOptions.overlayOptions().width).join("\n"),
		hide: (v) => hidden = v, blur: () => focused = false, renders: () => renders,
		closed: () => closed, focusRestored: () => !focused && restoredTarget === editor };
}

for (const gitPanel of [false, true]) {
	test(`Escape closes focused ${gitPanel ? 'Git changes' : 'file explorer'} panel and restores editor focus`, async (t) => {
		const h = setup(t, {}, {}, gitPanel);
		await h.open();
		assert.equal(h.timers.size, 1);
		assert.equal(h.options.overlayOptions().anchor, 'top-left');
		assert.equal(h.options.overlayOptions().width, 120);
		for (const rows of [12,30,80]) {
			h.tui.terminal.rows = rows;
			const rendered = h.component().render(160);
			assert.ok(rendered.length === rows);
			assert.ok(rendered.every(line => line.length <= 160));
		}
		h.component().handleInput("escape");
		assert.equal(h.closed(), 1);
		assert.equal(h.timers.size, 0);
		assert.ok(h.focusRestored());
		await h.open();
		assert.equal(h.timers.size, 1);
		await h.handlers.get("session_shutdown")();
		assert.equal(h.timers.size, 0);
	});
}

test("polls every 3s only while open, scans expanded directories, preserves selected path", async (t) => {
	const h = setup(t);
	assert.equal(h.timers.size, 0);
	await h.open();
	assert.equal(h.timers.size, 1);
	assert.equal([...h.timers][0].ms, 3000);
	h.finishGit();
	h.render();
	h.component().handleInput("down"); // b.txt, after folder
	h.blur(); // simulate chat regaining focus; expose selected path via underline
	h.render();
	fs.writeFileSync(path.join(h.root, "a.txt"), "a");
	h.reads.length = 0;
	h.tick();
	assert.deepEqual(h.reads, [h.root]);
	assert.ok(h.render().includes("<selected>b.txt</selected>"));
	assert.ok(h.render().includes("a.txt"));
	h.finishGit();
	h.component().handleInput("home");
	h.component().handleInput("right");
	h.render();
	fs.writeFileSync(path.join(h.root, "folder", "nested.txt"), "nested");
	h.reads.length = 0;
	h.tick();
	assert.deepEqual(h.reads, [h.root, path.join(h.root, "folder")]);
	assert.ok(h.render().includes("nested.txt"));
	await h.commands.get("explorer").handler("close", { mode: "tui" });
	assert.equal(h.timers.size, 0);
	assert.equal(h.calls.at(-1).options.signal.aborted, true);
});

test("Git refreshes cannot overlap; hidden/narrow panels skip polling; r is removed", async (t) => {
	const h = setup(t);
	await h.open();
	h.tick(); h.tick();
	await h.handlers.get("tool_execution_end")({ toolCallId: "test" });
	assert.equal(h.calls.length, 1); // initial rev-parse still pending
	h.finishGit(" M b.txt\n");
	assert.match(h.render(), /b.txt.*M/);
	const count = h.calls.length;
	h.component().handleInput("r");
	assert.equal(h.calls.length, count);
	assert.ok(!h.render().includes("o r ."));
	h.hide(true); h.tick();
	assert.equal(h.calls.length, count);
	h.hide(false); h.tui.terminal.columns = 80; h.tick();
	assert.equal(h.calls.length, count);
	h.tui.terminal.columns = 120; h.tick();
	assert.equal(h.calls.length, count + 1);
	await h.handlers.get("session_shutdown")();
	assert.equal(h.timers.size, 0);
	const renders = h.renders();
	h.calls.at(-1).callback(null, h.root + "\n"); // stale completion must not start status
	assert.equal(h.calls.length, count + 1);
	assert.equal(h.renders(), renders);
});

test("attached preview follows selection; right scrolls and left restores browser selection", async (t) => {
	const h = setup(t);
	fs.writeFileSync(path.join(h.root, "b.txt"), Array.from({length: 1000}, (_, i) => `line ${i + 1}`).join("\n"));
	fs.writeFileSync(path.join(h.root, "c.txt"), "another preview");
	await h.open();
	const component = h.component();
	component.handleInput("down");
	assert.match(h.render(), /line 1/); // no o/Enter needed
	assert.equal(h.reader(), undefined); // exactly one overlay
	component.handleInput("right");
	assert.match(h.render(), /READER/);
	component.handleInput("down");
	assert.match(h.render(), /2–22\/1000/);
	component.handleInput("shift+down");
	assert.match(h.render(), /7–27\/1000/);
	component.handleInput("shift+up");
	assert.match(h.render(), /2–22\/1000/);
	component.handleInput("pageDown");
	assert.match(h.render(), /23–43\/1000/);
	component.handleInput("pageUp");
	component.handleInput("end");
	assert.match(h.render(), /980–1000\/1000/);
	component.handleInput("shift+down");
	assert.match(h.render(), /980–1000\/1000/);
	component.handleInput("left");
	assert.match(h.render(), /PREVIEW/);
	assert.match(h.render(), /980–1000\/1000/); // focus change preserves offset
	component.handleInput("return");
	assert.equal(h.editorText(), "@b.txt ");
	component.handleInput("down");
	assert.match(h.render(), /another preview/);
	assert.doesNotMatch(h.render(), /line 980/);
	component.handleInput("right");
	component.handleInput("escape");
	assert.equal(h.closed(), 0);
	component.handleInput("escape");
	assert.equal(h.closed(), 1);
});

test("real terminal utilities render Unicode within bounds and recognize modified arrows", async (t) => {
	const utils = await import(`${bundledModules()}/@earendil-works/pi-tui/dist/index.js`);
	const h = setup(t, {}, {matchesKey: utils.matchesKey, truncateToWidth: utils.truncateToWidth,
		visibleWidth: utils.visibleWidth, wrapTextWithAnsi: utils.wrapTextWithAnsi});
	fs.writeFileSync(path.join(h.root, "b.txt"), Array.from({length: 100}, () => '中文 🌿 hello ' + 'x'.repeat(120)).join('\n'));
	await h.open();
	h.component().handleInput('\x1b[B');
	h.component().handleInput('\x1b[C');
	const reader = h.component();
	for (const width of [8, 24, 60, 110]) {
		assert.ok(reader.render(width).every(line => utils.visibleWidth(line) <= width));
	}
	const before = reader.render(110).join('\n');
	reader.handleInput('\x1b[1;2B'); // Shift+Down
	const shifted = reader.render(110).join('\n');
	assert.notEqual(shifted, before);
	reader.handleInput('\x1b[H'); // Home
	for (let i = 0; i < 5; i++) reader.handleInput('\x1b[B');
	assert.equal(reader.render(110).join('\n'), shifted); // exactly five ordinary arrow presses
	reader.handleInput('\x1b[1;2A');
	assert.equal(reader.render(110).join('\n'), before);
	reader.handleInput('\x1b[D');
	assert.match(reader.render(110).join('\n'), /PREVIEW/);
	assert.equal(h.reader(), undefined);
});

async function markdownUtils(appearance = "dark") {
	const utils = await import(`${bundledModules()}/@earendil-works/pi-tui/dist/index.js`);
	const theme = await import(`${bundledModules()}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
	theme.initTheme(appearance, false);
	return { Markdown: utils.Markdown, getMarkdownTheme: theme.getMarkdownTheme,
		truncateToWidth: utils.truncateToWidth, visibleWidth: utils.visibleWidth, wrapTextWithAnsi: utils.wrapTextWithAnsi };
}
const stripAnsi = text => text.replace(/\x1b\[[0-9;]*m/g, "");
const markdownFixture = `# A beautiful document

A paragraph with **strong emphasis**, *gentle emphasis* and \`inline code\`.

## A clear section

- First item
- Second item
  - Nested item

> A thoughtful quotation.

| Feature | Status |
| --- | --- |
| Tables | Ready |

\`\`\`javascript
const greeting = "hello";
console.log(greeting);
\`\`\`

[Documentation](https://example.com)
`;

test("Markdown selection automatically renders themed headings, emphasis, lists, quotes, tables and highlighted code", async t => {
	for (const appearance of ["dark", "light"]) {
		const utils = await markdownUtils(appearance);
		for (const extension of ["md", "MARKDOWN"]) {
			const h = setup(t, {}, utils);
			fs.writeFileSync(path.join(h.root, `a.${extension}`), markdownFixture);
			h.tui.terminal.rows = 80; h.tui.terminal.columns = 180;
			await h.open();
			h.component().handleInput("down"); // select, no read/open action
			const output = h.render(), plain = stripAnsi(output);
			assert.match(plain, /PREVIEW/);
			assert.match(plain, /A beautiful document/);
			assert.doesNotMatch(plain, /# A beautiful document|## A clear section|\*\*strong emphasis\*\*|\*gentle emphasis\*|`inline code`/);
			assert.ok(output.includes(utils.getMarkdownTheme().heading(utils.getMarkdownTheme().bold(utils.getMarkdownTheme().underline("A beautiful document")))));
			assert.ok(output.includes(utils.getMarkdownTheme().bold("strong emphasis")));
			assert.ok(output.includes(utils.getMarkdownTheme().italic("gentle emphasis")));
			assert.match(plain, /Nested item/);
			assert.match(plain, /A thoughtful quotation/);
			assert.match(plain, /│ Feature/); // actual table, not pipe-delimited source
			assert.doesNotMatch(plain, /\| --- \|/);
			assert.ok(output.includes(utils.getMarkdownTheme().highlightCode('const greeting = "hello";', "javascript")[0]));
			assert.match(plain, /Documentation/);
			assert.equal(h.reader(), undefined);
			assert.equal(h.editorText(), "");
			assert.equal(h.calls.filter(call => call.cmd !== "git").length, 0);
		}
	}
});

test("Markdown caches layout across scrolling, reflows on resize and refreshes on theme/content changes", async t => {
	const utils = await markdownUtils();
	let layouts = 0, invalidations = 0;
	class CountingMarkdown extends utils.Markdown {
		render(width) { layouts++; return super.render(width); }
		invalidate() { invalidations++; super.invalidate(); }
	}
	const h = setup(t, {}, {...utils, Markdown: CountingMarkdown});
	const file = path.join(h.root, "a.md");
	fs.writeFileSync(file, markdownFixture + "\n" + "中文 🌿 **wrapped paragraph** ".repeat(200));
	await h.open(); h.component().handleInput("down"); h.render();
	const initialLayouts = layouts;
	assert.ok(initialLayouts >= 1 && initialLayouts <= 3); // gutter may grow after Markdown layout
	h.component().handleInput("right");
	h.component().handleInput("shift+down"); h.render(); h.render();
	assert.equal(layouts, initialLayouts);
	assert.match(stripAnsi(h.render()), /rows 6–/);
	for (const width of [45, 60, 90, 110, 180]) {
		const before = layouts;
		assert.ok(h.component().render(width).every(line => utils.visibleWidth(line) <= width));
		assert.ok(layouts > before && layouts <= before + 3);
	}
	h.render();
	await markdownUtils("light");
	h.component().invalidate();
	h.component().handleInput("home");
	const light = h.render();
	assert.equal(invalidations, 1);
	assert.ok(light.includes(utils.getMarkdownTheme().heading(utils.getMarkdownTheme().bold(utils.getMarkdownTheme().underline("A beautiful document")))));
	fs.writeFileSync(file, "# Updated heading\n\nFresh **content**");
	h.tick();
	assert.match(stripAnsi(h.render()), /Updated heading/);
	assert.doesNotMatch(stripAnsi(h.render()), /A beautiful document|\*\*content\*\*/);
	h.component().handleInput("left"); h.component().handleInput("down");
	fs.writeFileSync(path.join(h.root, "b.txt"), "# Plain text, **not Markdown**");
	assert.match(h.render(), /# Plain text, \*\*not Markdown\*\*/);
	h.component().handleInput("home");
	assert.match(h.render(), /Select a file to preview/);
	assert.doesNotMatch(h.render(), /Updated heading/);
});

test("empty Markdown stays readable and render failures safely fall back to source", async t => {
	const utils = await markdownUtils();
	for (const fails of [false, true]) {
		const h = setup(t, {}, {...utils, Markdown: fails ? class { render() { throw new Error("bad Markdown"); } } : utils.Markdown});
		fs.writeFileSync(path.join(h.root, "a.md"), fails ? "# Safe **source**" : "");
		await h.open(); h.component().handleInput("down");
		const output = stripAnsi(h.render());
		assert.match(output, /1–1\/1/);
		if (fails) assert.match(output, /# Safe \*\*source\*\*/);
	}
});

test("plain-file gutters use source lines, leave wrapped continuations blank and follow scrolling", async t => {
	const h = setup(t);
	fs.writeFileSync(path.join(h.root, "b.txt"), "x".repeat(90) + "\n\nlast");
	await h.open(); h.component().handleInput("down");
	const body = () => h.component().render(100).slice(4, 9).map(line => line.slice(42, 98));
	const rows = body();
	assert.equal(rows[0], " 1 │ " + "x".repeat(51));
	assert.match(rows[1], /^   │ x{39} +$/); // continuation is not another source line
	assert.match(rows[2], /^ 2 │ +$/); // empty source lines are numbered
	assert.match(rows[3], /^ 3 │ last +$/);
	assert.match(rows[4], /^ +$/); // no phantom numbers past EOF
	fs.writeFileSync(path.join(h.root, "b.txt"), Array.from({length: 10001}, (_, i) => `source ${i + 1}`).join("\n"));
	h.component().render(100);
	h.component().handleInput("right"); h.component().handleInput("end");
	assert.match(h.component().render(100).join("\n"), /10001 │ source 10001/);
	h.component().handleInput("home"); h.component().render(100);
	h.component().handleMouse({type: "wheel", x: 60, wheelDelta: 3});
	assert.match(body()[0], /^    4 │ source 4/);
});

test("rendered Markdown numbers preview rows without damaging styles; folders and unavailable files have no gutter", async t => {
	const utils = await markdownUtils();
	const h = setup(t, {}, utils);
	fs.writeFileSync(path.join(h.root, "a.md"), "# Heading\n\nSome **bold** text.");
	await h.open();
	assert.doesNotMatch(stripAnsi(h.render()), /\d+ │ Select a file/);
	h.component().handleInput("down");
	let rows = h.component().render(108).slice(4, 8).map(line => stripAnsi(line).slice(42, 106));
	assert.match(rows[0], /^ 1 │ Heading/);
	assert.match(rows[1], /^ 2 │ +$/);
	assert.match(rows[2], /^ 3 │ Some bold text\./);
	assert.match(rows[3], /^ +$/);
	assert.match(stripAnsi(h.render()), /rows 1–3\/3/);
	assert.ok(h.render().includes(utils.getMarkdownTheme().bold("bold")));
	fs.writeFileSync(path.join(h.root, "a.md"), Buffer.from([0, 1, 2]));
	rows = h.component().render(108).slice(4, 8).map(line => stripAnsi(line).slice(42, 106));
	assert.match(rows[0], /^Preview unavailable/);
	assert.doesNotMatch(rows.join("\n"), /\d+ │/);
});

test("Git gutters preserve old/new source numbers in inline and split diffs, including five-digit coordinates", async t => {
	const styles = [], backgrounds = [];
	const h = setup(t, {}, { theme: {
		fg: (_c, s) => s, bg: (c, s) => { backgrounds.push([c, s]); return s; }, bold: s => s, underline: s => s,
		style: (s, attrs) => { styles.push([s, attrs]); return s; },
	} }, true);
	const checkMarkers = () => {
		assert.ok(styles.some(([s, a]) => s === '+' && a.inverse && a.fg === 'toolDiffAdded'));
		assert.ok(styles.some(([s, a]) => s === '-' && a.underline && a.fg === 'toolDiffRemoved'));
		assert.ok(backgrounds.some(([c, s]) => c === "toolSuccessBg" && /\+added +$/.test(s)));
		assert.ok(backgrounds.some(([c, s]) => c === "toolErrorBg" && /-removed +$/.test(s)));
		backgrounds.length = styles.length = 0;
	};
	h.tui.terminal.columns = 180;
	await h.open(); await gitStatus(h, ' M b.txt\0');
	h.component().handleInput('down');
	h.calls.at(-1).callback(null, '@@ -9999,3 +10000,3 @@\n before\n-removed\n+added\n after\n'); await settle();
	let output = h.render();
	checkMarkers();
	assert.match(output, /▸  b\.txt/);
	assert.match(output, / 9999 10000 │ before/);
	assert.match(output, /10000 {7}│-removed/);
	assert.match(output, / {6}10001 │\+added/);
	assert.match(output, /10001 10002 │ after/);
	h.component().handleInput('d');
	output = h.render();
	checkMarkers();
	assert.match(output, /10000 │-removed/);
	assert.match(output, /10001 │\+added/);
	const pair = output.split('\n').find(line => line.includes('-removed') && line.includes('+added'));
	assert.ok(pair);
	for (const width of [60, 90, 120, 180]) assert.ok(h.component().render(width).every(line => line.length <= width));
});

test("mouse selects files without another overlay, preview wheel is independent, resize clamps", async (t) => {
	const h = setup(t);
	fs.writeFileSync(path.join(h.root, "b.txt"), Array.from({length: 100}, (_, i) => `mouse line ${i + 1}`).join("\n"));
	await h.open();
	h.render();
	h.component().handleMouse({type: "click", button: "left", x: 5, y: 5});
	assert.match(h.render(), /mouse line 1/);
	const lines = h.render().split("\n");
	assert.ok(lines[3].indexOf("Explorer") < 40);
	assert.ok(lines[2].indexOf("PREVIEW") >= 40); // wide preview: title in the notched tab
	assert.match(lines[3].slice(40), /Text · 100 lines · \d/); // freed row: file facts
	assert.ok(lines[5].indexOf("b.txt") < 40);
	assert.ok(lines[4].indexOf("mouse line 1") >= 40);
	assert.equal(h.reader(), undefined);
	h.component().handleMouse({type: "wheel", x: 60, wheelDelta: 3});
	assert.match(h.render(), /4–24\/100/);
	h.component().handleInput("right");
	h.component().handleInput("end");
	h.tui.terminal.rows = 24;
	assert.match(h.render(), /80–94\/100/);
	h.component().handleInput("end");
	assert.match(h.render(), /86–100\/100/);
	await h.handlers.get("session_shutdown")();
	assert.equal(h.timers.size, 0);
});

test("unsupported previews never auto-launch apps; explicit o opens externally", async (t) => {
	for (const kind of ["disabled", "binary", "large", "missing"]) {
		const h = setup(t, kind === "disabled" ? {extensionPreferences: {"file-explorer": {textReader: false}}} : {});
		if (kind === "binary") fs.writeFileSync(path.join(h.root, "b.txt"), Buffer.from([0, 1, 2, 255]));
		if (kind === "large") fs.writeFileSync(path.join(h.root, "b.txt"), "x".repeat(2 * 1024 * 1024 + 1));
		await h.open(); h.render();
		h.component().handleInput("down");
		h.render(); // cache the selected entry before simulating a deletion
		if (kind === "missing") fs.unlinkSync(path.join(h.root, "b.txt"));
		h.render();
		assert.equal(h.calls.length, 1); // only initial Git lookup, never an opener
		assert.match(h.render(), /preview disabled|Preview unavailable|Could not read/);
		h.component().handleInput("o");
		assert.equal(h.reader(), undefined);
		assert.equal(h.calls.at(-1).args[0], path.join(h.root, "b.txt"));
	}
});

test("preview refreshes edited files and clears stale text for folders and deletions", async (t) => {
	const h = setup(t);
	await h.open();
	h.component().handleInput("down");
	assert.match(h.render(), /PREVIEW · b.txt/);
	fs.writeFileSync(path.join(h.root, "b.txt"), "updated contents");
	h.tick();
	assert.match(h.render(), /updated contents/);
	h.component().handleInput("home");
	assert.match(h.render(), /Select a file to preview/);
	assert.doesNotMatch(h.render(), /updated contents/);
	h.component().handleInput("down");
	h.render();
	fs.unlinkSync(path.join(h.root, "b.txt"));
	h.tick();
	assert.match(h.render(), /Select a file to preview/);
	assert.doesNotMatch(h.render(), /updated contents/);
	assert.equal(h.editorText(), "");
});

test("direct disposal clears polling, and reopening does not duplicate timers", async (t) => {
	const h = setup(t);
	await h.open(); h.finishGit();
	await h.open();
	assert.equal(h.timers.size, 1);
	h.component().dispose();
	assert.equal(h.timers.size, 0);
	await h.open();
	assert.equal(h.timers.size, 1);
	await h.handlers.get("session_shutdown")();
	assert.equal(h.timers.size, 0);
});

const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const patch = (text, count = 1) => `diff --git a/b.txt b/b.txt\n--- a/b.txt\n+++ b/b.txt\n@@ -1 +1,${count} @@\n-old\n${Array.from({length: count}, (_, i) => `+${text} ${i + 1}`).join('\n')}\n`;
async function gitStatus(h, status) {
	h.calls.at(-1).callback(null, h.root + '\n'); await settle();
	h.calls.at(-1).callback(null, `## main\0${status}`); await settle();
}

test('Git attached preview follows keyboard selection and mouse clicks, files stay on the left', async t => {
	const h = setup(t, {}, {}, true);
	await h.open();
	await gitStatus(h, ' M b.txt\0 M c.txt\0');
	h.component().handleInput('down');
	assert.match(h.render(), /Loading/);
	assert.ok(h.calls.at(-1).args.includes('b.txt'));
	h.calls.at(-1).callback(null, patch('first diff')); await settle();
	const lines = h.render().split('\n');
	assert.ok(lines[2].indexOf('PREVIEW') >= 40); // in the preview's title tab
	assert.ok(lines[5].indexOf('b.txt') < 40);
	assert.match(h.render(), /first diff/);
	assert.equal(h.reader(), undefined);
	h.component().handleInput('down');
	assert.doesNotMatch(h.render(), /first diff/);
	h.calls.at(-1).callback(null, patch('second diff')); await settle();
	assert.match(h.render(), /second diff/);
	h.component().handleMouse({type: 'click', button: 'left', x: 5, y: 5});
	h.calls.at(-1).callback(null, patch('clicked diff')); await settle();
	assert.match(h.render(), /clicked diff/);
	assert.equal(h.reader(), undefined);
	assert.equal(h.editorText(), '');
	assert.equal(h.calls.filter(call => call.cmd !== 'git').length, 0);
});

test('Git diff focus scrolls independently; Left/Esc return to list and Ctrl+G closes both', async t => {
	const h = setup(t, {}, {}, true);
	await h.open(); await gitStatus(h, ' M b.txt\0 M c.txt\0');
	h.component().handleInput('down');
	h.calls.at(-1).callback(null, patch('long diff', 100)); await settle();
	h.component().handleInput('right');
	assert.match(h.render(), /DIFF · b.txt/);
	h.component().handleInput('shift+down');
	assert.match(h.render(), /6–26\/102/);
	h.component().handleInput('pageDown');
	assert.match(h.render(), /27–47\/102/);
	h.component().handleInput('left');
	assert.match(h.render(), /PREVIEW · b.txt/);
	h.component().handleMouse({type: 'wheel', x: 60, wheelDelta: 3});
	assert.match(h.render(), /30–50\/102/);
	h.component().handleInput('return');
	h.component().handleInput('end');
	assert.match(h.render(), /82–102\/102/);
	h.component().handleInput('escape');
	assert.equal(h.closed(), 0);
	h.component().handleInput('tab');
	h.component().handleInput('ctrl+g');
	assert.equal(h.closed(), 1);
	assert.ok(h.focusRestored());
});

test('Git diff keyboard aliases clamp scrolling, isolate list actions and return focus without closing', async t => {
	const h = setup(t, {}, {}, true);
	await h.open(); await gitStatus(h, ' M b.txt\0 M c.txt\0');
	const c = h.component();
	c.handleInput('down');
	h.calls.at(-1).callback(null, patch('long diff', 100)); await settle();
	c.handleInput('right');
	const firstLine = () => Number(h.render().match(/(\d+)–\d+\/102/)[1]);
	for (const [keys, expected] of [
		[['down'], 2], [['j'], 2], [['down', 'up'], 1], [['j', 'k'], 1],
		[['shift+down'], 6], [['shift+down', 'shift+up'], 1],
		[['pageDown'], 22], [[' '], 22], [['pageDown', 'pageUp'], 1], [[' ', 'b'], 1],
		[['end'], 82], [['G'], 82], [['end', 'home'], 1], [['G', 'g'], 1],
		[['up'], 1], [['shift+up'], 1], [['end', 'down'], 82], [['end', 'shift+down'], 82],
	]) {
		c.handleInput('home');
		for (const key of keys) c.handleInput(key);
		assert.equal(firstLine(), expected, keys.join(' '));
	}
	const calls = h.calls.length;
	for (const key of ['s', 'u', 'o', 'a', '@', '.', 'r', 'return', 'right', '?']) {
		const renders = h.renders();
		c.handleInput(key);
		assert.ok(h.renders() > renders, `${key} still requests a diff render`);
		assert.match(h.render(), /DIFF · b.txt/);
		assert.equal(h.calls.length, calls, `${key} must not run a list action`);
		assert.equal(h.editorText(), '');
	}
	for (const key of ['left', 'h', 'escape', 'q', 'tab', 'shift+tab']) {
		c.handleInput(key);
		assert.match(h.render(), /PREVIEW · b.txt/, key);
		assert.equal(h.closed(), 0, key);
		c.handleInput('right');
		assert.match(h.render(), /DIFF · b.txt/);
	}
	c.handleInput('ctrl+g');
	assert.equal(h.closed(), 1);
	assert.equal(h.timers.size, 0);
});

test('Git preview cancels superseded loads, rejects stale results, clears on group selection and disposal', async t => {
	const h = setup(t, {}, {}, true);
	await h.open(); await gitStatus(h, ' M b.txt\0 M c.txt\0');
	h.component().handleInput('down'); const first = h.calls.at(-1);
	h.component().handleInput('down'); const second = h.calls.at(-1);
	assert.ok(first.options.signal.aborted);
	second.callback(null, patch('latest')); await settle();
	first.callback(null, patch('stale')); await settle();
	assert.match(h.render(), /latest/); assert.doesNotMatch(h.render(), /stale/);
	h.component().handleInput('home');
	assert.match(h.render(), /Select a changed file/); assert.doesNotMatch(h.render(), /latest/);
	h.component().handleInput('down'); const pending = h.calls.at(-1);
	h.component().dispose();
	assert.ok(pending.options.signal.aborted);
	const renders = h.renders();
	pending.callback(null, patch('disposed')); await settle();
	assert.equal(h.renders(), renders);
	assert.equal(h.timers.size, 0);
});

test('Git refresh updates the selected preview without resetting its scroll; staging follows the file', async t => {
	const h = setup(t, {}, {}, true);
	await h.open(); await gitStatus(h, ' M b.txt\0');
	h.component().handleInput('down');
	h.calls.at(-1).callback(null, patch('before', 100)); await settle();
	h.render(); h.component().handleMouse({type: 'wheel', x: 60, wheelDelta: 5});
	h.tick(); await gitStatus(h, ' M b.txt\0');
	h.calls.at(-1).callback(null, patch('after', 100)); await settle();
	assert.match(h.render(), /after/); assert.match(h.render(), /6–26\/102/);
	h.component().handleInput('s');
	assert.deepEqual([...h.calls.at(-1).args].slice(-4), ['add', '-A', '--', 'b.txt']);
	h.calls.at(-1).callback(null, ''); await settle();
	await gitStatus(h, 'M  b.txt\0');
	assert.ok(h.calls.at(-1).args.includes('--cached'));
	h.calls.at(-1).callback(null, patch('staged')); await settle();
	assert.match(h.render(), /Staged/); assert.match(h.render(), /staged/);
});

test('Git untracked, ignored, binary and error previews are safe and use the correct diff commands', async t => {
	const h = setup(t, {}, {}, true);
	await h.open();
	await gitStatus(h, '?? b.txt\0');
	assert.ok(!h.calls.some(call => call.args.includes('--ignored=traditional')));
	h.component().handleInput('.');
	h.calls.at(-1).callback(null, h.root + '\n'); await settle();
	h.calls.at(-1).callback(null, '## main\0?? b.txt\0'); await settle();
	h.calls.at(-1).callback(null, '!! ignored/\0'); await settle();
	h.component().handleInput('down');
	assert.ok(h.calls.at(-1).args.includes('--no-index'));
	assert.ok(h.calls.at(-1).args.includes('/dev/null'));
	h.calls.at(-1).callback({code: 1}, patch('untracked')); await settle();
	assert.match(h.render(), /untracked/);
	h.component().handleInput('end'); const calls = h.calls.length;
	assert.match(h.render(), /Ignored file/); assert.equal(h.calls.length, calls);
	h.component().handleInput('home'); h.component().handleInput('down');
	h.calls.at(-1).callback(null, 'Binary files /dev/null and b.txt differ\n'); await settle();
	assert.match(h.render(), /Binary files/);
	h.component().handleInput('home'); h.component().handleInput('down');
	h.calls.at(-1).callback({code: 128, message: 'unavailable'}, '', 'unavailable'); await settle();
	assert.match(h.render(), /Error: unavailable/);
	for (const width of [8, 24, 60, 90, 120, 200]) {
		assert.ok(h.component().render(width).every(line => line.length <= width));
	}
});

test('Git preview handles real Unicode widths, modified arrows, hunks and resize bounds', async t => {
	const utils = await import(`${bundledModules()}/@earendil-works/pi-tui/dist/index.js`);
	const h = setup(t, {}, {matchesKey: utils.matchesKey, truncateToWidth: utils.truncateToWidth,
		visibleWidth: utils.visibleWidth, replaceControlCharacters: utils.replaceControlCharacters}, true);
	await h.open(); await gitStatus(h, ' M 中文🌿.txt\0');
	h.component().handleInput('\x1b[B');
	h.calls.at(-1).callback(null, patch('中文 🌿 ' + 'x'.repeat(150), 40) + '@@ -50 +50 @@\n-previous\n+next\n'); await settle();
	for (const width of [8, 24, 60, 90, 110, 120]) {
		assert.ok(h.component().render(width).every(line => utils.visibleWidth(line) <= width));
	}
	h.component().handleInput('\x1b[C');
	h.component().handleInput('\x1b[1;2B');
	assert.match(h.render(), /6–26\/125/);
	h.component().handleInput(']');
	assert.match(h.render(), /105–125\/125/);
	h.tui.terminal.rows = 45;
	h.render();
	assert.match(h.render(), /90–125\/125/);
	h.component().handleInput('[');
	assert.match(h.render(), /1–36\/125/);
});


test('Explorer right expands folders or focuses the right-hand preview; left collapses or selects the parent', async t => {
	const h = setup(t);
	fs.writeFileSync(path.join(h.root, "folder", "nested.txt"), "nested preview");
	await h.open();
	const c = h.component();
	c.handleInput("right"); // expand folder
	assert.match(h.render(), /nested.txt/);
	c.handleInput("right"); // select first child of expanded folder
	assert.match(h.render(), /nested preview/);
	c.handleInput("right");
	assert.match(h.render(), /READER/);
	c.handleInput("left");
	assert.match(h.render(), /PREVIEW/);
	assert.equal(h.closed(), 0);
	c.handleInput("left"); // parent folder, not preview
	assert.match(h.render(), /Select a file to preview/);
	c.handleInput("left"); // collapse folder
	assert.doesNotMatch(h.render(), /nested.txt/);
	c.handleInput("return"); // Enter still expands folders
	assert.match(h.render(), /nested.txt/);
	c.handleInput("down");
	c.handleInput("return"); // Enter still references files, rather than stealing focus
	assert.equal(h.editorText(), "@folder/nested.txt ");
	assert.match(h.render(), /PREVIEW/);
});

test('Git d toggles unified/split diffs from either pane, saves preferences and retains selection', async t => {
 const settings = {unrelated: 42, extensionPreferences: {notify: {permission: false}}};
 const h = setup(t, settings, {}, true);
 h.tui.terminal.columns = 180;
 await h.open(); await gitStatus(h, ' M b.txt\0');
 h.component().handleInput('down');
 h.calls.at(-1).callback(null, patch('new content')); await settle();
 assert.match(h.render(), /Inline · d layout/);
 assert.ok(!h.render().split('\n').some(line => line.includes('-old') && line.includes('+new content')));
 const calls = h.calls.length;
 h.component().handleInput('d');
 assert.equal(settings.extensionPreferences['git-changes'].diffLayout, 'side-by-side');
 assert.equal(settings.unrelated, 42);
 assert.equal(settings.extensionPreferences.notify.permission, false);
 assert.match(h.render(), /Side by side/);
 const paired = h.render().split('\n').find(line => line.includes('-old') && line.includes('+new content'));
 assert.ok(paired); assert.ok(paired.indexOf('-old') < paired.indexOf('+new content'));
 h.component().handleInput('right');
 h.component().handleInput('d');
 assert.match(h.render(), /DIFF · b.txt/);
 assert.match(h.render(), /Inline · d layout/);
 assert.equal(settings.extensionPreferences['git-changes'].diffLayout, 'inline');
 assert.equal(h.calls.length, calls); // switching layouts never reruns Git
 h.component().handleInput('d');
 h.tui.terminal.columns = 100;
 assert.match(h.render(), /Inline \(narrow\)/);
 assert.equal(settings.extensionPreferences['git-changes'].diffLayout, 'side-by-side');
 h.tui.terminal.columns = 180;
 assert.match(h.render(), /Side by side/);
 h.component().handleInput('ctrl+g');
 await h.open(); assert.match(h.render(), /Side by side/);
});

test('Git saved layout supports scrolling, hunk navigation and safe combined-diff fallback', async t => {
 const h = setup(t, {extensionPreferences: {'git-changes': {diffLayout: 'side-by-side'}}}, {}, true);
 h.tui.terminal.columns = 180;
 await h.open(); await gitStatus(h, ' M b.txt\0');
 h.component().handleInput('down');
 h.calls.at(-1).callback(null, patch('new', 40) + '@@ -50 +50 @@\n-older\n+newer\n'); await settle();
 assert.match(h.render(), /Side by side/);
 h.component().handleInput('right'); h.component().handleInput('end');
 assert.match(h.render(), /newer/);
 h.component().handleInput('['); assert.match(h.render(), /@@ -1/);
 h.component().handleInput(']'); assert.match(h.render(), /newer/);
 h.component().handleInput('left'); h.component().handleInput('home'); h.component().handleInput('down');
 h.calls.at(-1).callback(null, 'diff --cc b.txt\n@@@ -1,1 -1,1 +1,1 @@@\n++merged\n'); await settle();
 assert.match(h.render(), /Inline \(merge\)/);
 assert.match(h.render(), /merged/);
});

test('Git split pairing keeps hunks/context separate, pads unequal changes, and handles pure adds/deletes', () => {
 const {splitDiff, parseDiff} = vm.runInNewContext(gitSource + '\n({splitDiff,parseDiff});', {fs,os,path,replaceControlCharacters:s=>s});
 const rows = splitDiff(parseDiff('@@ -1,4 +1,4 @@\n-old1\n-old2\n+new1\n context\n+only added\n@@ -10 +10 @@\n-only deleted\n'));
 assert.equal(rows[0].line.kind, 'hunk');
 assert.equal(rows[1].left.text, 'old1'); assert.equal(rows[1].right.text, 'new1');
 assert.equal(rows[2].left.text, 'old2'); assert.equal(rows[2].right, undefined);
 assert.equal(rows[3].left.text, 'context'); assert.equal(rows[3].right.text, 'context');
 assert.equal(rows[4].left, undefined); assert.equal(rows[4].right.text, 'only added');
 assert.equal(rows[5].line.kind, 'hunk');
 assert.equal(rows[6].left.text, 'only deleted'); assert.equal(rows[6].right, undefined);
});

test('Git split renderer respects real Unicode column widths and layout save errors keep the old mode', async t => {
 const utils = await import(`${bundledModules()}/@earendil-works/pi-tui/dist/index.js`);
 const h = setup(t, {}, {matchesKey: utils.matchesKey, truncateToWidth: utils.truncateToWidth,
  visibleWidth: utils.visibleWidth, replaceControlCharacters: utils.replaceControlCharacters,
  patchJson: () => { throw new Error('read only'); }}, true);
 h.tui.terminal.columns = 180;
 await h.open(); await gitStatus(h, ' M b.txt\0');
 h.component().handleInput('\x1b[B');
 h.calls.at(-1).callback(null, patch('中文 🌿 ' + 'x'.repeat(100))); await settle();
 h.component().handleInput('d');
 assert.match(h.render(), /Inline · d layout/);
 assert.match(h.notices.at(-1)[0], /Could not save diff layout/);
 const split = setup(t, {extensionPreferences: {'git-changes': {diffLayout: 'side-by-side'}}}, {
  matchesKey: utils.matchesKey, truncateToWidth: utils.truncateToWidth,
  visibleWidth: utils.visibleWidth, replaceControlCharacters: utils.replaceControlCharacters}, true);
 split.tui.terminal.columns = 180;
 await split.open(); await gitStatus(split, ' M b.txt\0'); split.component().handleInput('\x1b[B');
 split.calls.at(-1).callback(null, patch('中文 🌿 ' + 'x'.repeat(100))); await settle();
 for (const width of [8,24,60,90,104,180,200]) assert.ok(split.component().render(width).every(line => utils.visibleWidth(line) <= width));
 assert.match(split.render(), /Side by side/);
});

test('Git Zen expands the diff without changing the prior pane', async t => {
 const h = setup(t, {}, {}, true); h.tui.terminal.columns = 220;
 await h.open(); await gitStatus(h, ' M b.txt\0'); const c = h.component();
 c.handleInput('z'); assert.doesNotMatch(h.render(), /ZEN ·/);
 c.handleInput('down'); h.calls.at(-1).callback(null, patch('long diff', 100)); await settle();
 for (const pane of ['PREVIEW', 'DIFF']) {
  if (pane === 'DIFF') c.handleInput('right');
  c.handleInput('z'); const output = h.render();
  assert.doesNotMatch(output, /Source control/); assert.match(output, /^ {20}╭.*ZEN · b.txt/m);
  c.handleMouse({type: 'wheel', x: 23, y: 8, wheelDelta: 4}); assert.match(h.render(), /5–25/);
  if (pane === 'DIFF') {
   c.handleInput('d'); assert.match(h.render(), /Side by side/);
   h.tui.terminal.columns = 60; assert.match(h.render(), /ZEN · b.txt/); assert.match(h.render(), /Inline \(narrow\)/);
   assert.equal(h.options.overlayOptions().visible(60), true); h.tui.terminal.columns = 220; h.render();
  }
  c.handleInput('escape'); assert.match(h.render(), new RegExp(pane + ' · b.txt')); assert.match(h.render(), /5–25/);
  if (pane === 'PREVIEW') { c.handleInput('right'); c.handleInput('home'); c.handleInput('left'); }
 }
});

test('Explorer z fills the screen with a centered 180-column document and restores the previous pane', async t => {
 const h = setup(t); h.tui.terminal.columns = 200;
 fs.writeFileSync(path.join(h.root, 'b.txt'), Array.from({length: 1000}, (_, i) => `line ${i + 1}`).join('\n'));
 await h.open(); const c = h.component();
 c.handleInput('down'); h.render();
 c.handleInput('z');
 assert.equal(h.options.overlayOptions().width, 200);
 assert.equal(h.options.overlayOptions().maxHeight, 30);
 assert.equal(h.options.overlayOptions().margin, 0);
 const lines = h.render().split('\n');
 assert.equal(lines.length, 30);
 assert.ok(lines.every(line => line.length === 200));
 assert.ok([...lines.slice(0, 2), ...lines.slice(-2)].every(line => line.trim() === ''));
 assert.match(lines[2], /^ {6}ZEN · b.txt/); // 180 content columns + 7 gutter, centered
 assert.match(lines[3], /^ {6}   1 │ line 1/);
 assert.match(lines.at(-3), /1–24\/1000/);
 assert.doesNotMatch(lines.join('\n'), /Explorer ·|PREVIEW|folder/);
 assert.equal(h.reader(), undefined); // reuse the existing overlay
 c.handleInput('shift+down'); assert.match(h.render(), /6–29\/1000/);
 c.handleInput('pageDown'); assert.match(h.render(), /30–53\/1000/);
 c.handleInput('pageUp'); assert.match(h.render(), /6–29\/1000/);
 c.handleMouse({type: 'wheel', x: 0, wheelDelta: 3}); assert.match(h.render(), /9–32\/1000/);
 c.handleMouse({type: 'click', button: 'left', x: 5, y: 1}); // must not select the tree hidden behind Zen
 c.handleInput('z');
 assert.equal(h.options.overlayOptions().width, 200);
 assert.match(h.render(), /PREVIEW · b.txt/);
 assert.match(h.render(), /9–29\/1000/);
 c.handleInput('up'); assert.doesNotMatch(h.render(), /PREVIEW · b.txt/); // tree focus restored
 c.handleInput('down'); c.handleInput('right'); h.render(); c.handleInput('z'); h.render();
 c.handleInput('escape'); assert.match(h.render(), /READER · b.txt/); // reader focus restored
 assert.equal(h.closed(), 0);
 c.handleInput('escape'); assert.match(h.render(), /PREVIEW · b.txt/);
 c.handleInput('escape'); assert.equal(h.closed(), 1);
});

test('Zen preserves source-line position across reflow, scrolls to EOF, and Ctrl+F closes and resets it', async t => {
 const h = setup(t); h.tui.terminal.columns = 200;
 fs.writeFileSync(path.join(h.root, 'b.txt'), Array.from({length: 100}, (_, i) => `source ${i + 1}: ` + 'x'.repeat(220)).join('\n'));
 await h.open(); const c = h.component(); c.handleInput('down'); c.handleInput('right'); h.render();
 c.handleInput('shift+down'); c.handleInput('up'); const before = h.render();
 const firstSource = before.split('\n')[4].slice(42).match(/(\d+) │/)[1];
 c.handleInput('z');
 let lines = h.render().split('\n');
 assert.match(lines[3], new RegExp(`${firstSource} │ source ${firstSource}:`));
 assert.equal(lines[3].trimEnd().split('│ ')[1].length, 180);
 c.handleInput('z'); assert.match(h.render().split('\n')[4].slice(42), new RegExp(`${firstSource} │ source ${firstSource}:`));
 c.handleInput('z'); h.render(); c.handleInput('end');
 assert.match(h.render(), /source 100:/);
 c.handleInput('home'); assert.match(h.render(), /1–24\//);
 c.handleInput('ctrl+f'); assert.equal(h.closed(), 1); assert.ok(h.focusRestored());
 await h.open(); assert.match(h.render(), /Explorer ·/); assert.equal(h.options.overlayOptions().width, 200);
});

test('Zen ignores folders/unreadable files and remains navigable if its file disappears', async t => {
 for (const kind of ['folder', 'disabled', 'binary', 'large']) {
  const h = setup(t, kind === 'disabled' ? {extensionPreferences: {'file-explorer': {textReader: false}}} : {});
  if (kind === 'binary') fs.writeFileSync(path.join(h.root, 'b.txt'), Buffer.from([0,1,2]));
  if (kind === 'large') fs.writeFileSync(path.join(h.root, 'b.txt'), 'x'.repeat(2 * 1024 * 1024 + 1));
  await h.open(); if (kind !== 'folder') h.component().handleInput('down');
  h.component().handleInput('z'); assert.doesNotMatch(h.render(), /ZEN ·/);
  assert.equal(h.calls.length, 1); // never launch an external app
 }
 const h = setup(t); await h.open(); const c = h.component();
 c.handleInput('down'); h.render(); c.handleInput('z'); h.render();
 fs.unlinkSync(path.join(h.root, 'b.txt')); h.tick();
 assert.match(h.render(), /Select a file to preview/);
 c.handleInput('q'); assert.match(h.render(), /Explorer ·/); assert.equal(h.closed(), 0);
});

test('Zen handles real Unicode widths, tiny terminals, resize, Markdown styling and theme invalidation', async t => {
 const utils = await markdownUtils();
 let layouts = 0;
 class CountingMarkdown extends utils.Markdown { render(width) { layouts++; assert.ok(width <= 180); return super.render(width); } }
 const h = setup(t, {}, {...utils, Markdown: CountingMarkdown});
 fs.writeFileSync(path.join(h.root, 'a.md'), markdownFixture + '\n' + '中文 🌿 **wrapped paragraph** '.repeat(200));
 await h.open(); const c = h.component(); c.handleInput('down'); h.render(); c.handleInput('z');
 let output = h.render();
 assert.match(stripAnsi(output), /ZEN · a.md/);
 assert.ok(output.includes(utils.getMarkdownTheme().bold('strong emphasis')));
 assert.doesNotMatch(stripAnsi(output), /# A beautiful document/);
 const initial = layouts; c.handleInput('down'); h.render(); h.render(); assert.equal(layouts, initial);
 for (const columns of [240, 110, 80, 24, 8, 1]) for (const rows of [80, 30, 5, 2, 1]) {
  h.tui.terminal.columns = columns; h.tui.terminal.rows = rows;
  const options = h.options.overlayOptions();
  assert.equal(options.width, columns); assert.equal(options.maxHeight, rows);
  assert.equal(options.visible(columns), true); // Zen keeps working below the normal 90-column minimum
  const lines = c.render(columns);
  assert.equal(lines.length, rows);
  assert.ok(lines.every(line => utils.visibleWidth(line) === columns));
 }
 h.tui.terminal.columns = 120; h.tui.terminal.rows = 30;
 await markdownUtils('light'); c.invalidate(); c.handleInput('home'); output = h.render();
 assert.ok(output.includes(utils.getMarkdownTheme().heading(utils.getMarkdownTheme().bold(utils.getMarkdownTheme().underline('A beautiful document')))));
 c.handleInput('left'); assert.match(h.render(), /PREVIEW · a.md/);
});

test('real fullscreen compositor masks the conversation and dock in Zen, then restores the explorer bounds', async t => {
 const utils = await import(`${bundledModules()}/@earendil-works/pi-tui/dist/index.js`);
 const h = setup(t, {}, {truncateToWidth: utils.truncateToWidth, visibleWidth: utils.visibleWidth, wrapTextWithAnsi: utils.wrapTextWithAnsi});
 const terminal = Object.assign(h.tui.terminal, {kittyProtocolActive: false, start(){}, stop(){}, write(){}, hideCursor(){}, showCursor(){}, moveBy(){}, clearLine(){}, clearFromCursor(){}, clearScreen(){}});
 const renderer = new utils.TuiAltScreen(terminal, false);
 t.after(() => renderer.stop());
 renderer.addChild(new utils.Text('PRIVATE_CONVERSATION\nPRIVATE_INPUT_DOCK', 0, 0));
 fs.writeFileSync(path.join(h.root, 'b.txt'), 'DOCUMENT_CONTENT\n' + 'x'.repeat(220));
 await h.open(); const c = h.component(); c.handleInput('down');
 const overlay = renderer.showOverlay(c, h.options.overlayOptions());
 renderer.start(); renderer.renderNow();
 assert.equal(overlay.getBounds().width, terminal.columns);
 c.handleInput('z');
 for (const [columns, rows] of [[120,30], [240,80], [65,20]]) {
  terminal.columns = columns; terminal.rows = rows;
  renderer.renderNow();
  const bounds = overlay.getBounds();
  assert.equal(bounds.row, 0); assert.equal(bounds.col, 0);
  assert.equal(bounds.width, columns); assert.equal(bounds.height, rows);
  const screen = stripAnsi(renderer.getScreenLines().join('\n'));
  assert.match(screen, /ZEN · b.txt/); assert.match(screen, /DOCUMENT_CONTENT/);
  assert.doesNotMatch(screen, /PRIVATE_CONVERSATION|PRIVATE_INPUT_DOCK|Explorer ·/);
 }
 terminal.columns = 120; terminal.rows = 30;
 c.handleInput('escape'); renderer.renderNow();
 assert.equal(overlay.getBounds().width, 120);
 assert.match(stripAnsi(renderer.getScreenLines().join('\n')), /Explorer ·/);
 overlay.hide();
});

test('native fullscreen selection and Markdown link clicks work in both the preview and Zen reader', async t => {
 const utils = await import(`${bundledModules()}/@earendil-works/pi-tui/dist/index.js`);
 const capabilities = utils.getCapabilities();
 utils.setCapabilities({...capabilities, hyperlinks: true});
 t.after(() => utils.setCapabilities(capabilities));
 const markdown = await markdownUtils();
 for (const kind of ['txt', 'md']) {
  const h = setup(t, {}, markdown);
  fs.writeFileSync(path.join(h.root, `a.${kind}`), 'SelectMe\n\n[Documentation](https://example.com/reader)');
  const terminal = Object.assign(h.tui.terminal, {kittyProtocolActive: false, start(){}, stop(){}, write(){}, hideCursor(){}, showCursor(){}, moveBy(){}, clearLine(){}, clearFromCursor(){}, clearScreen(){}});
  const copied = [], opened = [];
  const renderer = new utils.TuiAltScreen(terminal, false, undefined, {copyOnSelect: false,
   copySelection: async text => { copied.push(text); return true; }, openUrl: url => opened.push(url)});
  t.after(() => renderer.stop());
  renderer.addChild(new utils.Text('Conversation behind reader', 0, 0));
  await h.open(); const c = h.component(); c.handleInput('down');
  const overlay = renderer.showOverlay(c, h.options.overlayOptions()); renderer.start();
  const point = text => {
   const lines = renderer.getScreenLines();
   const y = lines.findIndex(line => line.includes(text)); assert.ok(y >= 0, text);
   return {x: utils.visibleWidth(lines[y].slice(0, lines[y].indexOf(text))), y};
  };
  const mouse = (button, p, release = false) => renderer.handleMouseEvent({button, ...p, release});
  const select = async text => {
   renderer.resetTextSelection();
   const start = point(text), end = {...start, x: start.x + text.length - 1};
   mouse(0, start); mouse(32, end); mouse(0, end, true);
   assert.ok(renderer.hasActiveSelection());
   assert.equal(await renderer.copyActiveSelectionToClipboard(), true);
   assert.equal(copied.at(-1), text);
  };
  for (const zen of [false, true]) {
   if (zen) c.handleInput('z');
   renderer.renderNow(); await select('SelectMe');
   if (kind === 'md') {
    renderer.renderNow(); await select('Documentation'); // dragging a link selects instead of opening
    assert.equal(opened.length, zen ? 1 : 0);
    renderer.resetTextSelection(); renderer.renderNow();
    const link = point('Documentation'); mouse(0, link); mouse(0, link, true);
    assert.equal(opened.at(-1), 'https://example.com/reader');
    assert.equal(opened.length, zen ? 2 : 1);
   }
   assert.equal(h.closed(), 0);
   assert.equal(h.editorText(), ''); // no focus stealing or accidental file reference
  }
  overlay.hide();
 }
});

// ---------- Lane B: tree guides, breadcrumb ribbon, wide preview header, image preview ----------

const nestedTree = (h) => {
	fs.mkdirSync(path.join(h.root, "folder", "sub"), { recursive: true });
	fs.writeFileSync(path.join(h.root, "folder", "sub", "deep.txt"), "deep");
	fs.writeFileSync(path.join(h.root, "folder", "x.txt"), "x");
};

test("tree guides draw rails and corners in two columns per level; title is a breadcrumb of the selected folder", async t => {
	const h = setup(t);
	nestedTree(h);
	await h.open();
	const c = h.component();
	c.handleInput("right"); // expand folder
	c.handleInput("down"); c.handleInput("right"); // expand folder/sub
	c.handleInput("down"); // folder/sub/deep.txt
	const lines = h.render().split("\n").map(l => l.slice(0, 40));
	const at = name => lines.find(l => l.includes(name));
	assert.match(at("folder/"), /^│  ▾ folder\/ /);
	assert.match(at("sub/"), /^│  ├╴▾ sub\/ /);
	assert.match(at("deep.txt"), /^│  │ └╴  deep\.txt /, "rail continues because x.txt follows sub/");
	assert.match(at("x.txt"), /^│  └╴  x\.txt /);
	assert.match(at("b.txt"), /^│    b\.txt /, "top level has no guides");
	assert.match(lines[3], /│ Explorer · pi-explorer-t.* › … › sub │/, "middle crumbs collapse, the root name shortens, the current folder stays");
	c.handleInput("home");
	assert.match(h.render().split("\n")[3], new RegExp(`Explorer · ${path.basename(h.root)} +│`), "root-level selection shows only the root crumb");
	c.handleInput("down");
	assert.match(h.render().split("\n")[3], /Explorer · pi-explorer-test\S* › folder +│/);
});

test("coloured themes step guides and ribbon through the frame bands; long paths elide the middle", async t => {
	const utils = await import(`${bundledModules()}/@earendil-works/pi-tui/dist/index.js`);
	const { getThemeByName } = await import(`${bundledModules()}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
	const theme = getThemeByName("dark");
	const { matchesKey: _keys, ...rest } = utils; // keep the harness's plain key names
	const h = setup(t, {}, { ...rest, theme });
	const deep = path.join(h.root, "folder", "alpha-long-name", "beta-long-name", "gamma-long-name");
	fs.mkdirSync(deep, { recursive: true });
	fs.writeFileSync(path.join(deep, "leaf.txt"), "leaf");
	await h.open();
	const c = h.component();
	for (let i = 0; i < 4; i++) { c.handleInput("right"); c.handleInput("down"); }
	const out = c.render(120);
	for (const line of out) assert.ok(utils.visibleWidth(line) <= 120);
	const plain = out.map(stripAnsi);
	const title = plain[3].slice(0, 40);
	assert.match(title, /Explorer · .*… .*gamma-long/, title);
	const leftTitle = out[3].slice(0, out[3].indexOf("│", out[3].indexOf("│") + 1));
	assert.ok(!/38;2;|48;2;/.test(leftTitle), "ribbon uses xterm-256 bands only");
	assert.ok((leftTitle.match(/48;5;\d+/g) ?? []).length >= 3, "one background band per crumb");
	const connector = depth => out.slice(4).find(l => stripAnsi(l).slice(0, 40).includes(["alpha", "beta", "gamma", "leaf"][depth - 1]))
		.match(/38;5;(\d+)m└╴/)[1];
	const bands = new Set([1, 2, 3, 4].map(connector));
	assert.equal(bands.size, 4, `guides change colour by depth: ${[...bands]}`);
});

const PNG_QUAD = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAB3RJTUUH6gsWCzUXVB4DhgAAAEBJREFUSMdjfGCgwEAKcJhAmnomklSTAUYtGLVg1IJRC0YtoAZgcRA4QJKGCwYCg8sHoxaMWjBqwagFoxZQAwAA3SkEgqFa3tMAAAAASUVORK5CYII=", "base64");
test("PNG/JPEG files preview as half-block pictures decoded in the background; bad images explain themselves", async t => {
	const utils = await import(`${bundledModules()}/@earendil-works/pi-tui/dist/index.js`);
	const h = setup(t, {}, { truncateToWidth: utils.truncateToWidth, visibleWidth: utils.visibleWidth, wrapTextWithAnsi: utils.wrapTextWithAnsi, colorToRgb: utils.colorToRgb });
	fs.writeFileSync(path.join(h.root, "c-pic.png"), PNG_QUAD);
	fs.writeFileSync(path.join(h.root, "d-bad.jpg"), "not really a jpeg");
	await h.open();
	const c = h.component();
	c.handleInput("down"); c.handleInput("down"); // folder, b.txt, c-pic.png
	assert.match(stripAnsi(h.render()), /Decoding image…/);
	const until = async (re) => {
		for (let i = 0; i < 400 && !re.test(stripAnsi(h.render())); i++) await new Promise(r => setTimeout(r, 5));
		return h.render();
	};
	const shown = await until(/PNG · 32×32/);
	const plain = stripAnsi(shown);
	assert.match(plain, /PREVIEW · c-pic\.png/);
	assert.match(plain, /PNG · 32×32 · 140 B/);
	assert.match(plain, /[▀▄█]{10,}/, "picture rows");
	assert.ok(/\x1b\[38;5;\d+m/.test(shown) && !/38;2;/.test(shown), "stepped xterm-256 colour");
	for (const line of c.render(120)) assert.ok(utils.visibleWidth(line) <= 120);
	c.handleInput("down");
	assert.match(stripAnsi(await until(/Image preview unavailable/)), /Image preview unavailable \(not a PNG or JPEG file\) · press o/);
	c.handleInput("up");
	assert.match(stripAnsi(h.render()), /PNG · 32×32/, "decoded images are cached");
	h.tui.terminal.columns = 100; // narrow preview pane: facts move to the position row
	assert.match(stripAnsi(c.render(100).join("\n")), /PREVIEW · c-pic\.png[\s\S]*· PNG · 32×32/);
	c.handleInput("escape");
	assert.equal(h.closed(), 1);
});

test('Git wraps long code without losing the tail in inline and split previews', async t => {
	const h = setup(t, {}, {}, true);
	h.tui.terminal.columns = 180;
	await h.open(); await gitStatus(h, ' M b.txt\0');
	h.component().handleInput('down');
	h.calls.at(-1).callback(null, patch('x'.repeat(240) + 'TAIL')); await settle();
	assert.match(h.render(), /TAIL/);
	h.component().handleInput('d');
	assert.match(h.render(), /Side by side/);
	assert.match(h.render(), /TAIL/);
});

test('Git folders start expanded, fold independently across status groups and survive refresh', async t => {
	const h = setup(t, {}, {}, true);
	const status = 'M  src/lib/staged.ts\0 M src/lib/work.ts\0 M root.txt\0';
	await h.open(); await gitStatus(h, status);
	const key = k => h.component().handleInput(k);
	assert.match(h.render(), /▾ src\/[\s\S]*▾ lib\/[\s\S]*staged\.ts/);
	key('down'); key('return');
	assert.doesNotMatch(h.render(), /staged\.ts/);
	assert.match(h.render(), /work\.ts/);
	h.tick(); await gitStatus(h, status);
	assert.doesNotMatch(h.render(), /staged\.ts/);
	key('c');
	assert.doesNotMatch(h.render(), /work\.ts|lib\//);
	assert.match(h.render(), /root\.txt/);
	key('C'); // uppercase is unbound
	assert.doesNotMatch(h.render(), /work\.ts|lib\//);
	key('c'); key('right'); key('right');
	assert.equal(h.calls.at(-1).args.at(-1), 'src/lib/staged.ts');
	key('left'); key('left');
	assert.doesNotMatch(h.render(), /staged\.ts/);
	assert.match(h.render(), /work\.ts/);
});

test('Git v toggles the file list without losing the selected diff or unrelated folds', async t => {
	const h = setup(t, {}, {}, true);
	const status = 'MM src/lib/main.ts\0 M tests/main.ts\0';
	await h.open(); await gitStatus(h, status);
	const key = k => h.component().handleInput(k);
	const left = () => h.component().render(120).map(line => line.slice(0, 40)).join('\n');
	key('c'); // all folders folded
	key('down'); key('v'); // a folder maps to its status group
	assert.match(left(), /▸▾ STAGED CHANGES/);
	assert.doesNotMatch(left(), /▸ src\/|▾ lib\//);
	assert.match(left(), /main.ts · tests/);
	key('down'); // staged version, not working copy of the same path
	assert.ok(h.calls.at(-1).args.includes('--cached'));
	h.calls.at(-1).callback(null, patch('staged content')); await settle();
	const reads = h.calls.length;
	key('v');
	assert.match(h.render(), /staged content/);
	assert.match(left(), /▾ src\/[\s\S]*▾ lib\/[\s\S]*main.ts/);
	assert.match(left(), /▸ tests\//);
	key('v');
	assert.equal(h.calls.length, reads);
	key('right'); key('v'); // not a diff-pane shortcut
	assert.match(left(), /main.ts · tests/);
	h.tick(); await gitStatus(h, status);
	assert.match(left(), /main.ts · tests/);
	assert.ok(h.calls.at(-1).args.includes('--cached'));
});
