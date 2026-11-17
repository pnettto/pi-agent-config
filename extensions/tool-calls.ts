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
import { Input, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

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
		case "web_search": return a.query ? `Search web: ${oneLine(a.query)}` : "Search the web";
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

			await ctx.ui.custom<void>(
				(tui, theme, _kb, done) => {
					let selected = 0, offset = 0, detailOffset = 0, detailsFocused = false, searching = false, errorsOnly = false;
					const search = new Input();
					const list = () =>
						all.filter((c) => (!errorsOnly || c.isError) && `${c.name} ${summary(c)} ${c.description ?? ""} ${JSON.stringify(c.args)}`.toLowerCase().includes(search.getValue().toLowerCase()));
					const refresh = () => tui.requestRender();

					return {
						invalidate() {},
						handleInput(data: string) {
							const items = list();
							if (searching) {
								if (matchesKey(data, "escape") || matchesKey(data, "enter")) searching = false;
								else { search.handleInput(data); selected = 0; offset = 0; }
								return refresh();
							}
							if (matchesKey(data, "escape") || data === "q") return detailsFocused ? ((detailsFocused = false), refresh()) : done();
							if (data === "/") { searching = true; return refresh(); }
							if (data === "x") {
								const file = join(ctx.cwd, "toolcalls.md");
								try {
									writeFileSync(file, toMarkdown([...items].reverse()));
									ctx.ui.notify(`Exported ${items.length} tool calls to ${file}`, "info");
								} catch (err: any) {
									ctx.ui.notify(`Export failed: ${err?.message ?? err}`, "error");
								}
								return refresh();
							}
							if (data === "e") { errorsOnly = !errorsOnly; selected = 0; offset = 0; return refresh(); }
							if (matchesKey(data, "right") || matchesKey(data, "enter")) detailsFocused = true;
							else if (matchesKey(data, "left")) detailsFocused = false;
							else if (detailsFocused && matchesKey(data, "shift+up")) detailOffset = Math.max(0, detailOffset - 5);
							else if (detailsFocused && matchesKey(data, "shift+down")) detailOffset += 5;
							else if (matchesKey(data, "up")) detailsFocused ? (detailOffset = Math.max(0, detailOffset - 1)) : ((selected = Math.max(0, selected - 1)), (detailOffset = 0));
							else if (matchesKey(data, "down")) detailsFocused ? detailOffset++ : ((selected = Math.min(items.length - 1, selected + 1)), (detailOffset = 0));
							refresh();
						},
						render(width: number) {
							const paint = (t: string, role: "text" | "accent" | "muted" | "border" | "error" | "success" = "text", sel = false) =>
								sel ? theme.style(t, { fg: "text", bg: "userMessageBg" }) : theme.fg(role, t);
							const fit = (s: string, w: number) => { const t = truncateToWidth(s, Math.max(0, w)); return t + " ".repeat(Math.max(0, w - visibleWidth(t))); };
							const w = Math.max(1, Math.min(120, width)), inner = Math.max(0, w - 4);
							const frame = (s: string) => paint("│ ", "accent") + fit(s, inner) + paint(" │", "accent");
							const lw = Math.max(20, Math.floor(inner * 0.42)), rw = Math.max(0, inner - lw - 3);
							const rows = Math.max(6, Math.min(24, tui.terminal.rows - 10));
							const items = list();
							selected = Math.min(selected, Math.max(0, items.length - 1));
							if (selected < offset) offset = selected;
							if (selected >= offset + rows) offset = selected - rows + 1;

							const errs = all.filter((c) => c.isError).length;
							const lines = [
								paint(`╭${"─".repeat(Math.max(0, w - 2))}╮`, "accent"),
								frame(theme.bold("Tool calls") + paint(`  ${all.length} calls · ${errs} errors${errorsOnly ? " · errors only" : ""}`, "muted")),
								frame(searching ? search.render(inner)[0] : paint(search.getValue() ? `Filter: ${search.getValue()}` : "/ Search", "muted")),
								frame(paint(fit(detailsFocused ? "Calls" : "● Calls", lw), detailsFocused ? "muted" : "accent") + paint(" │ ", detailsFocused ? "accent" : "border") + paint(detailsFocused ? "● Details" : "Details", detailsFocused ? "accent" : "muted")),
							];

							const left: string[] = [];
							for (let i = offset; i < Math.min(items.length, offset + rows); i++) {
								const c = items[i];
								const mark = c.isError ? paint("✗", "error") : c.result === undefined ? paint("…", "muted") : paint("✓", "success");
								const text = fit(`${c.name} ${summary(c)}`, lw - 2);
								left.push(i === selected ? mark + " " + paint(text, "text", true) : mark + " " + paint(c.name, "accent") + paint(text.slice(c.name.length), "muted"));
							}

							const c = items[selected];
							const detail: string[] = [];
							if (c) {
								const head = `${c.name} · turn ${c.turn}${c.ts ? " · " + new Date(c.ts).toLocaleTimeString() : ""} · ${c.isError ? "error" : c.result === undefined ? "pending" : "ok"}`;
								detail.push(theme.bold(paint(head, c.isError ? "error" : "accent")), paint(c.id, "muted"), "", paint("Tool description (current)", "accent"));
								detail.push(...wrapTextWithAnsi(c.description ?? "Description unavailable (tool is not currently registered).", rw), "", paint("Call summary", "accent"));
								detail.push(...wrapTextWithAnsi(summary(c), rw), "", paint("Arguments", "accent"));
								for (const l of JSON.stringify(c.args, null, 2).split("\n")) detail.push(...wrapTextWithAnsi(l, rw));
								detail.push("", paint("Result", "accent"));
								for (const l of (c.result ?? "(no result yet)").split("\n")) detail.push(...wrapTextWithAnsi(paint(l, c.isError ? "error" : "text"), rw));
							}
							detailOffset = Math.min(detailOffset, Math.max(0, detail.length - rows));
							const right = detail.slice(detailOffset, detailOffset + rows);

							for (let i = 0; i < rows; i++)
								lines.push(frame(fit(left[i] ?? "", lw) + paint(" │ ", detailsFocused ? "accent" : "border") + fit(right[i] ?? "", rw)));

							lines.push(
								frame(paint(items.length ? `${selected + 1}/${items.length}` : "No matches", "muted")),
								frame(paint(detailsFocused ? "↑↓ scroll    Shift+↑↓ 5×    ← list    Esc back" : "↑↓ select    → details    / search    e errors only    x export .md    Esc close", "muted")),
								paint(`╰${"─".repeat(Math.max(0, w - 2))}╯`, "accent"),
							);
							return lines;
						},
					};
				},
				{ overlay: true, overlayOptions: { anchor: "center", width: 120, maxHeight: "100%", margin: 1 } },
			);
		},
	});
}
