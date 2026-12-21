import { execFileSync, spawn } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { panelSelect } from "../shared/dialogs.ts";
import { MAC_GIT_TOOL, MAC_PACKAGE_TOOL, macCommandMode, type MacCommand } from "../shared/perms.ts";

const managers = ["pnpm", "npm"] as const;
const subcommands = ["install", "ci", "test", "run", "exec", "--version"] as const;
const timeoutMs = 10 * 60_000;
const outputLimit = 32 * 1024;

function hostProgram(manager: string, cwd: string) {
	const outsideWorkspace = (file: string) => {
		const relative = path.relative(cwd.toLowerCase(), file.toLowerCase());
		return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
	};
	const search = (process.env.PATH ?? "").split(path.delimiter).flatMap((entry) => {
		if (!path.isAbsolute(entry)) return [];
		try {
			const dir = realpathSync.native(entry);
			return outsideWorkspace(dir) ? [dir] : [];
		} catch { return []; }
	});
	for (const dir of search) {
		try {
			const executable = path.join(dir, manager);
			const resolved = realpathSync.native(executable);
			if (!outsideWorkspace(resolved) || !statSync(resolved).isFile()) continue;
			accessSync(resolved, constants.X_OK);
			// Don't pass Pi's API keys or Gondolin's credential environment to scripts.
			const env: NodeJS.ProcessEnv = { PATH: search.join(path.delimiter) };
			for (const key of ["HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "PNPM_HOME"]) {
				if (process.env[key] !== undefined) env[key] = process.env[key];
			}
			// Keep the binary's public name for shims that dispatch on argv[0].
			return { executable, env };
		} catch { /* try the next host PATH entry */ }
	}
	throw new Error(`${manager} is not available on Pi's Mac PATH outside the shared checkout.`);
}

function runHostProcess(executable: string, argv: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
	signal.throwIfAborted();
	return new Promise<{ code: number | null; stopped?: string; text: string }>((resolve, reject) => {
		const child = spawn(executable, argv, { cwd, env, shell: false, detached: true, stdio: ["ignore", "pipe", "pipe"] });
		let output = Buffer.alloc(0);
		let truncated = false;
		let stopped: string | undefined;
		let force: ReturnType<typeof setTimeout> | undefined;
		const collect = (chunk: Buffer) => {
			if (output.length + chunk.length > outputLimit) truncated = true;
			const tail = chunk.subarray(Math.max(0, chunk.length - outputLimit));
			output = Buffer.concat([output.subarray(Math.max(0, output.length + tail.length - outputLimit)), tail]);
		};
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		const killGroup = (name: NodeJS.Signals) => {
			if (!child.pid) return;
			try { process.kill(-child.pid, name); } catch { /* process group already gone */ }
		};
		const stop = (why: string) => {
			if (stopped) return;
			stopped = why;
			killGroup("SIGTERM");
			force = setTimeout(() => {
				killGroup("SIGKILL");
				child.stdout.destroy();
				child.stderr.destroy();
			}, 2000);
		};
		const abort = () => stop("cancelled");
		const timer = setTimeout(() => stop("timed out"), timeoutMs);
		const cleanup = () => {
			clearTimeout(timer);
			clearTimeout(force);
			signal.removeEventListener("abort", abort);
		};
		signal.addEventListener("abort", abort, { once: true });
		child.once("error", (error) => { cleanup(); reject(error); });
		child.once("close", (code, exitSignal) => {
			if (stopped) killGroup("SIGKILL");
			cleanup();
			const lines = stripVTControlCharacters(output.toString("utf8")).split("\n");
			const note = truncated || lines.length > 2000 ? "[Output shortened; showing the end]\n" : "";
			resolve({ code, stopped: stopped ?? exitSignal ?? undefined, text: note + lines.slice(-2000).join("\n") });
		});
	});
}

export function registerHostPackageTool(pi: ExtensionAPI, workspace: string, attention: () => void) {
	const lifetime = new AbortController();
	let busy = false;
	pi.on("session_shutdown", () => lifetime.abort());
	pi.registerTool({
		name: MAC_PACKAGE_TOOL,
		label: "Run package command on Mac",
		exposure: "model-only",
		description: "Ask for one-time approval to run a finite npm or pnpm command on the Mac, in the shared project folder. Output limited to the last 32 KiB and 2,000 lines. Not for running web servers or background tasks.",
		promptSnippet: "Request approval to run a package command on the Mac",
		promptGuidelines: ["Use gondolin_host_package for authorized Mac-side package installs and checks in the shared checkout; don't run package commands that can reinstall dependencies there using guest bash (including pnpm exec). Don't retry if approval is declined. Web apps must still run in the VM."],
		parameters: Type.Object({
			manager: StringEnum(managers),
			command: StringEnum(subcommands),
			args: Type.Optional(Type.Array(Type.String({ maxLength: 300 }), { maxItems: 24 })),
		}, { additionalProperties: false }),
		async execute(_id, { manager, command, args = [] }, signal, _onUpdate, ctx) {
			if (!ctx.hasUI || ctx.mode !== "tui") throw new Error("Mac package commands require approval in the Pi terminal.");
			if (busy) throw new Error("Another Mac package command is already pending or running; run one at a time.");
			const argv = [command, ...args];
			const display = JSON.stringify([manager, ...argv]);
			if (!managers.includes(manager) || !subcommands.includes(command) || display.length > 650 || argv.some((arg) => /[\p{C}\p{Zl}\p{Zp}]/u.test(arg))) {
				throw new Error("Invalid or oversized Mac package command.");
			}
			const runSignal = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : []), ...(ctx.signal ? [ctx.signal] : [])]);
			runSignal.throwIfAborted();
			const cwd = realpathSync.native(workspace);
			const { dev, ino } = statSync(cwd);
			const { executable, env } = hostProgram(manager, cwd);
			const quote = (value: string) => JSON.stringify(value).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`);
			busy = true;
			try {
				attention();
				const allow = "Run once on Mac";
				const choice = await panelSelect(ctx, [
					"Run this command on your Mac?",
					`Folder: ${quote(cwd)}`,
					`Executable: ${quote(executable)}`,
					`Command and arguments: ${display}`,
					"This can run project or dependency code with your Mac user’s access.",
				].join("\n\n"), ["Do not run", allow], { signal: runSignal, timeout: 90_000, blockedKind: "permission" });
				runSignal.throwIfAborted();
				if (choice !== allow) throw new Error("Mac package command not approved; nothing ran.");
				const current = statSync(cwd);
				if (realpathSync.native(workspace) !== cwd || current.dev !== dev || current.ino !== ino) {
					throw new Error("The project folder changed before execution; nothing ran.");
				}
				const { code, stopped, text } = await runHostProcess(executable, argv, cwd, env, runSignal);
				return {
					content: [{ type: "text" as const, text: `Mac package command ${stopped ? `stopped (${stopped})` : `exited with code ${code}`}.${text ? `\n\n${text}` : ""}` }],
					details: { code, stopped },
					isError: code !== 0 || stopped !== undefined,
				};
			} finally { busy = false; }
		},
	});
}

const gitActions = ["status", "diff", "log", "commit", "push"] as const;
type GitAction = typeof gitActions[number];

// No raw Git arguments, global options, revisions, pathspecs, or remote URLs.
export function macGitArgs(action: GitAction, message?: string, branch?: string): { policy: MacCommand; args: string[] } {
	const read = ["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "color.ui=false"];
	if ((message !== undefined && action !== "commit") || (branch !== undefined && action !== "push")) throw new Error("Unexpected argument for Mac Git action.");
	switch (action) {
		case "status": return { policy: "mac-git-read", args: [...read, "status", "--short", "--branch", "--ignore-submodules=all"] };
		case "diff": return { policy: "mac-git-read", args: [...read, "diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", "HEAD", "--"] };
		case "log": return { policy: "mac-git-read", args: [...read, "log", "-20", "--no-show-signature", "--no-notes", "--format=%h %s", "HEAD", "--"] };
		case "commit": {
			if (!message?.trim() || message.length > 500 || /[\p{C}\p{Zl}\p{Zp}]/u.test(message)) throw new Error("Provide a single-line commit message.");
			return { policy: "mac-git-commit", args: ["--no-pager", "commit", "-m", message] };
		}
		case "push": {
			if (!branch || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(branch) || branch.includes("..") || branch.endsWith(".") || branch.split("/").some(p => !p || p.startsWith(".") || p.endsWith(".lock"))) {
				throw new Error("Provide one destination branch on origin (for example, main).");
			}
			return { policy: "mac-git-push", args: ["--no-pager", "-c", "remote.origin.mirror=false", "push", "--no-follow-tags", "--recurse-submodules=no", "--", "origin", `HEAD:refs/heads/${branch}`] };
		}
		default: throw new Error("Unsupported Mac Git action.");
	}
}

export function macGitReadSandbox(executable: string): string {
	if (!path.isAbsolute(executable) || /[\p{C}\p{Zl}\p{Zp}]/u.test(executable)) throw new Error("Invalid Git executable path.");
	return `(version 1)(allow default)(deny file-write*)(deny network*)(deny process-fork)(deny process-exec (require-not (literal ${JSON.stringify(executable)})))`;
}

function quoted(value: string) {
	return JSON.stringify(value).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, char => `\\u{${char.codePointAt(0)!.toString(16)}}`);
}

export function registerHostGitTool(pi: ExtensionAPI, workspace: string, attention: () => void) {
	const lifetime = new AbortController();
	let busy = false;
	pi.on("session_shutdown", () => lifetime.abort());
	pi.registerTool({
		name: MAC_GIT_TOOL,
		label: "Run Git action on Mac",
		exposure: "model-only",
		description: "Run a fixed Git status, diff against HEAD, recent log, staged commit, or non-force SSH push of HEAD to one branch on origin on the Mac. Use guest Git for HTTPS pushes. /perms controls each action group. Commit and push always ask separately.",
		promptGuidelines: ["Use guest Git by default. Use gondolin_host_git only when the Mac Git setup is needed. Before requesting a Mac push, verify that origin's effective push transport is SSH. Use guest Git for HTTPS; if the user explicitly requires Mac execution, explain the restriction and ask before switching. Only request a commit or push when explicitly asked to do that action; commit permission never authorizes push. Use guest gh for an explicitly requested PR. Do not retry a denied request."],
		parameters: Type.Object({
			action: StringEnum(gitActions),
			message: Type.Optional(Type.String({ maxLength: 500, description: "Single-line commit message, only for commit" })),
			branch: Type.Optional(Type.String({ maxLength: 128, description: "Destination branch on origin, only for push" })),
		}, { additionalProperties: false }),
		async execute(_id, { action, message, branch }, signal, _onUpdate, ctx) {
			if (!ctx.hasUI || ctx.mode !== "tui") throw new Error("Mac Git actions require the Pi terminal.");
			const { policy, args } = macGitArgs(action, message, branch);
			if (busy) throw new Error("Another Mac Git action is pending or running.");
			const runSignal = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : []), ...(ctx.signal ? [ctx.signal] : [])]);
			runSignal.throwIfAborted();
			const cwd = realpathSync.native(workspace);
			const { dev, ino } = statSync(cwd);
			const { executable, env } = hostProgram("git", cwd);
			env.GIT_CEILING_DIRECTORIES = path.dirname(cwd);
			env.GIT_TERMINAL_PROMPT = "0";
			// HTTPS Git uses the existing Gondolin credential broker, not host Git.
			if (action === "push") env.GIT_ALLOW_PROTOCOL = "ssh";
			const read = policy === "mac-git-read";
			if (!read && process.env.SSH_AUTH_SOCK) env.SSH_AUTH_SOCK = process.env.SSH_AUTH_SOCK;
			busy = true;
			try {
				// /usr/bin/git is an Apple developer-tools launcher. Resolve the real tool
				// before applying the profile that forbids helpers from running.
				const git = read ? realpathSync.native(executable === "/usr/bin/git"
					? execFileSync("/usr/bin/xcrun", ["--find", "git"], { cwd: "/", env, encoding: "utf8", timeout: 5000 }).trim()
					: executable) : executable;
				if (!read || macCommandMode(ctx, policy) !== "On") {
					attention();
					const allow = action === "push" ? `Push once to origin/${branch}` : `Run Git ${action} once on Mac`;
					const choice = await panelSelect(ctx, [
						`Run Git ${action} on your Mac?`, `Folder: ${quoted(cwd)}`, `Executable: ${quoted(git)}`,
						`Arguments: [${args.map(quoted).join(", ")}]`,
						read ? "Runs in a read-only sandbox." : "Git hooks and configured helpers can run with your Mac user’s access.",
						...(action === "push" ? ["SSH origin only. HTTPS pushes use Git in Gondolin."] : []),
					].join("\n\n"), ["Do not run", allow], { signal: runSignal, timeout: 90_000, blockedKind: "permission" });
					runSignal.throwIfAborted();
					if (choice !== allow) throw new Error("Mac Git action not approved; nothing ran.");
				}
				const current = statSync(cwd);
				if (realpathSync.native(workspace) !== cwd || current.dev !== dev || current.ino !== ino) throw new Error("The project folder changed before execution; nothing ran.");
				// Fail closed if Seatbelt cannot load. Never retry a read outside it.
				const result = read
					? await runHostProcess("/usr/bin/sandbox-exec", ["-p", macGitReadSandbox(git), git, ...args], cwd, env, runSignal)
					: await runHostProcess(git, args, cwd, env, runSignal);
				const { code, stopped, text } = result;
				return {
					content: [{ type: "text" as const, text: `Mac Git ${action} ${stopped ? `stopped (${stopped})` : `exited with code ${code}`}.${text ? `\n\n${text}` : ""}` }],
					details: { code, stopped },
					isError: code !== 0 || stopped !== undefined,
				};
			} finally { busy = false; }
		},
	});
}
