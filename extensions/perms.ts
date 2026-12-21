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
	clearPerms, describeGrants, grantCategory, MAC_PACKAGE_TOOL, macPackageBlocked, onPermsChange,
	parsePermEdits, permCategories, permGrants, permItems, permNames, PERMS_FLAG, setMacPackageBlocked, setPermGrants,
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
			const showMacPackage = pi.getAllTools().some(({ name }) => name === MAC_PACKAGE_TOOL);
			const notify = (level: "info" | "warning" = "info") => ctx.ui.notify(
				`Session permissions: ${describeGrants(ctx)}${showMacPackage ? ` · Mac package commands: ${macPackageBlocked(ctx) ? "Block" : "Ask every time"}` : ""}`,
				level,
			);
			if (!arg) {
				if (ctx.mode !== "tui") return notify();
				const settings = await openPermsPanel(ctx, { showMacPackage });
				if (!settings) return;
				if (showMacPackage) setMacPackageBlocked(ctx, settings.blockMacPackage);
				setPermGrants(ctx, settings.grants);
				return notify(settings.grants.length ? "warning" : "info");
			}
			const lower = arg.toLowerCase();
			if (lower === "status" || lower === "list") return notify();
			if (["reset", "none", "off"].includes(lower)) {
				setMacPackageBlocked(ctx, false);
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
