/**
 * Host sandbox policy: one source of truth for what is allowed vs. asked.
 * Pure data + matching. The Seatbelt profile (profile.ts) and the file-tool hook
 * both derive from these rules, so bash and read/write/edit behave the same.
 *
 * Rules use a regex subset that both JavaScript and Seatbelt understand:
 * anchors, groups, alternation, [^/], . and * — no \d, lookarounds or (?:).
 */

import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

export type Op = "read" | "write";
export type Decision = "allow" | "ask";
export type Rule =
	| { kind: "subpath"; path: string } // the path and everything beneath it
	| { kind: "literal"; path: string } // exactly this path
	| { kind: "regex"; re: string }; // anchored regex over the absolute path

export interface Grants {
	read: string[];
	write: string[];
}

export interface Rules {
	writeAllow: Rule[];
	writeProtect: Rule[]; // inside writeAllow, but still ask
	readProtect: Rule[];
	readExceptions: Rule[]; // inside readProtect, but allowed
}

export interface PolicyInput {
	root: string; // canonical session start directory (X)
	home: string; // canonical home directory
	tmpDirs: string[]; // canonical temp/cache dirs from the OS ($TMPDIR, DARWIN_USER_*_DIR)
}

/** Caches and tool state under $HOME that may be written without asking. */
export const HOME_WRITE_DIRS = [
	"Library/Caches",
	".cache",
	".npm",
	"Library/pnpm",
	".yarn",
	".bun/install/cache",
	".deno",
	".cargo/registry",
	".cargo/git",
	"go/pkg/mod",
	".gradle/caches",
	".gradle/wrapper",
	".m2/repository",
	".gem",
	"Library/Developer/Xcode/DerivedData",
	".config/configstore",
];
export const HOME_WRITE_FILES = [".node_repl_history", ".python_history", ".lesshst", ".viminfo"];
export const SYSTEM_WRITE_DIRS = ["/private/tmp", "/private/var/tmp"];
export const DEVICE_FILES = ["/dev/null", "/dev/zero", "/dev/tty", "/dev/ptmx", "/dev/dtracehelper"];
export const DEVICE_PATTERNS = ["^/dev/ttys[0-9]+$", "^/dev/fd/"];

/** Inside X, at any depth: these run automatically later or configure tools. */
export const PROTECTED_DIRS = [".git/hooks", ".vscode", ".idea", ".zed", ".pi", ".claude"];
export const PROTECTED_FILES = [
	".git", // the directory entry itself: renaming/removing it would sidestep .git/hooks
	".git/config",
	".gitmodules",
	".envrc",
	".mcp.json",
	"AGENTS.md",
	".npmrc",
	".yarnrc",
	".yarnrc.yml",
	".pnpmfile.cjs",
];

/** Secret file names (in X or $HOME, any depth). Matched against the last path segment. */
export const SECRET_NAMES = [
	"\\.env(\\.[^/]*)?",
	"\\.dev\\.vars",
	"\\.netrc",
	"[^/]*\\.key",
	"[^/]*(key|priv)[^/]*\\.pem", // not every .pem: CA bundles (cacert.pem) must stay readable
	"[^/]*\\.(p12|pfx)",
	"id_(rsa|ed25519|ecdsa|dsa)",
];
export const SECRET_NAME_EXCEPTIONS = ["\\.env\\.(example|sample|template)"];
export const HOME_SECRET_PATHS = [
	".ssh",
	".aws",
	".gnupg",
	".config/gh",
	".docker/config.json",
	".pi/agent/auth.json",
	"Library/Keychains",
];

