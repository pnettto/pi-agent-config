import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import permissionGate, { formatCommandPreview } from "../permission-gate.ts";
import commitGate from "../commit-gate.ts";
import timeLimit from "../session-time-limit.ts";
import { parsePermEdits, parsePermsAllow, permAllows, revokePerm, setPermGrants } from "../shared/perms.ts";
import { resetRemovalSession } from "../shared/removal-session.ts";

let sessionNumber = 0;
function setup({ hasUI = true, select = async () => "No", signal } = {}) {
	const handlers = new Map();
	permissionGate({ on: (name, handler) => handlers.set(name, handler) });
	assert.ok(handlers.has("tool_call"), "gate must register in default Gondolin mode");
	const prompts = [];
	const sessionId = `permission-test-${++sessionNumber}`;
	const ctx = {
		sessionManager: { getSessionId: () => sessionId },
		hasUI,
		signal,
		ui: { select: async (...args) => { prompts.push(args); return select(...args); } },
	};
	const call = (command, toolName = "bash") => handlers.get("tool_call")(
		{ toolName, input: { command, timeout: 10 } }, ctx,
	);
	return { call, prompts, ctx, handlers };
}

const deletions = [
	"rm -- /workspace/jira-tasks-FLXA23.md",
	"rm file", "rm -i file", "rm -rf dir", "rm --recursive dir", "rm\tfile",
	"/bin/rm -- file", "'/usr/bin/rm' file", '"rm" file', "r''m file", "r\\m file",
	"r\\\nm file", "\\rm file", "command -- rm file", "exec rm file",
	"env -i PATH=/bin rm file", "busybox rm file", "timeout 10 rm file",
	"find . -name '*.tmp' -exec rm -- {} +", "printf '%s\\0' file | xargs -0 rm --",
	"bash -lc 'rm -- file'", 'sh -c "rm -- file"',
	`bash -c 'sh -c "rm -- file"'`, "eval 'rm -- file'",
	"pwd; rm -- file", "true && rm file", "false || rm file", "pwd\nrm file",
	"(rm file)", "{ rm file; }", "echo $(rm file)", "echo `rm file`",
	"if true; then rm file; fi", "for f in a b; do rm -- \"$f\"; done",
	"rm>log file", "rm<list file", "rm file &", "ssh host 'rm file'",
];

for (const command of deletions) {
	test(`requires approval: ${JSON.stringify(command)}`, async () => {
		const { call, prompts } = setup();
		assert.equal((await call(command)).block, true);
		assert.equal(prompts.length, 1);
		for (const line of command.split("\n")) assert.ok(prompts[0][0].includes(line), "show the entire original command");
		assert.deepEqual(prompts[0][1], ["No", "Yes, run it", "Allow in this session"]);
	});
}

for (const command of ["pwd", "ls -la", "git status", "rmdir empty", "echo farm", "touch rm.txt", "echo rm-helper", "python -c 'import os; os.unlink(\"file\")'", "node cleanup.js"]) {
	test(`outside rm tripwire: ${command}`, async () => {
		const { call, prompts } = setup();
		assert.equal(await call(command), undefined);
		assert.equal(prompts.length, 0);
	});
}

test("commit dialog session answer grants the shared commits permission", async () => {
	const handlers = new Map();
	const { ctx } = setup({ select: async () => "Yes, for the rest of this session" });
	commitGate({ on: (name, handler) => handlers.set(name, handler) });
	const event = { toolName: "bash", input: { command: "git commit -m test" } };
	assert.equal(await handlers.get("tool_call")(event, ctx), undefined);
	assert.equal(permAllows(ctx, "commits"), true);
	setPermGrants(ctx, []);
});

test("dangerous-shell item grants cover only that reason; /perms edits parse and validate", async () => {
	const state = setup();
	setPermGrants(state.ctx, ["dangerous-shell:force push"]);
	assert.equal(await state.call("git push --force"), undefined);
	assert.equal((await state.call("sudo ls")).block, true);
	revokePerm(state.ctx, "dangerous-shell", "force push");
	assert.equal((await state.call("git push --force")).block, true);
	assert.deepEqual(parsePermEdits("commits -accounts dangerous-shell:sudo"), { add: ["commits", "dangerous-shell:sudo"], remove: ["accounts"] });
	assert.match(parsePermEdits("tools").error, /Unknown permission/);
	assert.match(parsePermEdits("dangerous-shell:nope").error, /Unknown dangerous-shell item/);
});

