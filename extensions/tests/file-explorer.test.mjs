import assert from "node:assert/strict";
import * as fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import vm from "node:vm";

// Exercise the real extension with a fake terminal, clock and Git process runner.
const source = stripTypeScriptTypes(fs.readFileSync(new URL("../file-explorer.ts", import.meta.url), "utf8"))
	.replace(/^import .*;\n/gm, "")
	.replace("export default function fileExplorer", "function fileExplorer");

const gitSource = stripTypeScriptTypes(fs.readFileSync(new URL("../git-changes.ts", import.meta.url), "utf8"))
	.replace(/^import .*;\n/gm, "")
	.replace("export default function gitChanges", "function gitChanges");

const panelSource = stripTypeScriptTypes(fs.readFileSync(new URL('../shared/panel.ts', import.meta.url), 'utf8'))
 .replace(/^import .*;\n/gm, '').replace(/export (const|function) /g, '$1 ');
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
	const theme = { fg: (_c, s) => s, bg: (_c, s) => s, bold: s => s, style: s => s, underline: (s) => `<selected>${s}</selected>` };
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
		os, path, process, AbortController,
		matchesKey: (data, key) => data === key,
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
		render: () => component.render(200).join("\n"),
		hide: (v) => hidden = v, blur: () => focused = false, renders: () => renders,
		closed: () => closed, focusRestored: () => !focused && restoredTarget === editor };
}

for (const gitPanel of [false, true]) {
	test(`Escape closes focused ${gitPanel ? 'Git changes' : 'file explorer'} panel and restores editor focus`, async (t) => {
		const h = setup(t, {}, {}, gitPanel);
		await h.open();
		assert.equal(h.timers.size, 1);
		assert.equal(h.options.overlayOptions().anchor, 'center');
		assert.equal(h.options.overlayOptions().width, 120);
		for (const rows of [12,30,80]) {
			h.tui.terminal.rows = rows;
			const rendered = h.component().render(160);
			assert.ok(rendered.length <= Math.min(45, rows - 2));
			assert.ok(rendered.every(line => line.length <= 120));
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

test("attached preview follows selection; left scrolls and right restores browser selection", async (t) => {
	const h = setup(t);
	fs.writeFileSync(path.join(h.root, "b.txt"), Array.from({length: 1000}, (_, i) => `line ${i + 1}`).join("\n"));
	fs.writeFileSync(path.join(h.root, "c.txt"), "another preview");
	await h.open();
	const component = h.component();
	component.handleInput("down");
	assert.match(h.render(), /line 1/); // no o/Enter needed
	assert.equal(h.reader(), undefined); // exactly one overlay
	component.handleInput("left");
	assert.match(h.render(), /READER/);
	component.handleInput("down");
	assert.match(h.render(), /2–15\/1000/);
	component.handleInput("shift+down");
	assert.match(h.render(), /7–20\/1000/);
	component.handleInput("shift+up");
	assert.match(h.render(), /2–15\/1000/);
	component.handleInput("pageDown");
	assert.match(h.render(), /16–29\/1000/);
	component.handleInput("pageUp");
	component.handleInput("end");
	assert.match(h.render(), /987–1000\/1000/);
	component.handleInput("shift+down");
	assert.match(h.render(), /987–1000\/1000/);
	component.handleInput("right");
	assert.match(h.render(), /PREVIEW/);
	assert.match(h.render(), /987–1000\/1000/); // focus change preserves offset
	component.handleInput("return");
	assert.equal(h.editorText(), "@b.txt ");
	component.handleInput("down");
	assert.match(h.render(), /another preview/);
	assert.doesNotMatch(h.render(), /line 987/);
	component.handleInput("left");
	component.handleInput("escape");
	assert.equal(h.closed(), 0);
	component.handleInput("escape");
	assert.equal(h.closed(), 1);
});

test("real terminal utilities render Unicode within bounds and recognize modified arrows", async (t) => {
	const releases = path.join(os.homedir(), '.pi/agent/install/releases');
	const modules = process.env.PI_NODE_MODULES ?? path.join(releases,
		fs.readdirSync(releases).sort((a,b) => a.localeCompare(b, undefined, {numeric:true})).at(-1), 'node_modules');
	const utils = await import(`${modules}/@earendil-works/pi-tui/dist/index.js`);
	const h = setup(t, {}, {matchesKey: utils.matchesKey, truncateToWidth: utils.truncateToWidth,
		visibleWidth: utils.visibleWidth, wrapTextWithAnsi: utils.wrapTextWithAnsi});
	fs.writeFileSync(path.join(h.root, "b.txt"), Array.from({length: 100}, () => '中文 🌿 hello ' + 'x'.repeat(120)).join('\n'));
	await h.open();
	h.component().handleInput('\x1b[B');
	h.component().handleInput('\x1b[D');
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
	reader.handleInput('\x1b[C');
	assert.match(reader.render(110).join('\n'), /PREVIEW/);
	assert.equal(h.reader(), undefined);
});

test("mouse selects files without another overlay, preview wheel is independent, resize clamps", async (t) => {
	const h = setup(t);
	fs.writeFileSync(path.join(h.root, "b.txt"), Array.from({length: 100}, (_, i) => `mouse line ${i + 1}`).join("\n"));
	await h.open();
	h.render();
	h.component().handleMouse({type: "click", button: "left", x: 90, y: 3});
	assert.match(h.render(), /mouse line 1/);
	assert.equal(h.reader(), undefined);
	h.component().handleMouse({type: "wheel", x: 2, wheelDelta: 3});
	assert.match(h.render(), /4–17\/100/);
	h.component().handleInput("left");
	h.component().handleInput("end");
	h.tui.terminal.rows = 24;
	assert.match(h.render(), /87–94\/100/);
	h.component().handleInput("end");
	assert.match(h.render(), /93–100\/100/);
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
