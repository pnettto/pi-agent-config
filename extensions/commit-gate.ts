/**
 * Commit Gate — asks before the agent runs `git commit`.
 * "Yes, for the rest of this session" grants the `commits` session permission
 * (shared with /perms and --perms-allow). New/resumed/forked sessions start gated.
 * Blocks commits outright when there is no UI (print/RPC mode).
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { GateSpec } from "./shared/gate-card.ts";
import { grantPerm, notePermPrompt, permAllows, PERMS_HINT } from "./shared/perms.ts";

// Matches `git commit`, `git -C dir commit`, `git -c k=v commit --amend`, etc.
const commitRe = /\bgit(\s+(-C|-c)\s+\S+|\s+--?[\w-]+(=\S+)?)*\s+commit\b/;

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash") return undefined;
		const command = String(event.input.command ?? "");
		if (!commitRe.test(command)) return undefined;
		if (permAllows(ctx, "commits")) return undefined;

		if (!ctx.hasUI) {
			return { block: true, reason: "git commit requires user approval; no UI to confirm" };
		}

		const once = "Yes, this once";
		const session = "Yes, for the rest of this session";
		notePermPrompt(ctx, "commits");
		pi.events?.emit("notify:attention", { source: "commit-gate" });
		// TUI: calm card (same choices); elsewhere the plain select.
		const options = ["No", once, session];
		const choice = await askCard(ctx, (theme) => ({
			tone: "calm",
			title: "Commit",
			subtitle: "The agent wants to run git commit",
			body: command.split("\n").map((line) => `  ${theme.fg("text", line)}`),
			question: "Allow?",
			options,
			notes: [PERMS_HINT],
		}), `Agent wants to commit:\n\n  ${command}\n\nAllow?\n${PERMS_HINT}`, options);

		if (choice === session) {
			grantPerm(ctx, "commits");
			return undefined;
		}
		if (choice === once) return undefined;
		return { block: true, reason: "User declined the commit. Do not retry unless asked." };
	});
}

// The card module needs pi-tui, so load it only for TUI prompts; other modes use the plain select.
async function askCard(ctx: ExtensionContext, spec: (theme: any) => GateSpec, title: string, options: string[]): Promise<string | undefined> {
	if (ctx.mode !== "tui") return ctx.ui.select(title, options);
	const { askGate } = await import("./shared/gate-card.ts");
	return askGate(ctx, spec, title, options);
}
