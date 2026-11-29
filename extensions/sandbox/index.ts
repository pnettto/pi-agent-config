/**
 * Host sandbox — `pi --no-vm` runs every bash tool command under macOS sandbox-exec,
 * and checks Pi's own file tools against the same policy.
 *
 * Inside the project (X), temp and package caches: immediate, no prompts.
 * Writes elsewhere, protected config inside X and secret reads: blocked, then the
 * user decides. Approved bash blocks are not rerun automatically; the model sees
 * what happened and decides (the first run may have partly completed).
 * `pi` (Gondolin) is unaffected; `--no-sandbox` opts out; user `!` commands are
 * not sandboxed. Design: SANDBOX-PLAN.md.
 *
 * "Allow once" lets only the next run of the exact same command (or this one file
 * tool call) through. "Allow for this session" on an outside write grants its
 * folder (sessionGrantPath; devices stay exact),
 * and `/perms sandbox:<item>` (toolchains, plugins, nested-git, outside-writes)
 * opens whole groups of write locations until the session ends.
 */

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createBashToolDefinition, createGrepToolDefinition, getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resetRemovalSession } from "../shared/removal-session.ts";
import { grantPerm, permAllows, registerPermItems } from "../shared/perms.ts";
import {
	buildRules, canonical, coveringItems, decide, decideFileTool, type Grants, hideSecretLines, type Op, SANDBOX_ITEMS,
	type SandboxItem, sessionGrantPath,
} from "./policy.ts";
import { loadSecrets, maskDeep, type SecretCache } from "./mask.ts";
import { buildProfile, SANDBOX_EXEC, wrapCommand } from "./profile.ts";
import { describeViolations, mentionsEperm, pathsFromEperm, startViolationLog, type Violation, type ViolationLog } from "./violations.ts";
import { panelSelect } from "../shared/dialogs.ts";
import { executeLocal, registerRuntime } from "../audit/runtime.mjs";

type Request = { op: Op; path: string };
type Choice = "deny" | "once" | "session" | "perms" | "always" | "unsandboxed";

const CHOICES: Record<string, Choice> = {
	Deny: "deny",
	"Allow once": "once",
	"Allow for this session": "session",
	"Always allow (this project)": "always",
	"Run this command unsandboxed once": "unsandboxed",
};

function existingRealpath(path: string | undefined): string | undefined {
	try {
		return path ? realpathSync(path) : undefined;
	} catch {
		return undefined;
	}
}

function darwinDir(name: string): string | undefined {
	try {
		return existingRealpath(execFileSync("/usr/bin/getconf", [name], { encoding: "utf8" }).trim());
	} catch {
		return undefined;
	}
}

export function isHostSession(argv = process.argv, env = process.env): boolean {
	const off = ["1", "true", "yes"].includes((env.PI_NO_GONDOLIN ?? "").toLowerCase());
	return off || argv.includes("--no-vm") || argv.includes("--no-gondolin");
}

/** "Always" grants live in a local-only file, never in the project, so a repo cannot grant itself access. */
function loadAlways(file: string, root: string): Grants {
	try {
		const saved = JSON.parse(readFileSync(file, "utf8")).projects?.[root];
		return { read: [...(saved?.read ?? [])], write: [...(saved?.write ?? [])] };
	} catch {
		return { read: [], write: [] };
	}
}

function saveAlways(file: string, root: string, grants: Grants | undefined): void {
	let data: { projects?: Record<string, Grants> } = {};
	try {
		data = JSON.parse(readFileSync(file, "utf8"));
	} catch {}
	data.projects ??= {};
	if (grants && (grants.read.length || grants.write.length)) data.projects[root] = grants;
	else delete data.projects[root];
	writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
}

