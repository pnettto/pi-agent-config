import { spawn } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { MAC_PACKAGE_TOOL, macPackageBlocked } from "../shared/perms.ts";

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

function runPackage(executable: string, argv: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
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
			const checkPolicy = () => {
				if (macPackageBlocked(ctx)) throw new Error("Mac package commands are blocked for this session in /perms; nothing ran.");
			};
			checkPolicy();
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
				const choice = await ctx.ui.select([
					"Run this command on your Mac?",
					`Folder: ${quote(cwd)}`,
					`Executable: ${quote(executable)}`,
					`Command and arguments: ${display}`,
					"This can run project or dependency code with your Mac user’s access.",
					"To block future Mac package requests for this session, use /perms.",
				].join("\n\n"), ["Do not run", allow], { signal: runSignal, timeout: 90_000, blockedKind: "permission" });
				runSignal.throwIfAborted();
				if (choice !== allow) throw new Error("Mac package command not approved; nothing ran.");
				checkPolicy();
				const current = statSync(cwd);
				if (realpathSync.native(workspace) !== cwd || current.dev !== dev || current.ino !== ino) {
					throw new Error("The project folder changed before execution; nothing ran.");
				}
				const { code, stopped, text } = await runPackage(executable, argv, cwd, env, runSignal);
				return {
					content: [{ type: "text" as const, text: `Mac package command ${stopped ? `stopped (${stopped})` : `exited with code ${code}`}.${text ? `\n\n${text}` : ""}` }],
					details: { code, stopped },
					isError: code !== 0 || stopped !== undefined,
				};
			} finally { busy = false; }
		},
	});
}
