/**
 * Tool Calls — /tool-calls opens an overlay to inspect every tool call in the
 * current session branch (call labels, current tool descriptions, args + result).
 * Descriptions are looked up on demand; no model requests or execution hooks.
 *
 * Keys: ↑↓ select/scroll · Shift+↑↓ scroll 5 lines in details · → details · ← list · / filter · e errors only · x export toolcalls.md · Esc close
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { createBrowserPanel, panelScreen, panelOverlay } from "./shared/panel";

type Call = { id: string; name: string; args: any; description?: string; result?: string; isError?: boolean; turn: number; ts?: number };

function collect(ctx: ExtensionContext, descriptions: Map<string, string>): Call[] {
	const calls: Call[] = [];
	const byId = new Map<string, Call>();
	let turn = 0;
	for (const e of ctx.sessionManager.getBranch() as any[]) {
		if (e.type !== "message") continue;
		const m = e.message;
		if (m.role === "user") turn++;
		if (m.role === "assistant" && Array.isArray(m.content)) {
			for (const b of m.content) {
				if (b?.type !== "toolCall") continue;
				const c: Call = { id: b.id, name: b.name, args: b.arguments ?? {}, description: descriptions.get(b.name), turn, ts: m.timestamp };
				calls.push(c);
				byId.set(b.id, c);
			}
		} else if (m.role === "toolResult") {
			const c = byId.get(m.toolCallId);
			if (!c) continue;
			c.isError = !!m.isError;
			c.result = (m.content ?? [])
				.map((p: any) => (p.type === "text" ? p.text : p.type === "image" ? "[image]" : `[${p.type}]`))
				.join("\n");
		}
	}
	return calls;
}

const oneLine = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();

// Describe observable inputs, not inferred intent or successful completion.
const summary = (c: Call) => {
	const a = c.args ?? {};
	const path = oneLine(a.path);
	switch (c.name) {
		case "read": return path ? `Read ${path}${a.offset ? ` from line ${a.offset}` : ""}` : "Read file contents";
		case "write": return path ? `Write ${path}` : "Write file contents";
		case "edit": return path ? `Edit ${path}` : "Edit file contents";
		case "bash":
		case "powershell": return a.command ? `Run: ${oneLine(a.command)}` : "Run shell command";
		case "grep": return `Search for ${oneLine(a.pattern)}${path ? ` in ${path}` : ""}`;
		case "find": return `Find ${oneLine(a.pattern)}${path ? ` in ${path}` : ""}`;
		case "ls": return `List ${path || "."}`;
		case "web_search":
		case "web_search_deepseek": return a.query ? `Search web: ${oneLine(a.query)}` : "Search the web";
		case "web_fetch": return a.url ? `Fetch ${oneLine(a.url)}` : "Read web page";
	}
	const preview = a.command ?? a.path ?? a.pattern ?? a.query ?? a.url ?? a.action;
	return preview != null ? oneLine(preview) : c.description ?? (Object.keys(a).length ? oneLine(JSON.stringify(a)) : "Call tool");
};

function toMarkdown(calls: Call[]): string {
	const out = [`# Tool calls\n\n${calls.length} calls · exported ${new Date().toLocaleString()}\n`];
	calls.forEach((c, i) => {
		const status = c.isError ? "error" : c.result === undefined ? "pending" : "ok";
		out.push(
			`## ${i + 1}. ${c.name} — ${status}`,
			`turn ${c.turn}${c.ts ? " · " + new Date(c.ts).toLocaleTimeString() : ""} · \`${c.id}\`\n`,
			`### Tool description (current registry)\n\n${c.description ?? "Description unavailable (tool is not currently registered)."}\n`,
			`### Call summary\n\n${summary(c)}\n`,
			"### Arguments\n\n````json\n" + JSON.stringify(c.args, null, 2) + "\n````\n",
			"### Result\n\n````\n" + (c.result ?? "(no result yet)") + "\n````\n",
		);
	});
	return out.join("\n");
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("tool-calls", {
		description: "Inspect tool calls in this session",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") return ctx.ui.notify("/tool-calls needs the TUI", "warning");
			const descriptions = new Map(pi.getAllTools().map((t) => {
				const firstSentence = t.description.trim().split(/\n\s*\n|(?<=[.!?])\s/)[0];
				return [t.name, truncateToWidth(oneLine(firstSentence), 180)] as const;
			}));
			const all = collect(ctx, descriptions).reverse(); // newest first
			if (!all.length) return ctx.ui.notify("No tool calls in this session yet", "info");

			let panelTui: any;
			await ctx.ui.custom<void>(
				(tui, theme, kb, done) => {
					panelTui = tui;
					let errorsOnly = false;
					return panelScreen(createBrowserPanel(tui, theme, kb, done, {
						title: "Tool calls", group: "Calls",
						items: () => all.filter(c => !errorsOnly || c.isError),
						searchText: c => `${c.name} ${summary(c)} ${c.description ?? ""} ${JSON.stringify(c.args)}`,
						label: c => `${c.isError ? "✗" : c.result === undefined ? "…" : "✓"} ${c.name} ${summary(c)}`,
						status: () => `${all.length} calls · ${all.filter(c => c.isError).length} errors${errorsOnly ? " · errors only" : ""}`,
						help: "e errors · x export",
						details: c => [
							theme.bold(theme.fg(c.isError ? "error" : "accent", `${c.name} · turn ${c.turn}${c.ts ? " · " + new Date(c.ts).toLocaleTimeString() : ""} · ${c.isError ? "error" : c.result === undefined ? "pending" : "ok"}`)),
							theme.fg("muted", c.id), "", theme.fg("accent", "Tool description (current)"),
							c.description ?? "Description unavailable (tool is not currently registered).",
							"", theme.fg("accent", "Call summary"), summary(c),
							"", theme.fg("accent", "Arguments"), ...JSON.stringify(c.args, null, 2).split("\n"),
							"", theme.fg("accent", "Result"), ...(c.result ?? "(no result yet)").split("\n").map(line => theme.fg(c.isError ? "error" : "text", line)),
						],
						action: (data, items) => {
							if (data === "e") { errorsOnly = !errorsOnly; return true; }
							if (data !== "x") return false;
							const file = join(ctx.cwd, "toolcalls.md");
							try {
								writeFileSync(file, toMarkdown([...items].reverse()));
								ctx.ui.notify(`Exported ${items.length} tool calls to ${file}`, "info");
							} catch (err: any) { ctx.ui.notify(`Export failed: ${err?.message ?? err}`, "error"); }
							return true;
						},
					}), () => panelTui);
				},
				panelOverlay(() => panelTui),
			);
		},
	});
}
