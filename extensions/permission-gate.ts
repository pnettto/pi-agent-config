/**
 * Permission Gate — asks before running destructive / hard-to-reverse bash commands.
 * Dangerous-command checks always apply; rm prompts are skipped in sandboxed sessions
 * (Gondolin VM or the macOS host sandbox), where removals are already contained.
 * Blocks when there is no approval UI (print/JSON mode); RPC can approve via UI.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { GateSpec } from "./shared/gate-card.ts";
import { removalSession, resetRemovalSession } from "./shared/removal-session.ts";
import { clearPerms, grantPerm, notePermPrompt, permAllows, PERMS_HINT, registerPermItems } from "./shared/perms.ts";
import { panelView } from "./shared/dialogs.ts";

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

// ── Prompt preview ─────────────────────────────────────────────────────────
// Long commands (e.g. heredoc test scripts) are condensed to the flagged lines
// plus context, with the matched text highlighted. "View full command" in the
// dialog shows everything. Detection itself is unchanged.

const FULL_MAX_LINES = 15;
const CONTEXT_LINES = 2;
const MAX_SHOWN_LINES = 40;
const LINE_CLIP = 240;
const CLIP_PAD = 80;

type Theme = { fg(color: string, text: string): string; bold(text: string): string };
type Range = [number, number];

const rmHighlight = /(?<=^|[^\w.-])[\\'"]*(?:\S*\/)?r[\\'"]*m[\\'"]*(?=$|[\s;&|()<>{}])/g;

function lineRanges(line: string, reasons: Set<string>): Range[] {
	const ranges: Range[] = [];
	const add = (re: RegExp) => {
		for (const m of line.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"))) {
			if (m[0].length) ranges.push([m.index!, m.index! + m[0].length]);
		}
	};
	for (const p of dangerousPatterns) if (reasons.has(p.why)) add(p.re);
	if (reasons.has("rm deletion") && containsRm(line)) {
		const before = ranges.length;
		add(rmHighlight);
		// Obfuscated forms (r''m, \rm, ...) may not highlight cleanly; flag the whole line.
		if (ranges.length === before) ranges.push([0, line.length]);
	}
	ranges.sort((a, b) => a[0] - b[0]);
	const merged: Range[] = [];
	for (const r of ranges) {
		const last = merged.at(-1);
		if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
		else merged.push([...r]);
	}
	return merged;
}

function renderLine(line: string, ranges: Range[], theme?: Theme): string {
	const mark = (s: string) => (theme ? theme.bold(theme.fg("error", s)) : s);
	const dim = (s: string) => (theme ? theme.fg("dim", s) : s);
	// Clip very long lines to windows around the matches.
	let windows: Range[] = [[0, line.length]];
	if (line.length > LINE_CLIP) {
		windows = ranges.length
			? ranges.map(([s, e]) => [Math.max(0, s - CLIP_PAD), Math.min(line.length, e + CLIP_PAD)] as Range)
			: [[0, LINE_CLIP]];
		windows = windows.reduce<Range[]>((acc, w) => {
			const last = acc.at(-1);
			if (last && w[0] <= last[1]) last[1] = Math.max(last[1], w[1]);
			else acc.push([...w]);
			return acc;
		}, []);
	}
	let out = "";
	let pos = 0;
	for (const [ws, we] of windows) {
		if (ws > pos) out += dim(`…(${ws - pos} chars)…`);
		let cur = ws;
		for (const [s, e] of ranges) {
			if (e <= ws || s >= we) continue;
			const a = Math.max(s, ws), b = Math.min(e, we);
			out += line.slice(cur, a) + mark(line.slice(a, b));
			cur = b;
		}
		out += line.slice(cur, we);
		pos = we;
	}
	if (pos < line.length) out += dim(`…(${line.length - pos} chars)`);
	return out;
}

/** Condensed, highlighted view of a flagged command for the approval dialog. */
export function formatCommandPreview(command: string, reasons: Iterable<string>, theme?: Theme): { text: string; condensed: boolean } {
	const why = new Set(reasons);
	const lines = command.split("\n");
	const ranges = lines.map((line) => lineRanges(line, why));
	const flagged = ranges.map((r) => r.length > 0);
	const dim = (s: string) => (theme ? theme.fg("dim", s) : s);
	const gutter = (i: number) => {
		if (lines.length === 1) return "  ";
		const num = String(i + 1).padStart(String(lines.length).length);
		return flagged[i] ? (theme ? theme.fg("error", `▶ ${num} │ `) : `▶ ${num} │ `) : dim(`  ${num} │ `);
	};

	const short = lines.length <= FULL_MAX_LINES && lines.every((l) => l.length <= LINE_CLIP);
	if (short) return { text: lines.map((l, i) => gutter(i) + renderLine(l, ranges[i], theme)).join("\n"), condensed: false };

	const keep = new Set<number>();
	flagged.forEach((f, i) => {
		if (!f) return;
		for (let j = Math.max(0, i - CONTEXT_LINES); j <= Math.min(lines.length - 1, i + CONTEXT_LINES); j++) keep.add(j);
	});
	// Nothing locatable per line (e.g. a match spanning a line continuation): show the start.
	if (keep.size === 0) for (let i = 0; i < Math.min(lines.length, 10); i++) keep.add(i);

	const out: string[] = [];
	let prev = -1, shown = 0;
	for (const i of [...keep].sort((a, b) => a - b)) {
		if (shown >= MAX_SHOWN_LINES) break;
		if (i > prev + 1) out.push(dim(`  … ${i - prev - 1} line${i - prev - 1 === 1 ? "" : "s"} …`));
		out.push(gutter(i) + renderLine(lines[i], ranges[i], theme));
		prev = i;
		shown++;
	}
	if (prev < lines.length - 1) out.push(dim(`  … ${lines.length - 1 - prev} more line${lines.length - 1 - prev === 1 ? "" : "s"} …`));
	const flaggedCount = flagged.filter(Boolean).length;
	out.push(dim(`  (${lines.length} lines, ${command.length} chars; ${flaggedCount} flagged)`));
	return { text: out.join("\n"), condensed: true };
}