for (const choice of ["No", undefined, "Yes", "Yes, for this session"]) {
	test(`fails closed for choice ${choice}`, async () => {
		assert.equal((await setup({ select: async () => choice }).call("rm file")).block, true);
	});
}

test("explicit approval is once only, never inferred from user intent", async () => {
	let count = 0;
	const { call, prompts } = setup({ select: async () => ++count === 1 ? "Yes, run it" : "No" });
	assert.equal(await call("rm file"), undefined);
	assert.equal((await call("rm file")).block, true);
	assert.equal(prompts.length, 2);
});

test("no UI blocks without attempting a prompt", async () => {
	const { call, prompts } = setup({ hasUI: false });
	assert.equal((await call("rm file")).block, true);
	assert.equal(prompts.length, 0);
});

test("UI failure and aborted approval fail closed", async () => {
	assert.equal((await setup({ select: async () => { throw Error("disconnected"); } }).call("rm file")).block, true);
	assert.equal((await setup({ select: async () => "Yes, run it", signal: AbortSignal.abort() }).call("rm file")).block, true);
});

test("gate registers regardless of host/VM opt-out flags and environment", async () => {
	const previousArgv = process.argv;
	const previousEnv = process.env.PI_NO_GONDOLIN;
	try {
		for (const [env, flags] of [[undefined, []], ["1", []], ["true", []], ["yes", []], [undefined, ["--no-vm"]], [undefined, ["--no-gondolin"]]]) {
			process.argv = previousArgv.slice(0, 2).concat(flags);
			if (env === undefined) delete process.env.PI_NO_GONDOLIN;
			else process.env.PI_NO_GONDOLIN = env;
			assert.equal((await setup({ hasUI: false }).call("rm -- file")).block, true);
		}
	} finally {
		process.argv = previousArgv;
		if (previousEnv === undefined) delete process.env.PI_NO_GONDOLIN;
		else process.env.PI_NO_GONDOLIN = previousEnv;
	}
});

test("startup list supports bare, empty and explicit flags and rejects invalid lists", () => {
	assert.equal(parsePermsAllow(["--perms-allow"]), undefined);
	assert.equal(parsePermsAllow(["--perms-allow=", "initial prompt"]), undefined);
	assert.deepEqual(parsePermsAllow(["--perms-allow=accounts,commits,time-limit"]), ["accounts", "commits", "time-limit"]);
	assert.throws(() => parsePermsAllow(["--perms-allow", "accounts"]), /explicit list/);
	assert.throws(() => parsePermsAllow(["--perms-allow=commits,tools"]), /Unknown/);
	assert.throws(() => parsePermsAllow(["--perms-allow=accounts,"]), /Unknown/);
	assert.throws(() => parsePermsAllow(["--perms-allow", "--perms-allow=accounts"]), /only once/);
	assert.deepEqual(parsePermsAllow(["--perms-allow=sandbox:toolchains,commits"]), ["sandbox:toolchains", "commits"]);
	assert.throws(() => parsePermsAllow(["--perms-allow=sandbox:"]), /Unknown/);
});

test("startup allowances never bypass the other half of a mixed-danger command", async () => {
	const command = "rm file; git push --force";
	for (const [granted, remaining] of [["deletions", "force push"], ["dangerous-shell", "rm deletion"]]) {
		const { call, prompts, ctx } = setup();
		setPermGrants(ctx, [granted]);
		assert.equal((await call(command)).block, true);
		assert.match(prompts[0][0].split("\n")[0], new RegExp(remaining));
		setPermGrants(ctx, ["deletions", "dangerous-shell"]);
		assert.equal(await call(command), undefined);
		setPermGrants(ctx, []);
		assert.equal((await call(command)).block, true);
	}
});

test("commit permission is selective and revoking it gates commits again", async () => {
	const handlers = new Map();
	const { ctx } = setup({ hasUI: false });
	commitGate({ on: (name, handler) => handlers.set(name, handler) });
	const event = { toolName: "bash", input: { command: "git commit -m test" } };
	setPermGrants(ctx, ["deletions"]);
	assert.equal((await handlers.get("tool_call")(event, ctx)).block, true);
	setPermGrants(ctx, ["commits"]);
	assert.equal(await handlers.get("tool_call")(event, ctx), undefined);
	revokePerm(ctx, "commits");
	assert.equal((await handlers.get("tool_call")(event, ctx)).block, true);
});

