/**
 * Sandbox violations from the macOS unified log.
 *
 * Every deny rule in the profile carries a per-command tag, which macOS appends to
 * the kernel message: "Sandbox: proc(pid) deny(1) <operation> <path>\n<tag>".
 * One `log stream` per session collects them, and take(tag) returns a command's.
 * The log is needed because some programs fail silently with no EPERM message.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";

export interface Violation {
	process: string;
	op: "read" | "write";
	operation: string; // raw Seatbelt operation, e.g. file-write-create
	path: string;
}

const MESSAGE = /^Sandbox: (.+?)\(\d+\) deny\(\d+\) (file-(?:read|write)[a-z-]*) (.+)\n(\S+)\s*$/s;

/** Parse one ndjson line from `log stream`; undefined for anything that isn't ours. */
export function parseLogLine(line: string): { tag: string; violation: Violation } | undefined {
	let message: unknown;
	try {
		message = JSON.parse(line).eventMessage;
	} catch {
		return undefined;
	}
	const match = typeof message === "string" ? MESSAGE.exec(message) : null;
	if (!match) return undefined;
	const [, process, operation, path, tag] = match;
	return { tag, violation: { process, operation, path, op: operation.startsWith("file-read") ? "read" : "write" } };
}

export interface ViolationLog {
	ready: Promise<void>;
	take(tag: string, settleMs?: number): Promise<Violation[]>;
	stop(): void;
}

export function startViolationLog(tagPrefix: string, spawnLog = defaultSpawn): ViolationLog {
	const pending = new Map<string, Violation[]>();
	const child = spawnLog(tagPrefix);
	let markReady!: () => void;
	const ready = new Promise<void>((resolve) => (markReady = resolve));
	// `log stream` prints a "Filtering the log data…" header once it is listening.
	const fallback = setTimeout(markReady, 3000);
	child.on("exit", markReady);
	createInterface({ input: child.stdout! }).on("line", (line) => {
		markReady();
		const parsed = parseLogLine(line);
		if (!parsed?.tag.startsWith(tagPrefix)) return;
		const list = pending.get(parsed.tag) ?? [];
		list.push(parsed.violation);
		pending.set(parsed.tag, list);
	});
	return {
		ready: ready.finally(() => clearTimeout(fallback)),
		async take(tag, settleMs = 250) {
			// Kernel log delivery lags the process exit slightly.
			await new Promise((resolve) => setTimeout(resolve, settleMs));
			const list = pending.get(tag) ?? [];
			pending.delete(tag);
			const seen = new Set<string>();
			return list.filter((v) => !seen.has(v.op + v.path) && seen.add(v.op + v.path));
		},
		stop() {
			clearTimeout(fallback);
			child.kill();
		},
	};
}

function defaultSpawn(tagPrefix: string): ChildProcess {
	return spawn("/usr/bin/log", ["stream", "--style", "ndjson", "--predicate", `eventMessage CONTAINS "${tagPrefix}"`], {
		stdio: ["ignore", "pipe", "ignore"],
	});
}

/** Tool-result note for the model; undefined when nothing was blocked. */
export function describeViolations(violations: Violation[], home: string): string | undefined {
	if (violations.length === 0) return undefined;
	const tilde = (path: string) => (path === home || path.startsWith(home + "/") ? "~" + path.slice(home.length) : path);
	const lines = violations.slice(0, 10).map((v) => `- ${v.op} ${tilde(v.path)} (${v.process})`);
	if (violations.length > 10) lines.push(`- …and ${violations.length - 10} more`);
	return ["[sandbox] The host sandbox blocked:", ...lines].join("\n");
}
