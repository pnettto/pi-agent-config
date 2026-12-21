/**
 * /perms — choose which approval prompts this session may skip.
 *
 *   /perms                     open the panel (Space toggle, presets, Enter apply)
 *   /perms commits accounts    allow categories (or items: accounts:github)
 *   /perms -commits            ask again
 *   /perms all | reset | status
 *
 * `pi --perms-allow[=CATEGORY,...]` applies grants at startup (bare flag opens
 * the panel). Grants are in-memory, shared with every gate's "Allow for this
 * session" answer, and cleared when the session ends. The footer shows a
 * warning while anything is allowed.
 */
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { configureStartupPerms, openPermsPanel } from "./shared/perms-panel.ts";
import {
	clearPerms, describeGrants, grantCategory, macCommandIds, macCommandMode, macCommands, onPermsChange,
	parsePermEdits, permCategories, permGrants, permItems, permNames, PERMS_FLAG, resetMacCommands, setMacCommandMode, setPermGrants,
} from "./shared/perms.ts";

const STATUS_KEY = "perms";

export default function (pi: ExtensionAPI) {
	pi.registerFlag(PERMS_FLAG, {
		description: "Skip selected approval prompts for this session (bare flag opens the picker).\n"
			+ `                              --${PERMS_FLAG}=CATEGORY,... supports: ${permNames.join(", ")}`,
		type: "boolean",
		default: false,
	});

	let current: ExtensionContext | undefined;
	let unsubscribe: (() => void) | undefined;
	const paint = () => {
		const ctx = current;
		if (!ctx?.hasUI) return;
		const grants = permGrants(ctx);
		if (macCommandMode(ctx, "mac-git-read") === "On") grants.push("Mac Git reads");
		ctx.ui.setStatus(STATUS_KEY, grants.length ? ctx.ui.theme.fg("warning", `⚠ perms: ${grants.join(", ")}`) : undefined);
	};

	pi.on("session_start", async (event, ctx) => {
		current = ctx;
		unsubscribe?.();
		unsubscribe = onPermsChange((id) => {
			if (current && current.sessionManager.getSessionId() === id) paint();
		});
		if (event.reason === "startup") await configureStartupPerms(ctx);
		paint();
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		unsubscribe?.();
		unsubscribe = undefined;
		clearPerms(ctx);
		if (ctx.hasUI) ctx.ui.setStatus(STATUS_KEY, undefined);
		current = undefined;
	});

	pi.registerCommand("perms", {
		description: "Manage session approvals: /perms [category|-category|all|reset|status]",
		getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
			const words = prefix.split(/\s+/);
			const last = words.pop() ?? "";
			const head = words.length ? `${words.join(" ")} ` : "";
			const sign = /^[+-]/.test(last) ? last[0] : "";
			const options = [
				...(words.length ? [] : ["all", "reset", "status"].map((value) => ({ value, label: value, description: "" }))),
				...permNames.flatMap((name) => [
					{ value: `${sign}${name}`, label: `${sign}${name}`, description: permCategories[name] },
					...permItems(name).map((item) => ({ value: `${sign}${name}:${item.id}`, label: `${sign}${name}:${item.id}`, description: item.label })),
				]),
			].filter((option) => option.value.startsWith(last)).map((option) => ({ ...option, value: head + option.value }));
			return options.length ? options : null;
		},
		handler: async (args, ctx) => {
			current = ctx;
			const arg = args.trim();
			const tools = new Set(pi.getAllTools().map(({ name }) => name));
			const mac = macCommandIds.filter(id => tools.has(macCommands[id].tool));
			const notify = (level: "info" | "warning" = "info") => ctx.ui.notify(
				[`Session permissions: ${describeGrants(ctx)}`, ...mac.map(id => {
					const mode = macCommandMode(ctx, id);
					return `Mac ${macCommands[id].label}: ${mode === "Ask" ? "Ask every time" : mode}`;
				})].join("\n"),
				level,
			);
			if (!arg) {
				if (ctx.mode !== "tui") return notify();
				const settings = await openPermsPanel(ctx, { mac });
				if (!settings) return;
				for (const [command, mode] of settings.mac) setMacCommandMode(ctx, command, mode);
				setPermGrants(ctx, settings.grants);
				return notify(settings.grants.length || settings.mac.get("mac-git-read") === "On" ? "warning" : "info");
			}
			const lower = arg.toLowerCase();
			if (lower === "status" || lower === "list") return notify();
			if (["reset", "none", "off"].includes(lower)) {
				resetMacCommands(ctx);
				setPermGrants(ctx, []);
				return ctx.ui.notify("Every approval asks again.", "info");
			}
			if (lower === "all") {
				setPermGrants(ctx, permNames);
				return notify("warning");
			}
			const edits = parsePermEdits(arg);
			if ("error" in edits) return ctx.ui.notify(edits.error, "error");
			let grants = permGrants(ctx);
			for (const grant of edits.remove) {
				if (grant.includes(":")) {
					const category = grantCategory(grant);
					// Expand a whole-category grant so only the named item is revoked.
					if (grants.includes(category)) grants = [...grants.filter((g) => g !== category), ...permItems(category).map((item) => `${category}:${item.id}`)];
					grants = grants.filter((g) => g !== grant);
				} else grants = grants.filter((g) => grantCategory(g) !== grant);
			}
			for (const grant of edits.add) {
				if (!grant.includes(":")) grants = grants.filter((g) => grantCategory(g) !== grant);
				if (!grants.includes(grant) && !grants.includes(grantCategory(grant))) grants.push(grant);
			}
			setPermGrants(ctx, grants);
			notify(grants.length ? "warning" : "info");
		},
	});
}
