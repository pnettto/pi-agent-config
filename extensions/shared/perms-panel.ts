/**
 * Session permissions panel (shared by /perms and the --perms-allow startup
 * picker). Edits a draft; Enter applies it, Esc discards it.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createBrowserPanel, panelOverlay, panelScreen, type panelViewport } from "./panel.ts";
import {
	grantCategory, macCommandMode, macCommands, oncePerSession, parsePermsAllow, permCategories, permGrants, permItems, permNames,
	permPromptCount, PERMS_FLAG, permsFlagPresent, setPermGrants, type MacCommand, type MacMode, type PermCategory, type PermItem,
} from "./perms.ts";
import { removalSession } from "./removal-session.ts";

type GrantRow = { category: PermCategory; item?: PermItem };
type Row = GrantRow | { category: "mac"; command?: MacCommand; item?: never };

const gates: Record<PermCategory, string[]> = {
	accounts: [
		"Gondolin credential broker: asks before a VM command's HTTPS request uses a host account token.",
		"Tokens never enter the VM either way; this only skips the question.",
	],
	commits: ["commit-gate: asks before the agent runs `git commit`."],
	deletions: [
		"permission-gate: asks before shell commands containing `rm` on the host.",
		"Gondolin: asks before unlink/rmdir/rename on host-backed mounts outside the sandbox.",
		"These changes affect real host files.",
	],
	"dangerous-shell": ["permission-gate: sudo, force push, reset --hard, git clean, deploy, publish, raw disk writes, curl | sh…"],
	hawk: [
		"hawk-report: asks before /hawk or the hawk tool posts notes, tasks, files or reports, calls a Hawk API write, or saves a response to a host file.",
		"Reads never ask. Destructive API calls (delete, empty trash, day.set, import) are a separate item.",
	],
	sandbox: [
		"Host sandbox (--no-vm): skips the prompt for bash and file-tool writes in the chosen places for this session.",
		"Items: toolchains (Homebrew, uv…), plugins (audio plug-in folders, Ableton library), nested-git, outside-writes (anything else outside the project).",
		"Never covers secret reads, shell rc files, ~/.pi, keys or launch agents.",
	],
	"time-limit": ["session-time-limit: per-prompt wall-clock budget. Allowing turns the budget off for this session (not saved)."],
};

export const PRESETS: Record<string, { label: string; grants: PermCategory[] }> = {
	n: { label: "Ask everything", grants: [] },
	t: { label: "Trusted dev", grants: ["accounts", "commits", "time-limit"] },
	a: { label: "Allow all", grants: [...permNames] },
};

function inactiveNote(ctx: ExtensionContext, category: PermCategory): string | undefined {
	if (category === "accounts" && !permItems("accounts").length) return "Not active: needs Gondolin";
	if (category === "deletions" && removalSession(ctx).sandboxed) return "Sandboxed: removals never prompt here";
	if (category === "hawk" && !permItems("hawk").length) return "Not active: needs hawk-report";
	if (category === "sandbox" && !permItems("sandbox").length) return "Not active: needs the host sandbox (--no-vm)";
	return undefined;
}

/** Open the panel; resolves to the applied settings, or undefined if cancelled. */
export async function openPermsPanel(ctx: ExtensionContext, options: { title?: string; initial?: readonly string[]; mac?: readonly MacCommand[] } = {}): Promise<{ grants: string[]; mac: Map<MacCommand, MacMode> } | undefined> {
	const draft = new Set(options.initial ?? permGrants(ctx));
	const mac = new Map((options.mac ?? []).map(command => [command, macCommandMode(ctx, command)]));
	let macExpanded = [...mac.values()].includes("On");
	const macReadOn = () => mac.get("mac-git-read") === "On";
	// Item rows are collapsed by default; partly-granted categories start open.
	const expanded = new Set(permNames.filter((category) => [...draft].some((grant) => grant.startsWith(`${category}:`))));
	const rows = (): Row[] => [
		...permNames.flatMap((category) => [{ category },
			...(expanded.has(category) ? permItems(category).map((item) => ({ category, item })) : [])]),
		...(mac.size ? [{ category: "mac" as const }] : []),
		...(macExpanded ? [...mac.keys()].map(command => ({ category: "mac" as const, command })) : []),
	];
	const key = (row: GrantRow) => row.item ? `${row.category}:${row.item.id}` : row.category;
	const whole = (category: PermCategory) => draft.has(category);
	const partial = (category: PermCategory) => [...draft].some((grant) => grant.startsWith(`${category}:`));
	const allowed = (row: GrantRow) => whole(row.category) || (!!row.item && draft.has(key(row)));
	const mark = (row: GrantRow) => allowed(row) ? "[x]" : !row.item && partial(row.category) ? "[-]" : "[ ]";

	function toggle(row: GrantRow) {
		const { category, item } = row;
		if (!item) {
			const on = !whole(category);
			for (const grant of [...draft]) if (grantCategory(grant) === category) draft.delete(grant);
			if (on) draft.add(category);
			return;
		}
		if (whole(category)) {
			// Turning one item off expands the category into the remaining items.
			draft.delete(category);
			for (const other of permItems(category)) if (other.id !== item.id) draft.add(`${category}:${other.id}`);
		} else if (draft.has(key(row))) draft.delete(key(row));
		else draft.add(key(row));
		const items = permItems(category);
		if (items.length && items.every((entry) => draft.has(`${category}:${entry.id}`))) {
			for (const entry of items) draft.delete(`${category}:${entry.id}`);
			draft.add(category);
		}
	}

	let host: Parameters<typeof panelViewport>[0];
	let applied = false;
	await ctx.ui.custom<void>((tui, theme, keys, done) => {
		host = tui;
		return panelScreen(createBrowserPanel<Row>(tui, theme, keys, () => done(undefined), {
			title: options.title ?? "Session permissions",
			group: "Skip approval for",
			items: rows,
			searchText: (row) => row.category === "mac" ? `Mac commands ${row.command ? macCommands[row.command].names : [...mac.keys()].map(command => macCommands[command].names).join(" ")}` : `${row.category} ${row.item ? `${row.item.id} ${row.item.label}` : permCategories[row.category]}`,
			label: (row) => row.category === "mac" ? row.command
				? `   ${mac.get(row.command) === "On" ? "[x]" : "[ ]"} ${macCommands[row.command].label}`
				: `${macReadOn() ? "[-]" : "[ ]"} Mac commands${macExpanded ? " ▾" : " ▸"}` : row.item
				? `   ${mark(row)} ${row.item.label}`
				: `${mark(row)} ${row.category}${permItems(row.category).length ? (expanded.has(row.category) ? " ▾" : " ▸") : ""}${inactiveNote(ctx, row.category) ? " ·" : ""}`,
			status: () => {
				const count = draft.size + (macReadOn() ? 1 : 0);
				return count ? theme.fg("warning", `${count} allowed without asking`) : "No approvals skipped";
			},
			help: "Space toggle · e items · a/t/n presets · ⏎ apply",
			detailTitle: (row) => row.category === "mac" ? (row.command ? `Mac commands › ${macCommands[row.command].label}` : "Mac commands") : row.item ? `${row.category} › ${row.item.label}` : row.category,
			details: (row) => {
				if (row.category === "mac") {
					if (!row.command) return [theme.bold(theme.fg("accent", "Mac commands")), "",
						"Press e to show the commands Gondolin can ask your Mac to run.",
						"Only Git reads can skip approval. All other Mac commands always ask."];
					const entry = macCommands[row.command];
					return [theme.bold(theme.fg("accent", `Mac commands › ${entry.label}`)), "",
						mac.get(row.command) === "On" ? theme.fg("warning", "Allowed for this session (no prompt)") : theme.fg("success", "Asks each time"), "",
						entry.on ? "Space toggles approval for git status, diff, and log. Reads run in a separate Mac sandbox."
							: "Always asks. Commands can run project code with your Mac user’s access.",
						"Presets don’t change this setting."];
				}
				const { category, item } = row;
				const note = inactiveNote(ctx, category);
				const state = allowed(row)
					? theme.fg("warning", "Allowed for this session (no prompt)")
					: !item && partial(category) ? theme.fg("warning", "Partly allowed") : theme.fg("success", "Asks each time");
				const prompts = permPromptCount(ctx, category);
				return [
					theme.bold(theme.fg("accent", item ? `${category} › ${item.label}` : category)),
					item ? `Only ${item.label}; the rest of ${category} keeps asking.` : permCategories[category],
					"", state,
					...(note ? [theme.fg("muted", note)] : []),
					"", theme.fg("accent", "Gate"), ...gates[category],
					"", theme.fg("muted", `Prompted ${prompts} time${prompts === 1 ? "" : "s"} this session.`),
					...(!item && permItems(category).length ? ["", theme.fg("muted", `Press e to allow individual items: ${permItems(category).map((entry) => entry.label).join(", ")}`)] : []),
					"", theme.fg("accent", "Presets"),
					...Object.entries(PRESETS).map(([k, preset]) => `${k}  ${preset.label}${preset.grants.length ? `: ${preset.grants.join(", ")}` : ""}`),
					"", theme.fg("muted", "Grants live in memory only and end with the session. Protected paths always stay blocked."),
				];
			},
			itemAction: (data, row) => {
				if (row.category === "mac") {
					if (!row.command && (data === "e" || data === " ")) {
						macExpanded = !macExpanded;
						tui.requestRender();
					} else if (row.command && data === " " && macCommands[row.command].on) {
						mac.set(row.command, mac.get(row.command) === "On" ? "Ask" : "On");
						tui.requestRender();
					}
					return false;
				}
				if (data === "e" && permItems(row.category).length) {
					if (expanded.has(row.category)) expanded.delete(row.category);
					else expanded.add(row.category);
					tui.requestRender();
					return false;
				}
				if (data !== " ") return false;
				toggle(row);
				tui.requestRender();
				return false;
			},
			action: (data) => {
				const preset = PRESETS[data];
				if (preset) {
					draft.clear();
					for (const grant of preset.grants) draft.add(grant);
				}
				return false;
			},
			confirm: () => {
				applied = true;
				done(undefined);
			},
		}), () => host);
	}, panelOverlay(() => host));
	return applied ? { grants: [...draft], mac } : undefined;
}

function warn(ctx: ExtensionContext, message: string, level: "warning" | "error" = "warning"): void {
	if (ctx.hasUI) ctx.ui.notify(message, level);
	else console.error(message);
}

/** Apply `--perms-allow` once per session (Gondolin calls this before the VM boots). */
export function configureStartupPerms(ctx: ExtensionContext, argv: readonly string[] = process.argv.slice(2)): Promise<void> {
	if (!permsFlagPresent(argv)) return Promise.resolve();
	return oncePerSession(ctx, async () => {
		let categories: string[] | undefined;
		try {
			categories = parsePermsAllow(argv);
		} catch (error) {
			warn(ctx, `${(error as Error).message} No approvals skipped.`, "error");
			return;
		}
		if (!categories) {
			if (ctx.mode !== "tui") {
				warn(ctx, `--${PERMS_FLAG} needs an explicit list outside interactive mode. No approvals skipped.`);
				return;
			}
			categories = (await openPermsPanel(ctx, { title: "Startup permissions — choose approvals to skip", initial: [] }))?.grants;
		}
		if (!categories?.length) return;
		setPermGrants(ctx, categories);
		ctx.ui.notify(`Skipping approvals for ${categories.join(", ")} this session (/perms to change).`, "warning");
	});
}
