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

const EPERM = /Operation not permitted|\bEPERM\b|\[Errno 1\]/i;

/** Does command output report a permission error (what a Seatbelt denial looks like to the program)? */
export const mentionsEperm = (text: string): boolean => EPERM.test(text);

const QUOTED = /(['"\u2018\u201c])((?:~\/|\/)[^'"\u2019\u201d]*)['"\u2019\u201d]/g;
const BARE = /(^|[\s(=[<,])((?:~\/|\/)[^\s'"\u2019\u201d)\]>,]*)/g;

/**
 * Fallback when the log has nothing: absolute or ~ paths on output lines that
 * report "Operation not permitted". The caller keeps only those the policy would
 * deny, so ordinary permission errors inside allowed places never prompt.
 */
export function pathsFromEperm(text: string): string[] {
	const found = new Set<string>();
	for (const line of text.split("\n")) {
		if (!EPERM.test(line)) continue;
		const hits: { path: string; at: number }[] = [];
		// Quoted first, so paths with spaces survive (Python: '/Users/me/My Docs/x').
		const rest = line.replace(QUOTED, (match, _open, path, at) => {
			hits.push({ path, at });
			return " ".repeat(match.length);
		});
		for (const match of rest.matchAll(BARE)) hits.push({ path: match[2], at: match.index! + match[1].length });
		// "/bin/bash: line 1: /x: Operation not permitted": the leading program is not the target.
		const targets = hits.length > 1 ? hits.filter((hit) => hit.at > 0) : hits;
		for (const { path } of targets) {
			const clean = path.replace(/[:.,;]+$/, "");
			if (clean.length > 1 && clean !== "~/") found.add(clean);
		}
	}
	return [...found];
}

/** Tool-result note for the model; undefined when nothing was blocked. */
export function describeViolations(violations: Violation[], home: string): string | undefined {
	if (violations.length === 0) return undefined;
	const tilde = (path: string) => (path === home || path.startsWith(home + "/") ? "~" + path.slice(home.length) : path);
	const lines = violations.slice(0, 10).map((v) => `- ${v.op} ${tilde(v.path)} (${v.process})`);
	if (violations.length > 10) lines.push(`- …and ${violations.length - 10} more`);
	return ["[sandbox] The host sandbox blocked:", ...lines].join("\n");
}
