/**
 * Session permissions — one in-memory registry of approval prompts the user has
 * chosen to skip for the current session. Every gate (commit-gate,
 * permission-gate, Gondolin credentials/deletions, hawk-report, session-time-limit) reads and
 * writes it, so "Allow for this session" answers, `--perms-allow` and `/perms`
 * all share the same state. Nothing is persisted; grants end with the session.
 *
 * A grant is a whole category ("commits") or one item inside it
 * ("accounts:github", "dangerous-shell:force push").
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export const PERMS_FLAG = "perms-allow";
export const MAC_PACKAGE_TOOL = "gondolin_host_package";
export const MAC_GIT_TOOL = "gondolin_host_git";
export const macCommands = {
	"mac-package": { label: "npm / pnpm", names: "pnpm npm", tool: MAC_PACKAGE_TOOL, on: false },
	"mac-git-read": { label: "Git reads", names: "git status diff log", tool: MAC_GIT_TOOL, on: true },
	"mac-git-commit": { label: "Git commit", names: "git commit", tool: MAC_GIT_TOOL, on: false },
	"mac-git-push": { label: "Git push", names: "git push", tool: MAC_GIT_TOOL, on: false },
} as const;
export type MacCommand = keyof typeof macCommands;
export type MacMode = "On" | "Ask";
export const macCommandIds = Object.keys(macCommands) as MacCommand[];
export const permCategories = {
	accounts: "Use brokered host account credentials",
	commits: "Run git commit",
	deletions: "Remove or rename entries on host-backed mounts",
	"dangerous-shell": "Run other flagged shell commands (e.g. force-push or deploy)",
	hawk: "Post to or change Hawk data (notes, tasks, files, reports, API writes)",
	sandbox: "Host sandbox (--no-vm): write outside the project without asking (secret reads still ask)",
	"time-limit": "Turn off the per-prompt time limit",
} as const;
export type PermCategory = keyof typeof permCategories;
export const permNames = Object.keys(permCategories) as PermCategory[];
export type PermItem = { id: string; label: string };

// Pi loads extensions with separate module caches. Share state through a
// process-wide registry keyed by session ID.
type Registry = {
	grants: Map<string, Set<string>>;
	prompts: Map<string, Map<PermCategory, number>>;
	items: Map<PermCategory, PermItem[]>;
	listeners: Set<(sessionId: string) => void>;
	startup: Map<string, Promise<void>>;
	macModes?: Map<string, Partial<Record<MacCommand, MacMode>>>;
};
const key = Symbol.for("pi.extensions.perms.v1");
const global = globalThis as typeof globalThis & { [key]?: Registry };
const registry = global[key] ??= { grants: new Map(), prompts: new Map(), items: new Map(), listeners: new Set(), startup: new Map() };
type SessionContext = Pick<ExtensionContext, "sessionManager">;
const sid = (ctx: SessionContext) => ctx.sessionManager.getSessionId();

export const isPermCategory = (name: string): name is PermCategory => Object.hasOwn(permCategories, name);
const grantKey = (category: PermCategory, item?: string) => item === undefined ? category : `${category}:${item}`;
export const grantCategory = (grant: string) => grant.split(":", 1)[0] as PermCategory;

function changed(ctx: SessionContext): void {
	const id = sid(ctx);
	for (const listener of [...registry.listeners]) {
		try {
			listener(id);
		} catch {
			// A broken listener must not break a gate decision.
		}
	}
}

/** Replace all grants for the session (category or category:item strings). */
export function setPermGrants(ctx: SessionContext, grants: readonly string[]): void {
	const id = sid(ctx);
	const next = new Set(grants.filter((grant) => isPermCategory(grantCategory(grant))));
	const previous = registry.grants.get(id) ?? new Set<string>();
	if (next.size) registry.grants.set(id, next);
	else registry.grants.delete(id);
	if (next.size !== previous.size || [...next].some((grant) => !previous.has(grant))) changed(ctx);
}

export function permGrants(ctx: SessionContext): string[] {
	const order = (grant: string) => permNames.indexOf(grantCategory(grant));
	return [...(registry.grants.get(sid(ctx)) ?? [])].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
}

/** True when the whole category, or (if given) the specific item, is granted. */
export function permAllows(ctx: SessionContext, category: PermCategory, item?: string): boolean {
	const grants = registry.grants.get(sid(ctx));
	return !!grants && (grants.has(category) || (item !== undefined && grants.has(grantKey(category, item))));
}

export function grantPerm(ctx: SessionContext, category: PermCategory, item?: string): void {
	if (permAllows(ctx, category, item)) return;
	setPermGrants(ctx, [...permGrants(ctx), grantKey(category, item)]);
}

/** Revoke one item, or the category together with all of its items. */
export function revokePerm(ctx: SessionContext, category: PermCategory, item?: string): void {
	const grants = permGrants(ctx);
	if (item === undefined) return setPermGrants(ctx, grants.filter((grant) => grantCategory(grant) !== category));
	// Revoking one item of a whole-category grant keeps the remaining known items.
	const expanded = grants.includes(category)
		? [...grants.filter((grant) => grant !== category), ...permItems(category).map((entry) => grantKey(category, entry.id))]
		: grants;
	setPermGrants(ctx, expanded.filter((grant) => grant !== grantKey(category, item)));
}

// Separate from grants and presets. Only the explicit Mac setting can turn on a read action.
export function macCommandMode(ctx: SessionContext, command: MacCommand): MacMode {
	return macCommands[command].on && registry.macModes?.get(sid(ctx))?.[command] === "On" ? "On" : "Ask";
}

