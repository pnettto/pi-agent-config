import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import vm from "node:vm";

const install = process.env.PI_TEST_INSTALL ?? join(homedir(), ".pi/agent/install");
const version = readFileSync(join(install, "current-version"), "utf8").trim();
const modules = join(install, "releases", version, "node_modules/@earendil-works");
const { Markdown, visibleWidth } = await import(pathToFileURL(join(modules, "pi-tui/dist/index.js")));
const { getMarkdownTheme, initTheme } = await import(pathToFileURL(join(modules, "pi-coding-agent/dist/modes/interactive/theme/theme.js")));
initTheme("dark", false);
const { jiti } = await import('./visual-fixtures.mjs');
const { aroundMarkdownRender } = await jiti.import('../shared/markdown-render.ts');
const source = stripTypeScriptTypes(readFileSync(new URL("../prose-width.ts", import.meta.url), "utf8"))
	.replace(/^import .*;\n/gm, "")
	.replace("export default function proseWidth", "function proseWidth");

function setup(t, mode = "tui", settings = {}) {
	const handlers = new Map();
	let transformer, surfaces;
	const original = Markdown.prototype.render;
	vm.runInNewContext(source + "\nproseWidth;", { Markdown, aroundMarkdownRender })({
		on: (name, handler) => handlers.set(name, handler),
		getSettings: () => settings,
		registerMarkdownTransformer: (fn, options) => { transformer = fn; surfaces = options.messageTypes; },
	});
	handlers.get("session_start")({}, { mode, ui: { notify() {} } });
	t.after(() => handlers.get("session_shutdown")());
	return {
		original, handlers,
		markdown(text, surface = "assistant", padding = 1) {
			return new Markdown(text, padding, 0, getMarkdownTheme(), undefined, {
				transform: (text) => surfaces.includes(surface) ? transformer(text) : text,
			});
		},
	};
}
const prose = "This is a deliberately long paragraph with bold **formatting**, inline `code`, and readable words. ".repeat(12);
const widths = (lines) => lines.map((line) => visibleWidth(line.trimEnd()));

test("real renderer caps prose, preserves original text, and adapts on resize", (t) => {
	const h = setup(t);
	const md = h.markdown(prose);
	for (const terminal of [160, 62, 120, 25, 160]) {
		const lines = md.render(terminal);
		assert.ok(widths(lines).every((n) => n <= Math.min(81, terminal)));
		assert.ok(lines.length > 3);
		assert.equal(md.text, prose);
		assert.deepEqual(md.render(terminal), lines); // cached renders
	}
});

test("streaming updates, thinking, Unicode, lists and quotes obey the limit", (t) => {
	const h = setup(t);
	for (const surface of ["assistant", "assistant-thinking"]) {
		const md = h.markdown("", surface);
		for (const text of [prose.slice(0, 60), prose, "- " + prose, "> " + prose, "界🙂é ".repeat(100)]) {
			md.setText(text);
			assert.ok(widths(md.render(160)).every((n) => n <= 81));
		}
	}
});

test("top-level code and tables may exceed 80; subsequent prose still wraps", (t) => {
	const h = setup(t);
	const code = "x".repeat(110);
	const table = `| Column A | Column B |\n| --- | --- |\n| ${"word ".repeat(16)} | ${"word ".repeat(16)} |`;
	for (const block of ["```text\n" + code + "\n```", table]) {
		const md = h.markdown(block + "\n\n" + prose);
		const lines = md.render(160);
		assert.ok(widths(lines).some((n) => n > 81));
		assert.ok(widths(lines.slice(-5)).every((n) => n <= 81));
		assert.ok(widths(lines).every((n) => n <= 160));
	}
});

test("user and unrelated Markdown stay full width; shutdown restores methods", (t) => {
	const h = setup(t);
	assert.ok(widths(h.markdown(prose, "user").render(160)).some((n) => n > 81));
	h.handlers.get("session_shutdown")();
	assert.equal(Markdown.prototype.render, h.original);
	assert.ok(widths(h.markdown(prose).render(160)).some((n) => n > 81));
});

for (const columns of [80, 100, 120]) {
	test(`configured ${columns}-column width controls the real renderer`, (t) => {
		const h = setup(t, "tui", { extensionPreferences: { "prose-width": { columns } } });
		const measured = widths(h.markdown(prose).render(180));
		assert.ok(measured.every((n) => n <= columns + 1));
		assert.ok(measured.some((n) => n > columns - 10));
	});
}

test("Off leaves terminal width and prototype unchanged", (t) => {
	const h = setup(t, "tui", { extensionPreferences: { "prose-width": { columns: "off" } } });
	assert.equal(Markdown.prototype.render, h.original);
	assert.ok(widths(h.markdown(prose).render(160)).some((n) => n > 121));
});

test("invalid preferences fall back to 80 columns", (t) => {
	const h = setup(t, "tui", { extensionPreferences: { "prose-width": { columns: -1 } } });
	assert.ok(widths(h.markdown(prose).render(160)).every((n) => n <= 81));
});

test("non-TUI mode never patches the renderer", (t) => {
	const h = setup(t, "rpc");
	assert.equal(Markdown.prototype.render, h.original);
});