const VIEW_FULL = "View full command";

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
			const theme = (ctx.ui as { theme?: Theme }).theme;
			const preview = formatCommandPreview(command, hits, theme);
			const options = ["No", "Yes, run it", "Allow in this session"];
			if (preview.condensed && ctx.ui.editor) options.push(VIEW_FULL);
			const scope = `Session approval covers ${hits.join(", ")} for the rest of this session${needsRemovalApproval ? ", including removals on all host-backed mounts" : ""}.`;
			const title = `⚠️  Dangerous command (${hits.join(", ")}):\n\n${preview.text}\n\nAllow?\n${scope}\n${PERMS_HINT}`;
			// TUI: hazard-tape card (same choices); elsewhere the plain select with `title`.
			const ask = () => askCard(ctx, (cardTheme) => ({
				tone: "danger",
				title: hits.length === 1 && needsRemovalApproval ? "Deletion" : "Dangerous command",
				subtitle: hits.join(", "),
				body: formatCommandPreview(command, hits, cardTheme as unknown as Theme).text.split("\n"),
				question: "Allow?",
				options,
				notes: [scope, PERMS_HINT],
			}), title, options);
			choice = await ask();
			while (choice === VIEW_FULL && !ctx.signal?.aborted) {
				// Read-only view: edits are discarded; the original command is what runs.
				await panelView(ctx, "Full command (read-only)", command);
				choice = await ask();
			}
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

// The card module needs pi-tui, so load it only for TUI prompts; other modes use the plain select.
async function askCard(ctx: ExtensionContext, spec: (theme: any) => GateSpec, title: string, options: string[]): Promise<string | undefined> {
	if (ctx.mode !== "tui") return ctx.ui.select(title, options);
	const { askGate } = await import("./shared/gate-card.ts");
	return askGate(ctx, spec, title, options);
}