export function setMacCommandMode(ctx: SessionContext, command: MacCommand, mode: MacMode): void {
	if (!Object.hasOwn(macCommands, command) || !["Ask", "On"].includes(mode) || (mode === "On" && !macCommands[command].on)) {
		throw new Error(`Unsupported Mac command setting: ${command} ${mode}`);
	}
	if (macCommandMode(ctx, command) === mode) return;
	const modes = registry.macModes ??= new Map();
	const session = { ...modes.get(sid(ctx)) };
	if (mode === "Ask") delete session[command];
	else session[command] = mode;
	if (Object.keys(session).length) modes.set(sid(ctx), session);
	else modes.delete(sid(ctx));
	changed(ctx);
}

export function resetMacCommands(ctx: SessionContext): void {
	if (registry.macModes?.delete(sid(ctx))) changed(ctx);
}

/** Clear grants, blocks and prompt counters (session lifecycle). */
export function clearPerms(ctx: SessionContext): void {
	registry.prompts.delete(sid(ctx));
	resetMacCommands(ctx);
	setPermGrants(ctx, []);
}

export function notePermPrompt(ctx: SessionContext, category: PermCategory): void {
	const id = sid(ctx);
	const counts = registry.prompts.get(id) ?? new Map<PermCategory, number>();
	counts.set(category, (counts.get(category) ?? 0) + 1);
	registry.prompts.set(id, counts);
}

export const permPromptCount = (ctx: SessionContext, category: PermCategory) => registry.prompts.get(sid(ctx))?.get(category) ?? 0;

/** Gates publish the finer-grained items they understand (services, danger reasons). */
export function registerPermItems(category: PermCategory, items: readonly PermItem[]): void {
	registry.items.set(category, [...items]);
}

export const permItems = (category: PermCategory): PermItem[] => registry.items.get(category) ?? [];

export function onPermsChange(listener: (sessionId: string) => void): () => void {
	registry.listeners.add(listener);
	return () => registry.listeners.delete(listener);
}

/** Run the startup selection once per session, however many extensions ask. */
export function oncePerSession(ctx: SessionContext, run: () => Promise<void>): Promise<void> {
	const id = sid(ctx);
	let pending = registry.startup.get(id);
	if (!pending) registry.startup.set(id, pending = run());
	return pending;
}

export function describeGrants(ctx: SessionContext): string {
	const grants = permGrants(ctx);
	return grants.length ? grants.join(", ") : "none (every approval asks)";
}

/**
 * Parse `/perms` arguments: `commits`, `+commits`, `-commits`, `accounts:github`.
 * Returns grants to add and remove, or an error message.
 */
export function parsePermEdits(text: string): { add: string[]; remove: string[] } | { error: string } {
	const add: string[] = [], remove: string[] = [];
	for (const raw of text.split(/[\s,]+/).filter(Boolean)) {
		const removing = raw.startsWith("-");
		const token = raw.replace(/^[+-]/, "");
		const [category, item] = [grantCategory(token), token.includes(":") ? token.slice(token.indexOf(":") + 1) : undefined];
		if (!isPermCategory(category)) return { error: `Unknown permission "${token}". Choose from ${permNames.join(", ")}.` };
		const known = permItems(category);
		if (item !== undefined && (!item || (known.length && !known.some((entry) => entry.id === item)))) {
			return { error: `Unknown ${category} item "${item}".${known.length ? ` Choose from ${known.map((entry) => entry.id).join(", ")}.` : ""}` };
		}
		(removing ? remove : add).push(grantKey(category, item));
	}
	return { add, remove };
}

/** Is `--perms-allow` present on the command line at all? */
export const permsFlagPresent = (argv: readonly string[]) => argv.some((arg) => arg === `--${PERMS_FLAG}` || arg.startsWith(`--${PERMS_FLAG}=`));

// Pi's string flags require a value. Register as boolean so a bare flag works,
// then recover the optional value from argv after Pi recognizes the flag.
export function parsePermsAllow(argv: readonly string[]): string[] | undefined {
	const option = `--${PERMS_FLAG}`;
	const matches = argv.flatMap((arg, i) => {
		if (arg.startsWith(`${option}=`)) return [arg.slice(option.length + 1)];
		if (arg !== option) return [];
		const next = argv[i + 1];
		if (next && !next.startsWith("-") && !next.startsWith("@")) {
			throw new Error(`Use ${option}=CATEGORY,... for an explicit list, or ${option}= before an initial prompt to open the picker.`);
		}
		return [""];
	});
	if (matches.length > 1) throw new Error(`Specify ${option} only once.`);
	const value = matches[0]?.trim();
	if (!value) return undefined;
	const names = value.split(",").map((name) => name.trim());
	// CATEGORY or CATEGORY:ITEM (items are checked when the owning extension registered them).
	const unknown = names.filter((name) => {
		const category = grantCategory(name);
		if (!isPermCategory(category)) return true;
		if (!name.includes(":")) return false;
		const item = name.slice(name.indexOf(":") + 1);
		const known = permItems(category);
		return !item || (known.length > 0 && !known.some((entry) => entry.id === item));
	});
	if (unknown.length) {
		throw new Error(`Unknown ${option} categories: ${unknown.map((name) => JSON.stringify(name)).join(", ")}. Choose from ${permNames.join(", ")}.`);
	}
	return [...new Set(names)];
}

/** Appended to approval dialogs so the panel is discoverable. */
export const PERMS_HINT = "Tip: /perms manages what this session may do without asking.";
