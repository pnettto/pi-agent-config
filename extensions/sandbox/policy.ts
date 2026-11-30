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
	writeOverride: Rule[]; // allowed even when protected (enabled /perms sandbox items)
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

/**
 * Outside X: never writable through a /perms sandbox item (they change what runs
 * later or hold credentials). Explicit per-path approvals still can.
 */
export const HOME_WRITE_PROTECT = [
	...HOME_SECRET_PATHS,
	".pi",
	"Library/LaunchAgents",
	".config/git",
	".config/fish",
	".gitconfig",
	".zshrc",
	".zshenv",
	".zprofile",
	".zlogin",
	".bashrc",
	".bash_profile",
	".profile",
];
export const SYSTEM_WRITE_PROTECT = ["/Library/LaunchAgents", "/Library/LaunchDaemons", "/etc", "/private/etc"];

/** Session-only `/perms sandbox:<item>` switches (host sandbox only). Secret reads are never covered. */
export const SANDBOX_ITEMS = [
	{ id: "toolchains", label: "Homebrew, uv, pyenv, rustup and Pi lock files" },
	{ id: "plugins", label: "audio plug-in folders and the Ableton library" },
	{ id: "nested-git", label: ".git, .gitmodules and AGENTS.md of repos nested below the project" },
	{ id: "outside-writes", label: "any write outside the project (shell rc, ~/.pi, keys and launch agents excepted)" },
] as const;
export type SandboxItem = (typeof SANDBOX_ITEMS)[number]["id"];
export const isSandboxItem = (id: string): id is SandboxItem => SANDBOX_ITEMS.some((item) => item.id === id);

export function escapeRegex(path: string): string {
	return path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Regex matching `name` (a regex) as a full path segment sequence at any depth under each base. */
function anyDepth(bases: string[], name: string, dir: boolean): Rule {
	const prefix = bases.length === 1 ? escapeRegex(bases[0]) : `(${bases.map(escapeRegex).join("|")})`;
	return { kind: "regex", re: `^${prefix}/(.*/)?${name}${dir ? "(/|$)" : "$"}` };
}

/** A first path segment below X that is not `.git` (Seatbelt regexes have no lookahead). */
const NOT_GIT_SEGMENT = "([^./][^/]*|\\.[^g/][^/]*|\\.g[^i/][^/]*|\\.gi[^t/][^/]*|\\.git[^/][^/]*|\\.|\\.g|\\.gi)";

function itemRules(item: SandboxItem, { root, home }: PolicyInput): { allow: Rule[]; override: Rule[] } {
	const sub = (path: string): Rule => ({ kind: "subpath", path });
	const nested = `^${escapeRegex(root)}/${NOT_GIT_SEGMENT}/(.*/)?`;
	switch (item) {
		case "toolchains":
			return {
				allow: [
					...["/opt/homebrew", "/usr/local/Homebrew", "/usr/local/Cellar", "/usr/local/var/homebrew"].map(sub),
					...[".local/share/uv", ".local/bin", ".pyenv", ".rustup", ".cargo/bin"].map((rel) => sub(`${home}/${rel}`)),
				],
				// Lock files next to Pi's settings (inside protected ~/.pi), nothing else there.
				override: [{ kind: "regex", re: `^${escapeRegex(`${home}/.pi/agent`)}/(install/)?[^/]*\\.lock(/|$)` }],
			};
		case "plugins":
			return { allow: [`${home}/Library/Audio/Plug-Ins`, "/Library/Audio/Plug-Ins", `${home}/Music/Ableton`].map(sub), override: [] };
		case "nested-git":
			return {
				allow: [],
				override: [
					{ kind: "regex", re: `${nested}\\.git(/|$)` },
					{ kind: "regex", re: `${nested}(\\.gitmodules|AGENTS\\.md)$` },
				],
			};
		case "outside-writes":
			return { allow: [{ kind: "regex", re: "^/" }], override: [] };
	}
}

export function buildRules(input: PolicyInput, items: readonly SandboxItem[] = []): Rules {
	const { root, home, tmpDirs } = input;
	const secretBases = root.startsWith(home + "/") || root === home ? [home] : [root, home];
	const extra = items.map((item) => itemRules(item, input));
	return {
		writeAllow: [
			...extra.flatMap((e) => e.allow),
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
			...[...HOME_WRITE_PROTECT.map((rel) => `${home}/${rel}`), ...SYSTEM_WRITE_PROTECT]
				.filter((path) => !within(root, path)) // never protect the whole project
				.map((path): Rule => ({ kind: "subpath", path })),
		],
		writeOverride: extra.flatMap((e) => e.override),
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
/** Is `path` equal to or below `dir`? */
export const within = (path: string, dir: string) => path === dir || path.startsWith(dir === "/" ? "/" : dir + "/");

/**
 * What "Allow for this session" grants for a write outside X: the parent folder,
 * so tools that create many files there (installers, caches with random names)
 * ask once. Falls back to the exact path when the folder would be too broad
 * (/, top-level dirs, $HOME and its direct children), contains X, or touches a
 * protected location. Reads, devices (/dev/…) and paths inside X stay exact.
 */
export function sessionGrantPath(op: Op, path: string, input: PolicyInput): string {
	const { root, home } = input;
	// Devices are granted one by one: a folder grant here would be all of /dev.
	if (op === "read" || within(path, root) || within(path, "/dev")) return path;
	const dir = dirname(path);
	const depth = (p: string) => p.split("/").filter(Boolean).length;
	const broad = within(dir, home) ? depth(dir) - depth(home) < 2 : depth(dir) < 3;
	const protectedPaths = [...HOME_WRITE_PROTECT.map((rel) => `${home}/${rel}`), ...SYSTEM_WRITE_PROTECT];
	if (broad || within(root, dir) || protectedPaths.some((p) => within(dir, p) || within(p, dir))) return path;
	return dir;
}

/**
 * The /perms sandbox items that would allow every request (writes only), or
 * undefined when some request is a read or not covered. Most specific first.
 */
export function coveringItems(requests: readonly { op: Op; path: string }[], input: PolicyInput): SandboxItem[] | undefined {
	if (requests.length === 0) return undefined;
	const picked = new Set<SandboxItem>();
	const none: Grants = { read: [], write: [] };
	for (const { op, path } of requests) {
		if (op !== "write") return undefined;
		const item = SANDBOX_ITEMS.find(({ id }) => decide("write", path, buildRules(input, [id]), none) === "allow");
		if (!item) return undefined;
		picked.add(item.id);
	}
	return [...picked];
}

const granted = (paths: string[], path: string) => paths.some((g) => path === g || path.startsWith(g + "/"));

/** Same precedence as the generated profile: grants > protect > allow > default. */
export function decide(op: Op, path: string, rules: Rules, grants: Grants): Decision {
	if (op === "write") {
		if (granted(grants.write, path) || any(rules.writeOverride, path)) return "allow";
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
