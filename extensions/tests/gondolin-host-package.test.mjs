import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { FsRpcService, RealFSProvider } from "../gondolin/node_modules/@earendil-works/gondolin/dist/src/index.js";
import { WorkspaceDependenciesProvider } from "../gondolin/workspace-deps.ts";
import { clearPerms, permNames, setMacCommandMode, setPermGrants } from "../shared/perms.ts";

let session = 0;

const install = path.join(homedir(), ".pi/agent/install");
const modules = process.env.PI_NODE_MODULES ?? path.join(install, "releases", readFileSync(path.join(install, "current-version"), "utf8").trim(), "node_modules");
const { createJiti } = createRequire(path.join(modules, "jiti/package.json"))("jiti");
const { registerHostPackageTool, macGitArgs, macGitReadSandbox, registerHostGitTool } = await createJiti(import.meta.url, { alias: {
	typebox: path.join(modules, "typebox/build/index.mjs"),
	"@earendil-works/pi-ai": path.join(modules, "@earendil-works/pi-ai/dist/index.js"),
	"@earendil-works/pi-tui": path.join(modules, "@earendil-works/pi-tui/dist/index.js"),
} }).import("../gondolin/host-package.ts");

function temp(t) {
	const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "gondolin-package-test-")));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function packageTool(t, choose, git = false) {
	const dir = temp(t);
	const cwd = path.join(dir, "workspace");
	const bin = path.join(dir, "bin");
	mkdirSync(cwd);
	mkdirSync(bin);
	const env = { PATH: process.env.PATH, GONDOLIN_TEST_SECRET: process.env.GONDOLIN_TEST_SECRET };
	process.env.PATH = bin;
	process.env.GONDOLIN_TEST_SECRET = "should not inherit";
	t.after(() => {
		for (const [key, value] of Object.entries(env)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});
	writeFileSync(path.join(bin, git ? "git" : "pnpm"), `#!${process.execPath}\nconst fs = require('node:fs');
fs.writeFileSync('ran', JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), leaked: 'GONDOLIN_TEST_SECRET' in process.env }));
if (process.argv.includes('lots')) process.stdout.write('a'.repeat(50000) + 'output end');
if (process.argv.includes('fail')) process.exitCode = 7;
`, { mode: 0o700 });
	let tool;
	let shutdown;
	const prompts = [];
	(git ? registerHostGitTool : registerHostPackageTool)({ registerTool: (value) => { tool = value; }, on: (_name, fn) => { shutdown = fn; } }, cwd, () => {});
	const id = `host-package-test-${++session}`;
	const ctx = { hasUI: true, mode: "tui", sessionManager: { getSessionId: () => id }, ui: { select: async (...args) => { prompts.push(args); return choose(...args); } } };
	t.after(() => clearPerms(ctx));
	return {
		cwd, prompts, ctx, shutdown,
		run: (signal, args = [], params = {}) => tool.execute("test", { manager: "pnpm", command: "exec", args, ...params }, signal, undefined, ctx),
		ran: () => existsSync(path.join(cwd, "ran")),
	};
}

test("Mac package command confirms exact literal args each time and returns host status", async (t) => {
	let approvals = 0;
	const state = packageTool(t, () => ++approvals === 1 ? "Run once on Mac" : "Do not run");
	const args = ["prettier", "file with spaces", "$(echo literal);", "lots", "fail"];
	const result = await state.run(undefined, args);
	assert.deepEqual(JSON.parse(readFileSync(path.join(state.cwd, "ran"), "utf8")), { cwd: state.cwd, args: ["exec", ...args], leaked: false });
	assert.ok(state.prompts[0][0].includes(JSON.stringify(["pnpm", "exec", ...args])));
	assert.ok(state.prompts[0][0].includes(state.cwd));
	assert.equal(state.prompts[0][1][0], "Do not run");
	assert.equal(result.isError, true);
	assert.equal(result.details.code, 7);
	assert.match(result.content[0].text, /Output shortened/);
	assert.match(result.content[0].text, /output end$/);
	assert.ok(result.content[0].text.length < 33000);
	await assert.rejects(state.run(), /not approved/);
	assert.equal(state.prompts.length, 2);
});

test("denied, non-interactive, invalid and already-cancelled calls do not spawn", async (t) => {
	const state = packageTool(t, () => undefined);
	await assert.rejects(state.run(), /not approved/);
	await assert.rejects(state.run(AbortSignal.abort()), /abort/i);
	await assert.rejects(state.run(undefined, ["has\na newline"]), /Invalid/);
	await assert.rejects(state.run(undefined, [], { manager: "/bin/sh" }), /Invalid/);
	state.ctx.mode = "rpc";
	await assert.rejects(state.run(), /Pi terminal/);
	assert.equal(state.prompts.length, 1);
	assert.equal(state.ran(), false);
});

test("Mac package commands still ask with all regular grants and Mac Git reads on", async (t) => {
	const state = packageTool(t, () => "Do not run");
	setPermGrants(state.ctx, permNames);
	setMacCommandMode(state.ctx, "mac-git-read", "On");
	await assert.rejects(state.run(), /not approved/);
	assert.equal(state.prompts.length, 1);
	assert.equal(state.ran(), false);
});

test("one approval at a time; shutdown invalidates a pending approval", async (t) => {
	let approve;
	const state = packageTool(t, () => new Promise(resolve => { approve = resolve; }));
	const pending = assert.rejects(state.run(), /abort/i);
	await assert.rejects(state.run(), /already pending/);
	state.shutdown();
	approve("Run once on Mac");
	await pending;
	assert.equal(state.ran(), false);
});

test("Mac Git builds only fixed read actions and safe literal write arguments", () => {
	assert.deepEqual(macGitArgs("commit", "-m literal").args.slice(-3), ["commit", "-m", "-m literal"]);
	assert.equal(macGitArgs("push", undefined, "team/main").args.at(-1), "HEAD:refs/heads/team/main");
	for (const branch of ["--force", "main:other", "../main", "main//x", "x.lock/main"]) {
		assert.throws(() => macGitArgs("push", undefined, branch), /destination branch/);
	}
	assert.throws(() => macGitArgs("diff", "--ext-diff"), /Unexpected/);
	assert.ok(macGitArgs("diff").args.includes("--no-textconv"));
	assert.ok(macGitArgs("status").args.includes("core.fsmonitor=false"));
	assert.match(macGitReadSandbox('/absolute/git'), /deny file-write.*deny network.*deny process-fork.*deny process-exec/);
});

test("Mac Git commit and push each need approval, independent of grants and read mode", async (t) => {
	let approvals = 0;
	const state = packageTool(t, (_prompt, options) => ++approvals === 1 ? options[1] : options[0], true);
	setPermGrants(state.ctx, permNames);
	setMacCommandMode(state.ctx, "mac-git-read", "On");
	await state.run(undefined, [], { action: "commit", message: "Mac test" });
	assert.deepEqual(JSON.parse(readFileSync(path.join(state.cwd, "ran"), "utf8")).args, ["--no-pager", "commit", "-m", "Mac test"]);
	await assert.rejects(state.run(undefined, [], { action: "push", branch: "main" }), /not approved/);
	assert.deepEqual(state.prompts[1][1], ["Do not run", "Push once to origin/main"]);
	assert.equal(state.prompts.length, 2);
});

test("Mac package and Git approvals use the shared permission panel and default to no", async (t) => {
	const { getThemeByName } = await import(path.join(modules, "@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js"));
	for (const git of [false, true]) {
		await t.test(git ? "Git commit" : "Package command", async (t) => {
			const state = packageTool(t, () => assert.fail("Native dialog should not be used"), git);
			let cancel;
			let calls = 0;
			state.ctx.ui.custom = (factory, options) => new Promise(resolve => {
				assert.equal(options.blocked.kind, "permission");
				const host = { terminal: { rows: 36, columns: 120 }, requestRender() {} };
				const keys = { matches: (data, id) => data === ({ 'tui.select.confirm': '\r', 'tui.select.cancel': '\x1b' })[id] };
				let panel;
				panel = factory(host, getThemeByName("dark"), keys, value => { panel.dispose?.(); resolve(value); });
				const screen = panel.render(120).join("\n").replace(/\x1b\[[0-9;]*m/g, "");
				// The macOS temp path wraps inside the shared card's capped width.
				assert.match(screen, /Folder:/);
				assert.ok(screen.includes(path.basename(path.dirname(state.cwd))));
				assert.match(screen, git ? /a test commit/ : /pnpm.*exec.*prettier/);
				if (++calls === 1) panel.handleInput("\r"); // decline is selected by default
				else cancel.abort();
			});
			const run = signal => state.run(signal, ["prettier"], { action: "commit", message: "a test commit" });
			await assert.rejects(run(), /not approved/);
			cancel = new AbortController();
			await assert.rejects(run(cancel.signal), /abort/i);
			assert.equal(calls, 2);
			assert.equal(state.ran(), false);
		});
	}
});

test("shared node_modules blocks RPC mutation without blocking reads or source edits", async (t) => {
	const dir = temp(t);
	mkdirSync(path.join(dir, "packages/app/node_modules"), { recursive: true });
	writeFileSync(path.join(dir, "packages/app/node_modules/dep"), "mac content");
	symlinkSync("packages/app/node_modules", path.join(dir, "alias"));
	const provider = new WorkspaceDependenciesProvider(new RealFSProvider(dir), dir);
	const rpc = new FsRpcService(provider);
	t.after(() => rpc.close());
	const request = async (op, req) => (await rpc.handleRequest({ v: 1, t: "fs_request", id: 1, p: { op, req } })).p;
	let parent_ino = 1;
	for (const name of ["packages", "app", "node_modules"]) {
		const lookup = await request("lookup", { parent_ino, name });
		assert.equal(lookup.err, 0);
		parent_ino = lookup.res.entry.ino;
	}
	const entry = (await request("lookup", { parent_ino, name: "dep" })).res.entry;
	assert.equal((await request("open", { ino: entry.ino, flags: 0 })).err, 0);
	for (const [op, req] of [
		["open", { ino: entry.ino, flags: 2 }],
		["open", { ino: entry.ino, flags: 512 }],
		["create", { parent_ino, name: "new", flags: 2 }],
		["unlink", { parent_ino, name: "dep" }],
		["rename", { old_parent_ino: parent_ino, old_name: "dep", new_parent_ino: 1, new_name: "moved" }],
	]) {
		const result = await request(op, req);
		assert.equal(result.err, 30, JSON.stringify(result));
	}
	for (const mutate of [() => provider.open("/alias/dep", "w"), () => provider.mkdir("/alias/new"), () => provider.symlink("target", "/alias/link"), () => provider.mkdir("/NODE_MODULES"), () => provider.truncate("/alias/dep", 0)]) {
		await assert.rejects(mutate, { code: "EROFS" });
	}
	const file = await provider.open("/source.txt", "w");
	await file.writeFile("edit");
	await file.close();
	await provider.rename("/source.txt", "/edited.txt");
	assert.equal(readFileSync(path.join(dir, "edited.txt"), "utf8"), "edit");
	assert.equal(readFileSync(path.join(dir, "packages/app/node_modules/dep"), "utf8"), "mac content");
});