export function escapeRegex(path: string): string {
	return path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Regex matching `name` (a regex) as a full path segment sequence at any depth under each base. */
function anyDepth(bases: string[], name: string, dir: boolean): Rule {
	const prefix = bases.length === 1 ? escapeRegex(bases[0]) : `(${bases.map(escapeRegex).join("|")})`;
	return { kind: "regex", re: `^${prefix}/(.*/)?${name}${dir ? "(/|$)" : "$"}` };
}

export function buildRules({ root, home, tmpDirs }: PolicyInput): Rules {
	const secretBases = root.startsWith(home + "/") || root === home ? [home] : [root, home];
	return {
		writeAllow: [
			{ kind: "subpath", path: root },
			...[...SYSTEM_WRITE_DIRS, ...tmpDirs].map((path): Rule => ({ kind: "subpath", path })),
			...HOME_WRITE_DIRS.map((rel): Rule => ({ kind: "subpath", path: `${home}/${rel}` })),
			...HOME_WRITE_FILES.map((rel): Rule => ({ kind: "literal", path: `${home}/${rel}` })),
			...DEVICE_FILES.map((path): Rule => ({ kind: "literal", path })),
			...DEVICE_PATTERNS.map((re): Rule => ({ kind: "regex", re })),
		],
		writeProtect: [
			...PROTECTED_DIRS.map((rel) => anyDepth([root], escapeRegex(rel), true)),
			...PROTECTED_FILES.map((rel) => anyDepth([root], escapeRegex(rel), false)),
		],
		readProtect: [
			...SECRET_NAMES.map((name) => anyDepth(secretBases, name, false)),
			...HOME_SECRET_PATHS.map((rel): Rule => ({ kind: "subpath", path: `${home}/${rel}` })),
		],
		readExceptions: SECRET_NAME_EXCEPTIONS.map((name) => anyDepth(secretBases, name, false)),
	};
}

export function matches(rule: Rule, path: string): boolean {
	switch (rule.kind) {
		case "subpath":
			return path === rule.path || path.startsWith(rule.path + "/");
		case "literal":
			return path === rule.path;
		case "regex":
			return new RegExp(rule.re).test(path);
	}
}

const any = (rules: Rule[], path: string) => rules.some((rule) => matches(rule, path));
const granted = (paths: string[], path: string) => paths.some((g) => path === g || path.startsWith(g + "/"));

/** Same precedence as the generated profile: grants > protect > allow > default. */
export function decide(op: Op, path: string, rules: Rules, grants: Grants): Decision {
	if (op === "write") {
		if (granted(grants.write, path)) return "allow";
		if (any(rules.writeProtect, path)) return "ask";
		return any(rules.writeAllow, path) ? "allow" : "ask";
	}
	if (granted(grants.read, path) || any(rules.readExceptions, path)) return "allow";
	return any(rules.readProtect, path) ? "ask" : "allow";
}

/**
 * Decision for Pi's own read/write/edit tools, which bypass the bash sandbox.
 * Adds what Seatbelt cannot see: an in-project file with other hard links may be
 * outside content, so writing it asks.
 */
export function decideFileTool(op: Op, path: string, root: string, rules: Rules, grants: Grants): Decision {
	const decision = decide(op, path, rules, grants);
	if (decision === "ask" || op === "read" || granted(grants.write, path)) return decision;
	try {
		if ((path === root || path.startsWith(root + "/")) && statSync(path).nlink > 1) return "ask";
	} catch {}
	return decision;
}

/**
 * Absolute, symlink-resolved path. Missing trailing components are kept as-is
 * (new files). A dangling symlink has no knowable target and throws.
 */
export function canonical(raw: string, cwd: string, home: string): string {
	let path = resolve(cwd, raw.replace(/^@/, "").replace(/^~(?=\/|$)/, home));
	const missing: string[] = [];
	for (;;) {
		try {
			return resolve(realpathSync(path), ...missing);
		} catch (error: any) {
			if (error?.code !== "ENOENT") throw error;
			let isLink = false;
			try {
				isLink = lstatSync(path).isSymbolicLink();
			} catch {}
			if (isLink) throw new Error(`Dangling symlink: ${path}`);
			const parent = dirname(path);
			if (parent === path) throw error;
			missing.unshift(basename(path));
			path = parent;
		}
	}
}

/**
 * Pi's grep tool runs ripgrep directly (not sandboxed). Drop result lines that come
 * from files the policy would ask about, e.g. "apps/api/.env:3: KEY=…".
 * `base` is the directory the result paths are relative to.
 */
export function hideSecretLines(text: string, base: string, isHidden: (path: string) => boolean): { text: string; hidden: string[] } {
	const hidden = new Set<string>();
	const kept = text.split("\n").filter((line) => {
		const match = /^(.+?)([:-])\d+\2 /.exec(line);
		if (!match) return true;
		const path = resolve(base, match[1]);
		if (!isHidden(path)) return true;
		hidden.add(path);
		return false;
	});
	return { text: kept.join("\n"), hidden: [...hidden] };
}