test("time-limit startup allowance turns off the timer without persisting it", async (t) => {
	const handlers = new Map();
	const commands = new Map();
	const saved = [];
	const { ctx } = setup({ hasUI: false });
	ctx.isIdle = () => true;
	ctx.sessionManager.getEntries = () => [];
	Object.assign(ctx.ui, { theme: { fg: (_color, text) => text }, notify() {}, setStatus() {} });
	timeLimit({
		on: (name, handler) => handlers.set(name, handler),
		registerCommand: (name, { handler }) => commands.set(name, handler),
		getSettings: () => ({}),
		appendEntry: (_name, state) => saved.push(state),
	});
	t.after(async () => {
		await handlers.get("session_shutdown")({}, ctx);
		setPermGrants(ctx, []);
	});
	await handlers.get("session_start")({ reason: "startup" }, ctx);
	// A later session_start handler may apply the startup checklist result.
	setPermGrants(ctx, ["time-limit"]);
	const event = { messageType: "user", systemPromptOptions: { sections: {} } };
	await handlers.get("input")({ source: "interactive" }, ctx);
	await handlers.get("before_agent_start")(event, ctx);
	assert.match(event.systemPromptOptions.sections.time_budget, /Time budget: none/);
	assert.deepEqual(saved, []);
	await commands.get("time-limit")("default", ctx);
	await handlers.get("before_agent_start")(event, ctx);
	assert.match(event.systemPromptOptions.sections.time_budget, /Per-prompt time budget: 5 min/);
	assert.deepEqual(saved, [{ unlimitedForSession: false, limitMs: 300000 }]);
});

test("Gondolin skips rm prompts but retains other dangerous-command checks", async () => {
	const state = setup({ hasUI: false });
	resetRemovalSession(state.ctx, true);
	// Later lifecycle handlers must not accidentally re-enable VM prompts.
	await state.handlers.get("session_start")({}, state.ctx);
	for (const command of deletions) assert.equal(await state.call(command), undefined, command);
	assert.equal((await state.call("sudo rm file")).block, true);
	assert.equal((await state.call("rm file; git push --force")).block, true);
	assert.equal(state.prompts.length, 0);
	// Gondolin shutdown clears backend identity; host sessions stay gated.
	resetRemovalSession(state.ctx, false);
	await state.handlers.get("session_shutdown")({}, state.ctx);
	assert.equal((await state.call("rm file")).block, true);
});

test("non-bash tools are unchanged", async () => {
	const { call, prompts } = setup();
	assert.equal(await call("rm file", "read"), undefined);
	assert.equal(prompts.length, 0);
});

test("existing non-rm dangerous rules also apply in Gondolin", async () => {
	for (const command of ["sudo ls", "git reset --hard", "git clean -fd", "git push --force", "chmod 777 file"]) {
		assert.equal((await setup().call(command)).block, true, command);
	}
});

test("session grant does not authorize unrelated dangerous commands", async () => {
	let count = 0;
	const state = setup({ select: async () => ++count === 1 ? "Allow in this session" : "No" });
	assert.equal(await state.call("rm first"), undefined);
	assert.equal(await state.call("rm second"), undefined);
	for (const command of ["sudo rm file", "git push --force", "git reset --hard"]) {
		assert.equal((await state.call(command)).block, true);
		assert.doesNotMatch(state.prompts.at(-1)[0].split("\n")[0], /rm deletion/);
		assert.deepEqual(state.prompts.at(-1)[1], ["No", "Yes, run it", "Allow in this session"]);
	}
	assert.equal(state.prompts.length, 4);
});

test("session grant for dangerous commands covers exactly the listed categories", async () => {
	let count = 0;
	const state = setup({ select: async () => ++count === 1 ? "Allow in this session" : "No" });
	assert.equal(await state.call("git reset --hard base && git clean -fdq src"), undefined);
	assert.equal(await state.call("git reset -q --hard HEAD"), undefined);
	assert.equal(await state.call("git clean -fd"), undefined);
	assert.equal(state.prompts.length, 1);
	for (const command of ["git push --force", "sudo ls", "git reset --hard; rm file"]) {
		assert.equal((await state.call(command)).block, true, command);
	}
	assert.match(state.prompts.at(-1)[0].split("\n")[0], /\(rm deletion\)/);
	await state.handlers.get("session_shutdown")({}, state.ctx);
	assert.equal((await state.call("git reset --hard")).block, true);
});

test("mixed-danger session grant covers all listed categories, including removals", async () => {
	const state = setup({ select: async () => "Allow in this session" });
	assert.equal(await state.call("sudo rm file"), undefined);
	assert.deepEqual(state.prompts[0][1], ["No", "Yes, run it", "Allow in this session"]);
	assert.equal(await state.call("sudo ls"), undefined);
	assert.equal(await state.call("rm other"), undefined);
	assert.equal(state.prompts.length, 1);
});

