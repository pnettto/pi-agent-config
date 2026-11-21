/**
 * Commit Gate — asks before the agent runs `git commit`.
 * "Yes, for the rest of this session" grants the `commits` session permission
 * (shared with /perms and --perms-allow). New/resumed/forked sessions start gated.
 * Blocks commits outright when there is no UI (print/RPC mode).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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
		const choice = await ctx.ui.select(`Agent wants to commit:\n\n  ${command}\n\nAllow?\n${PERMS_HINT}`, [
			"No",
			once,
			session,
		]);

		if (choice === session) {
			grantPerm(ctx, "commits");
			return undefined;
		}
		if (choice === once) return undefined;
		return { block: true, reason: "User declined the commit. Do not retry unless asked." };
	});
}
