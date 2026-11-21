/**
 * Permission Gate — asks before running destructive / hard-to-reverse bash commands.
 * Dangerous-command checks always apply; rm prompts are skipped in sandboxed sessions
 * (Gondolin VM or the macOS host sandbox), where removals are already contained.
 * Blocks when there is no approval UI (print/JSON mode); RPC can approve via UI.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { removalSession, resetRemovalSession } from "./shared/removal-session.ts";
import { clearPerms, grantPerm, notePermPrompt, permAllows, PERMS_HINT, registerPermItems } from "./shared/perms.ts";

const dangerousPatterns: { re: RegExp; why: string }[] = [
	{ re: /\bsudo\b/, why: "sudo" },
	{ re: /\b(chmod|chown)\b.*\b777\b/, why: "world-writable permissions" },
	{ re: /\bgit\s+push\b.*(--force\b|--force-with-lease\b|\s-f\b|\s\+\S)/, why: "force push" },
	{ re: /\bgit\s+reset\s+.*--hard\b/, why: "git reset --hard" },
	{ re: /\bgit\s+clean\b.*-[a-z]*f/, why: "git clean -f" },
	{ re: /\bgit\s+branch\s+.*-D\b/, why: "force branch delete" },
	{ re: /\bgit\s+(checkout|restore)\s+(--\s+)?\.(\s|$)/, why: "discard all working changes" },
	{ re: /\bgit\s+stash\s+(drop|clear)\b/, why: "drop stash" },
	{ re: /\bdeno\s+task\s+deploy\b|\bdeno\s+deploy\b/, why: "deploy" },
	{ re: /\b(npm|pnpm|yarn)\s+publish\b/, why: "publish package" },
	{ re: /\b(mkfs|dd\s+if=)/, why: "disk-level write" },
	{ re: /\bDROP\s+(TABLE|DATABASE)\b|\bTRUNCATE\s+TABLE\b/i, why: "destructive SQL" },
	{ re: />\s*\/dev\/(sd|disk)/, why: "write to raw disk" },
	{ re: /\b(curl|wget)\b[^|]*\|\s*(sh|bash|zsh)\b/, why: "pipe remote script to shell" },
];

// Inspect the whole command, not just its first executable: wrappers (env,
// command, bash -c, xargs, busybox, ...) and compound commands can all run rm.
// This deliberately also matches literal rm in quoted data/comments. It is a
// conservative lexical tripwire, NOT a shell interpreter or filesystem policy;
// dynamically computed commands and scripts without literal rm are out of scope.
function containsRm(command: string): boolean {
	const normalized = command.replace(/\\\r?\n/g, "").replace(/[\\'"]/g, "");
	return /(^|[^\w.-])rm(?=$|[\s;&|()<>{}])/m.test(normalized);
}

export default function (pi: ExtensionAPI) {
	registerPermItems("dangerous-shell", [...new Set(dangerousPatterns.map((p) => p.why))].map((why) => ({ id: why, label: why })));
	// Grants are cleared on shutdown (which precedes every non-startup
	// session_start), never on session_start: startup grants and restored
	// /time-limit choices may already have been applied by then.
	pi.on("session_start", (_event, ctx) => resetRemovalSession(ctx));
	pi.on("session_shutdown", (_event, ctx) => {
		resetRemovalSession(ctx);
		clearPerms(ctx);
	});
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash") return undefined;

		const command = String(event.input.command ?? "");
		const state = removalSession(ctx);
		const hits = [...new Set(dangerousPatterns
			.filter((p) => p.re.test(command) && !permAllows(ctx, "dangerous-shell", p.why)).map((p) => p.why))];
		const needsRemovalApproval = !state.sandboxed && !permAllows(ctx, "deletions") && containsRm(command);
		if (needsRemovalApproval) hits.unshift("rm deletion");
		if (hits.length === 0) return undefined;

		if (!ctx.hasUI) {
			return { block: true, reason: `Dangerous command blocked (${hits.join(", ")}); no UI to confirm` };
		}

		// The session option grants exactly the categories listed in this dialog.
		let choice: string | undefined;
		try {
			if (needsRemovalApproval) notePermPrompt(ctx, "deletions");
			if (hits.length > Number(needsRemovalApproval)) notePermPrompt(ctx, "dangerous-shell");
			pi.events?.emit("notify:attention", { source: "permission-gate" });
			choice = await ctx.ui.select(`⚠️  Dangerous command (${hits.join(", ")}):\n\n  ${command}\n\nAllow?\nSession approval covers ${hits.join(", ")} for the rest of this session${needsRemovalApproval ? ", including removals on all host-backed mounts" : ""}.\n${PERMS_HINT}`, [
				"No",
				"Yes, run it",
				"Allow in this session",
			]);
		} catch {
			return { block: true, reason: "Approval unavailable; command blocked" };
		}

		const allowSession = choice === "Allow in this session";
		if ((choice !== "Yes, run it" && !allowSession) || ctx.signal?.aborted || removalSession(ctx) !== state) {
			return { block: true, reason: "Command not approved. Do not retry unless asked." };
		}
		if (allowSession) {
			for (const hit of hits) {
				if (hit === "rm deletion") grantPerm(ctx, "deletions");
				else grantPerm(ctx, "dangerous-shell", hit);
			}
		}
		return undefined;
	});
}