test("session reset or cancellation during shell dialog cannot grant allowance", async () => {
	for (const invalidate of [state => state.handlers.get("session_start")({}, state.ctx), state => { state.ctx.signal = AbortSignal.abort(); }]) {
		let release;
		const state = setup({ select: () => new Promise(resolve => { release = resolve; }) });
		const pending = state.call("rm file");
		await new Promise(resolve => setImmediate(resolve));
		await invalidate(state);
		release("Allow in this session");
		assert.equal((await pending).block, true);
	}
});

test("conservative inspection also gates rm appearing as data", async () => {
	assert.equal((await setup().call("echo 'rm file'")).block, true);
});

// Exercise Pi's actual execution preflight without a model, VM or destructive
// command. Both local bash and Gondolin's registered override use this path.
const install = process.env.PI_TEST_INSTALL ?? path.join(os.homedir(), ".pi/agent/install");
const version = (await readFile(path.join(install, "current-version"), "utf8")).trim();
const { runToolCall } = await import(pathToFileURL(path.join(install, "releases", version,
	"node_modules/@earendil-works/pi-agent-core/dist/agent-loop.js")).href);

test("Pi execution preflight cannot reach bash backend until approved", async () => {
	for (const choice of ["No", undefined, "Yes, run it"]) {
		let release;
		let executions = 0;
		const { call } = setup({ select: () => new Promise(resolve => { release = resolve; }) });
		const pending = runToolCall({ type: "toolCall", id: "regression", name: "bash", arguments: { command: deletions[0], timeout: 10 } }, {
			context: { messages: [] },
			assistantMessage: { role: "assistant", content: [] },
			tools: [{ name: "bash", description: "mock shell backend", parameters: {
				type: "object", properties: { command: { type: "string" }, timeout: { type: "number" } }, required: ["command"],
			}, execute: async () => { executions++; return { content: [{ type: "text", text: "mock execution" }], details: {} }; } }],
			beforeToolCall: ({ toolCall, args }) => call(args.command, toolCall.name),
		});
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(executions, 0, "must wait for UI approval before invoking backend");
		assert.equal(typeof release, "function");
		release(choice);
		const result = await pending;
		assert.equal(executions, choice === "Yes, run it" ? 1 : 0);
		assert.equal(result.isError, choice !== "Yes, run it");
	}
});

test("long commands are condensed around flagged lines with a full-view option", async () => {
	const body = Array.from({ length: 200 }, (_, i) => `echo step ${i}`);
	body[120] = "sudo rm -rf /tmp/x";
	const command = `cat > t.sh <<'EOF'\n${body.join("\n")}\nEOF\nbash t.sh`;
	const viewed = [];
	let n = 0;
	const { call, prompts, ctx } = setup({ select: async () => ++n === 1 ? "View full command" : "No" });
	ctx.ui.editor = async (_title, text) => { viewed.push(text); return "edited"; };
	assert.equal((await call(command)).block, true);
	const [title, options] = prompts[0];
	assert.ok(options.includes("View full command"));
	assert.ok(title.includes("sudo rm -rf /tmp/x"));
	assert.ok(title.includes("echo step 118") && !title.includes("echo step 50\n") && !title.includes("echo step 117"));
	assert.ok(title.split("\n").length < 30, "prompt stays short");
	assert.deepEqual(viewed, [command], "full view shows the exact command");
	assert.equal(prompts.length, 2, "returns to the dialog after viewing");
});

test("short commands are not condensed and have no full-view option", async () => {
	const { call, prompts } = setup();
	await call("git push --force");
	assert.deepEqual(prompts[0][1], ["No", "Yes, run it", "Allow in this session"]);
});

test("preview highlights only the matched text and clips very long lines", () => {
	const theme = { fg: (c, s) => `<${c}>${s}</${c}>`, bold: (s) => `*${s}*` };
	const { text } = formatCommandPreview("ls && git reset --hard HEAD", ["git reset --hard"], theme);
	assert.ok(text.includes("ls && *<error>git reset --hard</error>* HEAD"));
	const rm = formatCommandPreview("echo farm; rm -rf x", ["rm deletion"], theme).text;
	assert.ok(rm.includes("echo farm; *<error>rm</error>* -rf x"));
	const long = formatCommandPreview(`${"a".repeat(500)} sudo ${"b".repeat(500)}`, ["sudo"]).text;
	assert.ok(long.length < 300 && long.includes("sudo") && long.includes("chars"));
});