export default function (pi: ExtensionAPI) {
	pi.registerFlag("no-sandbox", {
		description: "With --no-vm: run bash on the host without the macOS sandbox",
		type: "boolean",
		default: false,
	});
	if (!isHostSession() || process.argv.includes("--no-sandbox")) return;

	const root = realpathSync(process.cwd());
	const home = realpathSync(homedir());
	const tmpDirs = [
		...new Set(
			[existingRealpath(process.env.TMPDIR), darwinDir("DARWIN_USER_TEMP_DIR"), darwinDir("DARWIN_USER_CACHE_DIR")].filter(
				(dir): dir is string => !!dir,
			),
		),
	];
	const input = { root, home, tmpDirs };
	const rules = buildRules(input);
	registerPermItems("sandbox", SANDBOX_ITEMS.map(({ id, label }) => ({ id, label })));
	/** Write rules including the /perms sandbox items enabled for this session. */
	const enabledItems = (ctx: ExtensionContext): SandboxItem[] => SANDBOX_ITEMS.filter(({ id }) => permAllows(ctx, "sandbox", id)).map(({ id }) => id);
	const rulesFor = (ctx: ExtensionContext) => {
		const items = enabledItems(ctx);
		return items.length ? buildRules(input, items) : rules;
	};
	const alwaysFile = join(getAgentDir(), "sandbox.json");
	const session: Grants = { read: [], write: [] };
	let always = loadAlways(alwaysFile, root);
	const grants = (): Grants => ({ read: [...always.read, ...session.read], write: [...always.write, ...session.write] });
	const unsandboxedOnce = new Set<string>();
	/** "Allow once" grants, used by the next run of exactly this command only. */
	const allowedOnce = new Map<string, Grants>();
	const sessionId = `pi-sbx-${randomBytes(4).toString("hex")}`;
	let commands = 0;
	let log: ViolationLog | undefined;
	let unavailable: string | undefined = "not started";
	// Commands have no tool-call execution API. Keep the audit-only worker under
	// the exact active Seatbelt rules/grants; never fall back if unavailable.
	registerRuntime(pi, "host", async (request: any, signal: AbortSignal) => {
		if (unavailable || !log) throw new Error(`Sandbox unavailable (${unavailable}); audit is blocked.`);
		const profile = buildProfile(rules, grants(), `${sessionId}-audit`);
		return executeLocal(pi, request, signal, [SANDBOX_EXEC, "-p", profile]);
	});
	const baseBash = createBashToolDefinition(root);
	const baseGrep = createGrepToolDefinition(root);
	const tilde = (path: string) => (path === home || path.startsWith(home + "/") ? "~" + path.slice(home.length) : path);
	const secretCache: SecretCache = new Map();
	const noGrants: Grants = { read: [], write: [] };
	/** Values from approved secret files (grants the base policy would ask about). */
	const currentSecrets = () => {
		const approved = grants().read.filter((path) => decide("read", path, rules, noGrants) === "ask");
		return approved.length ? loadSecrets(approved, secretCache) : [];
	};
	const list = (requests: Request[]) => requests.map((r) => `  ${r.op} ${tilde(r.path)}`).join("\n");

	function grant(ctx: ExtensionContext, choice: Choice, requests: Request[]): void {
		if (choice === "perms") {
			for (const item of coveringItems(requests, input) ?? []) grantPerm(ctx, "sandbox", item);
			return;
		}
		if (choice !== "session" && choice !== "always") return; // "once" is handled by the caller
		const target = choice === "always" ? always : session;
		for (const { op, path: requested } of requests) {
			const path = choice === "session" ? sessionGrantPath(op, requested, input) : requested;
			if (!target[op].includes(path)) target[op].push(path);
		}
		if (choice === "always") saveAlways(alwaysFile, root, always);
	}

	async function ask(ctx: ExtensionContext, title: string, requests: Request[], offerUnsandboxed: boolean): Promise<Choice> {
		if (!ctx.hasUI || ctx.signal?.aborted) return "deny";
		pi.events?.emit("notify:attention", { source: "sandbox" });
		const labels: Record<string, Choice> = {};
		for (const [label, choice] of Object.entries(CHOICES)) {
			if (choice === "unsandboxed" && !offerUnsandboxed) continue;
			if (choice === "session") {
				const targets = [...new Set(requests.map(({ op, path }) => sessionGrantPath(op, path, input)))];
				const folders = targets.filter((path) => !requests.some((r) => r.path === path));
				labels[folders.length ? `Allow for this session (folder${targets.length > 1 ? "s" : ""}: ${targets.map(tilde).join(", ")})` : label] = choice;
				const items = coveringItems(requests, input);
				if (items) labels[`Allow ${items.map((id) => `sandbox:${id}`).join(" + ")} for this session (/perms)`] = "perms";
				continue;
			}
			labels[label] = choice;
		}
		try {
			const masking = requests.some((r) => r.op === "read") ? "\n\nSecret values from approved files are masked in tool output (best effort)." : "";
			const items = coveringItems(requests, input);
			const help = items
				? `\n\nsandbox:${items.join(", sandbox:")} covers ${items.map((id) => SANDBOX_ITEMS.find((item) => item.id === id)!.label).join("; ")}.`
				: "";
			const picked = await panelSelect(ctx, `${title}\n\n${list(requests)}${masking}${help}`, Object.keys(labels));
			return ctx.signal?.aborted ? "deny" : (labels[picked ?? ""] ?? "deny");
		} catch {
			return "deny";
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		try {
			if (process.platform !== "darwin") throw new Error("macOS only");
			// Compile the real profile once so a broken policy fails here, not mid-task.
			execFileSync(SANDBOX_EXEC, ["-p", buildProfile(rules, grants(), `${sessionId}-check`), "/usr/bin/true"], { stdio: "ignore" });
			log ??= startViolationLog(sessionId);
			await log.ready;
			unavailable = undefined;
			// Deletes inside X are free; outside X the kernel blocks them and we ask.
			resetRemovalSession(ctx, true);
			ctx.ui.setStatus("sandbox", ctx.ui.theme.fg("accent", `sandbox: ${basename(root)}`));
		} catch (error) {
			unavailable = (error as Error).message;
			resetRemovalSession(ctx, false);
			ctx.ui.notify(`Sandbox unavailable (${unavailable}). Bash is blocked; restart with --no-sandbox to run unsandboxed.`, "error");
		}
	});

	pi.on("session_shutdown", (_event, ctx) => {
		resetRemovalSession(ctx, false);
		log?.stop();
		log = undefined;
		unavailable = "stopped";
	});

	const toGrants = (requests: Request[]): Grants => ({
		read: requests.filter((r) => r.op === "read").map((r) => r.path),
		write: requests.filter((r) => r.op === "write").map((r) => r.path),
	});

	/**
	 * Fallback for denials the log never delivered (seen with device files): paths
	 * that the output says were "Operation not permitted" and that this command's
	 * policy would block. Secret reads first, otherwise a write.
	 */
	function violationsFromOutput(output: string, known: Violation[], active: typeof rules, effective: Grants): Violation[] {
		const found: Violation[] = [];
		for (const raw of pathsFromEperm(output)) {
			let path: string;
			try {
				path = canonical(raw, root, home);
			} catch {
				continue;
			}
			const op: Op | undefined =
				decide("read", path, active, effective) === "ask" ? "read" : decide("write", path, active, effective) === "ask" ? "write" : undefined;
			if (!op || [...known, ...found].some((v) => v.path === path)) continue;
			found.push({ process: "reported in output", op, operation: op === "read" ? "file-read-data" : "file-write-data", path });
		}
		return found;
	}

	pi.registerTool({
		...baseBash,
		async execute(id, params, signal, onUpdate, ctx) {
			if (unavailable || !log) throw new Error(`Sandbox unavailable (${unavailable}); bash is blocked. The user can restart Pi with --no-sandbox.`);
			if (unsandboxedOnce.delete(params.command)) return baseBash.execute(id, params, signal, onUpdate, ctx);

			const tag = `${sessionId}-${++commands}`;
			const once = allowedOnce.get(params.command);
			allowedOnce.delete(params.command);
			const current = grants();
			const effective: Grants = { read: [...current.read, ...(once?.read ?? [])], write: [...current.write, ...(once?.write ?? [])] };
			const activeRules = rulesFor(ctx);
			const profile = buildProfile(activeRules, effective, tag);
			// Python would otherwise try to write bytecode next to Homebrew's stdlib on every run.
			const tool = createBashToolDefinition(root, {
				spawnHook: (spawn) => ({ ...spawn, env: { PYTHONDONTWRITEBYTECODE: "1", ...spawn.env }, command: wrapCommand(spawn.command, profile) }),
			});
			let result: Awaited<ReturnType<typeof tool.execute>> | undefined;
			let failure: unknown;
			try {
				result = await tool.execute(id, params, signal, onUpdate, ctx);
			} catch (error) {
				failure = error;
			}

			const violations = await log.take(tag);
			const output = [
				...(result?.content ?? []).map((part) => (part.type === "text" ? part.text : "")),
				failure instanceof Error ? failure.message : "",
			].join("\n");
			if (mentionsEperm(output)) {
				// The log may lag under load; give it one more chance before guessing from output.
				if (violations.length === 0) violations.push(...(await log.take(tag, 750)));
				violations.push(...violationsFromOutput(output, violations, activeRules, effective));
			}
			let note = describeViolations(violations, home);
			if (note && !signal?.aborted) {
				const requests = violations.map(({ op, path }) => ({ op, path }));
				const choice = await ask(ctx, "Sandbox blocked this command from:", requests, true);
				grant(ctx, choice, requests);
				if (choice === "unsandboxed") unsandboxedOnce.add(params.command);
				if (choice === "once") allowedOnce.set(params.command, toGrants(requests));
				note += {
					deny: "\nThe user denied this access. Do not work around the sandbox; continue without it or explain what you need.",
					once: "\nThe user allowed these paths once, for the next run of this exact command only. Rerun it unchanged if still needed (the first run may have partly completed); any other command will be blocked again.",
					session: "\nThe user has now allowed these paths. Rerun only what is still needed; the first run may have partly completed.",
					perms: "\nThe user has now allowed these paths. Rerun only what is still needed; the first run may have partly completed.",
					always: "\nThe user has now allowed these paths. Rerun only what is still needed; the first run may have partly completed.",
					unsandboxed: "\nThe user approved running this exact command once without the sandbox. Rerun it unchanged only if repeating it is safe; the first run may have partly completed.",
				}[choice];
			}
			if (failure) throw note && failure instanceof Error ? new Error(`${failure.message}\n\n${note}`) : failure;
			return note ? { ...result!, content: [...result!.content, { type: "text" as const, text: note }] } : result!;
		},
	});

	// Pi's grep runs ripgrep directly: hide lines from secret files unless allowed.
	pi.registerTool({
		...baseGrep,
		async execute(id, params, signal, onUpdate, ctx) {
			const result = await baseGrep.execute(id, params, signal, onUpdate, ctx);
			let base: string;
			try {
				base = canonical(String(params.path ?? "."), ctx.cwd || root, home);
				if (!statSync(base).isDirectory()) base = dirname(base);
			} catch {
				return result;
			}
			const current = grants();
			const hidden: string[] = [];
			const content = result.content.map((part) => {
				if (part.type !== "text") return part;
				const filtered = hideSecretLines(part.text, base, (path) => decide("read", path, rules, current) === "ask");
				hidden.push(...filtered.hidden);
				return { ...part, text: filtered.text };
			});
			if (hidden.length) {
				content.push({ type: "text", text: `[sandbox] Hid matches from secret files: ${hidden.map(tilde).join(", ")}. Read them with the read tool if needed (the user will be asked).` });
			}
			return { ...result, content };
		},
	});

	// Pi's file tools don't go through bash: same policy, checked up front.
	const toolOps: Record<string, Op> = { read: "read", grep: "read", find: "read", ls: "read", write: "write", edit: "write" };
	pi.on("tool_call", async (event, ctx) => {
		const op = toolOps[event.toolName];
		if (!op) return undefined;
		const raw = String((event.input as { path?: unknown }).path ?? ".");
		let path: string;
		try {
			path = canonical(raw, ctx.cwd || root, home);
		} catch (error) {
			return { block: true, reason: `Sandbox: cannot resolve ${raw} (${(error as Error).message}).` };
		}
		if (decideFileTool(op, path, root, rulesFor(ctx), grants()) === "allow") return undefined;
		const choice = await ask(ctx, `Sandbox: allow ${event.toolName}?`, [{ op, path }], false);
		if (choice !== "deny") {
			grant(ctx, choice, [{ op, path }]); // also applies to bash from the next command on
			return undefined;
		}
		return { block: true, reason: `Sandbox: the user did not allow ${event.toolName} ${tilde(path)}. Do not work around the sandbox with other tools; tell the user what you need and why.` };
	});

	// Mask approved secret values in every tool's result before the model sees it.
	pi.on("tool_result", (event) => {
		const secrets = currentSecrets();
		if (secrets.length === 0) return undefined;
		const content = maskDeep(event.content, secrets);
		const structuredContent = maskDeep(event.structuredContent, secrets);
		if (JSON.stringify(content) === JSON.stringify(event.content) && JSON.stringify(structuredContent) === JSON.stringify(event.structuredContent)) return undefined;
		return { content, structuredContent };
	});

	pi.registerCommand("sandbox", {
		description: "Show host sandbox status and approvals (`/sandbox reset` clears this project's approvals)",
		handler: async (args, ctx) => {
			if (args.trim() === "reset") {
				session.read.length = session.write.length = 0;
				unsandboxedOnce.clear();
				always = { read: [], write: [] };
				saveAlways(alwaysFile, root, undefined);
				ctx.ui.notify("Sandbox approvals cleared for this project", "info");
				return;
			}
			const show = (label: string, g: Grants) =>
				`${label}:\n${list([...g.write.map((path) => ({ op: "write" as Op, path })), ...g.read.map((path) => ({ op: "read" as Op, path }))]) || "  (none)"}`;
			ctx.ui.notify(
				[
					`Sandbox: ${unavailable ? `UNAVAILABLE (${unavailable})` : "active"} for ${tilde(root)}`,
					`/perms sandbox items: ${enabledItems(ctx).map((id) => `sandbox:${id}`).join(", ") || "(none)"}`,
					show("Session approvals", session),
					show(`Always (${tilde(alwaysFile)})`, always),
				].join("\n\n"),
				"info",
			);
		},
	});

	pi.on("before_agent_start", (event) => ({
		systemPrompt: `${event.systemPrompt}\n\nAll tools (bash, read, write, edit, grep) run under one host sandbox policy. Free: writes in ${root}, temp dirs and package caches. Needs user approval: writes anywhere else, writes to tool/agent config inside the project (.git/hooks, .git/config, .vscode, .pi, AGENTS.md, …) and reads of secret files (.env, keys, ~/.ssh, …). Approved secret values appear as «secret:NAME» in tool output; use the file or variable by reference instead of asking to see them. Never try another tool or command to get around a block; tell the user what you need and why.`,
	}));
}
