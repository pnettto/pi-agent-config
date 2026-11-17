import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export const YOLO_FLAG = "yolo-allow";
export const yoloCategories = {
	accounts: "Use brokered host account credentials",
	commits: "Run git commit",
	deletions: "Remove or rename entries on host-backed mounts",
	"dangerous-shell": "Run other flagged shell commands (e.g. force-push or deploy)",
	"time-limit": "Turn off the per-prompt time limit",
} as const;
export type YoloCategory = keyof typeof yoloCategories;
export const yoloNames = Object.keys(yoloCategories) as YoloCategory[];

// Pi loads extensions with separate module caches. Share grants in memory only,
// keyed by session ID, and clear them when the Gondolin runtime shuts down.
const key = Symbol.for("pi.extensions.yolo-allow.v1");
const registry = globalThis as typeof globalThis & { [key]?: Map<string, Set<YoloCategory>> };
const grants = registry[key] ??= new Map<string, Set<YoloCategory>>();
type SessionContext = Pick<ExtensionContext, "sessionManager">;

export function setYoloAllowances(ctx: SessionContext, categories: YoloCategory[]): void {
	const id = ctx.sessionManager.getSessionId();
	if (categories.length) grants.set(id, new Set(categories));
	else grants.delete(id);
}

export function yoloAllows(ctx: SessionContext, category: YoloCategory): boolean {
	return grants.get(ctx.sessionManager.getSessionId())?.has(category) ?? false;
}

export function revokeYoloAllowance(ctx: SessionContext, category: YoloCategory): void {
	grants.get(ctx.sessionManager.getSessionId())?.delete(category);
}

// Pi's string flags require a value. Register as boolean so a bare flag works,
// then recover the optional value from argv after Pi recognizes the flag.
export function parseYoloAllow(argv: readonly string[]): YoloCategory[] | undefined {
	const option = `--${YOLO_FLAG}`;
	const matches = argv.flatMap((arg, i) => {
		if (arg.startsWith(`${option}=`)) return [arg.slice(option.length + 1)];
		if (arg !== option) return [];
		const next = argv[i + 1];
		if (next && !next.startsWith("-") && !next.startsWith("@")) {
			throw new Error(`Use ${option}=CATEGORY,... for an explicit list, or ${option}= before an initial prompt to open the checklist.`);
		}
		return [""];
	});
	if (matches.length > 1) throw new Error(`Specify ${option} only once.`);
	const value = matches[0]?.trim();
	if (!value) return undefined;
	const names = value.split(",").map((name) => name.trim());
	const unknown = names.filter((name) => !Object.hasOwn(yoloCategories, name));
	if (unknown.length) {
		throw new Error(`Unknown ${option} categories: ${unknown.map((name) => JSON.stringify(name)).join(", ")}. Choose from ${yoloNames.join(", ")}.`);
	}
	return [...new Set(names)] as YoloCategory[];
}
