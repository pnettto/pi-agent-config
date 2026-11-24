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
import type { Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { createBrowserPanel, panelChrome, panelDismiss, panelScreen, panelOverlay } from "./shared/panel";
import { GLYPH, borderBands, cached, ink, inkBg, palette, xterm256 } from "./shared/ornament";

type Call = { id: string; name: string; args: any; description?: string; result?: string; isError?: boolean; turn: number; ts?: number; endTs?: number };

type Lane = "you" | "model" | "tools";
/** One timeline event: a user message, a model step (assistant message) or a tool call. */
type TimelineEvent = { lane: Lane; turn: number; ts?: number; text?: string; thinking?: string; model?: string; usage?: any; tools?: string[]; call?: Call };

const textOf = (content: unknown, type = "text") => typeof content === "string" ? content
	: Array.isArray(content) ? content.filter((p: any) => p?.type === type).map((p: any) => p[type === "thinking" ? "thinking" : "text"] ?? "").join("\n") : "";

function collectSession(ctx: ExtensionContext, descriptions: Map<string, string>): { calls: Call[]; events: TimelineEvent[] } {
	const calls: Call[] = [];
	const events: TimelineEvent[] = [];
	const byId = new Map<string, Call>();
	let turn = 0;
	for (const e of ctx.sessionManager.getBranch() as any[]) {
		if (e.type !== "message") continue;
		const m = e.message;
		if (m.role === "user") {
			turn++;
			events.push({ lane: "you", turn, ts: m.timestamp, text: textOf(m.content) });
		}
		if (m.role === "assistant" && Array.isArray(m.content)) {
			const step: TimelineEvent = { lane: "model", turn, ts: m.timestamp, text: textOf(m.content), thinking: textOf(m.content, "thinking"),
				model: m.model, usage: m.usage, tools: [] };
			events.push(step);
			for (const b of m.content) {
				if (b?.type !== "toolCall") continue;
				const c: Call = { id: b.id, name: b.name, args: b.arguments ?? {}, description: descriptions.get(b.name), turn, ts: m.timestamp };
				calls.push(c);
				byId.set(b.id, c);
				step.tools!.push(b.name);
				events.push({ lane: "tools", turn, ts: m.timestamp, call: c });
			}
		} else if (m.role === "toolResult") {
			const c = byId.get(m.toolCallId);
			if (!c) continue;
			c.isError = !!m.isError;
			c.endTs = m.timestamp;
			c.result = (m.content ?? [])
				.map((p: any) => (p.type === "text" ? p.text : p.type === "image" ? "[image]" : `[${p.type}]`))
				.join("\n");
		}
	}
	return { calls, events };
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
		case "web_search_deepseek": return (a.objective ?? a.query) ? `Search web: ${oneLine(a.objective ?? a.query)}` : "Search the web";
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

const time = (ts?: number) => ts ? new Date(ts).toLocaleTimeString() : "";
const seconds = (ms: number) => ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;
const status = (c: Call) => c.isError ? "error" : c.result === undefined ? "pending" : "ok";

function callDetails(theme: Theme, c: Call): string[] {
	return [
		theme.bold(theme.fg(c.isError ? "error" : "accent", `${c.name} · turn ${c.turn}${c.ts ? " · " + time(c.ts) : ""} · ${status(c)}`)),
		theme.fg("muted", c.id), "", theme.fg("accent", "Tool description (current)"),
		c.description ?? "Description unavailable (tool is not currently registered).",
		"", theme.fg("accent", "Call summary"), summary(c),
		"", theme.fg("accent", "Arguments"), ...JSON.stringify(c.args, null, 2).split("\n"),
		"", theme.fg("accent", "Result"), ...(c.result ?? "(no result yet)").split("\n").map(line => theme.fg(c.isError ? "error" : "text", line)),
	];
}

const LANES: Lane[] = ["you", "model", "tools"];
type Tone = "you" | "model" | "ok" | "error" | "pending" | "track";
const LABEL_WIDTH = 8;
// Rows above the detail area (border, header, gap, 3 lanes, axis, marker, rule) and below it (status, help, border).
const TOP_ROWS = 9, BOTTOM_ROWS = 3;

/**
 * Session timeline (#17): three swimlanes (you / model / tools) on an ordinal axis, one slot per event.
 * ←→ scrub, the detail pane follows the cursor. Long sessions share columns (densest status wins).
 */
export function createTimeline(tui: { terminal: { rows: number; columns?: number }; requestRender(): void }, theme: Theme,
	keys: { matches(data: string, action: string): boolean }, events: TimelineEvent[], options: { back(): void; close(): void }) {
	let cursor = Math.max(0, events.length - 1), detailOffset = 0, detailHeight = 1, detailLength = 0;
	let geometry = { laneTop: 0, trackX: 0, laneWidth: 1 };
	// Lane cells depend only on the (immutable) events and the width; colours are applied per frame.
	let trackCache: { width: number; cells: Tone[][]; turns: Set<number> } | undefined;
	const refresh = () => tui.requestRender();
	const move = (to: number) => { cursor = Math.max(0, Math.min(events.length - 1, to)); detailOffset = 0; };
	const layout = (laneWidth: number) => {
		const n = Math.max(1, events.length);
		const cell = n <= laneWidth ? Math.max(1, Math.min(4, Math.floor(laneWidth / n))) : 0;
		const col = (i: number) => cell ? i * cell : Math.floor((i * laneWidth) / n);
		const span = cell > 1 ? cell - 1 : 1;
		return { col, span, at: (x: number) => cell ? Math.floor(x / cell) : Math.floor(((x + 0.5) * n) / laneWidth) };
	};
	const colours = () => !borderBands(theme).length ? undefined : cached(theme, "tool-calls:timeline", () => {
		const p = palette(theme);
		return { you: xterm256(p.accent), model: xterm256(p.text), ok: xterm256(p.success), error: xterm256(p.error),
			pending: xterm256(p.warning), track: xterm256(p.borderMuted), cursor: xterm256(p.selectedBg), dim: xterm256(p.dim) };
	});
	const ROLE: Record<Tone, "accent" | "text" | "success" | "error" | "warning" | "borderMuted"> =
		{ you: "accent", model: "text", ok: "success", error: "error", pending: "warning", track: "borderMuted" };
	const paint = (tone: Tone, glyph: string, highlight: boolean) => {
		const c = colours();
		if (!c) return highlight ? theme.bg("userMessageBg", theme.fg(ROLE[tone], glyph)) : theme.fg(ROLE[tone], glyph);
		const out = ink(c[tone], glyph);
		return highlight ? inkBg(c.cursor, out) : out;
	};
	const toneOf = (e: TimelineEvent): Tone => e.lane === "you" ? "you" : e.lane === "model" ? "model" : e.call?.isError ? "error" : e.call?.result === undefined ? "pending" : "ok";
	const RANK: Record<Tone, number> = { track: 0, you: 1, model: 1, ok: 1, pending: 2, error: 3 };
	const tracks = (laneWidth: number) => {
		const { col, span } = layout(laneWidth);
		const cells = LANES.map(() => Array<Tone>(laneWidth).fill("track"));
		const turns = new Set<number>();
		events.forEach((e, i) => {
			const lane = LANES.indexOf(e.lane), start = col(i);
			if (e.lane === "you") turns.add(start);
			for (let x = start; x < Math.min(laneWidth, start + span); x++)
				if (RANK[toneOf(e)] >= RANK[cells[lane]![x]!]) cells[lane]![x] = toneOf(e);
		});
		return { cells, turns };
	};
	const detail = (e: TimelineEvent | undefined): string[] => {
		if (!e) return [theme.fg("muted", "No events in this session yet.")];
		if (e.call) {
			const took = e.call.ts && e.call.endTs ? [theme.fg("muted", `took ${seconds(Math.max(0, e.call.endTs - e.call.ts))}`)] : [];
			return [...callDetails(theme, e.call).slice(0, 2), ...took, ...callDetails(theme, e.call).slice(2)];
		}
		const head = `${e.lane === "you" ? "You" : "Model"} · turn ${e.turn}${e.ts ? " · " + time(e.ts) : ""}${e.model ? " · " + e.model : ""}`;
		const lines = [theme.bold(theme.fg(e.lane === "you" ? "accent" : "text", head))];
		const u = e.usage;
		if (u) lines.push(theme.fg("muted", `↑ ${u.input ?? 0} in · ↓ ${u.output ?? 0} out${u.cacheRead ? ` · ${u.cacheRead} cached` : ""}${u.cost?.total ? ` · $${u.cost.total.toFixed(4)}` : ""}`));
		if (e.tools?.length) lines.push(theme.fg("muted", `Calls: ${e.tools.join(", ")}`));
		if (e.thinking?.trim()) lines.push("", theme.fg("accent", "Thinking"), ...e.thinking.trim().split("\n").map(l => theme.fg("muted", l)));
		lines.push("", ...(e.text?.trim() ? e.text.trim().split("\n") : [theme.fg("muted", e.lane === "model" ? "(no text: tool calls only)" : "(empty message)")]));
		return lines;
	};
	return {
		get cursor() { return cursor; },
		handleInput(data: string) {
			if (keys.matches(data, "tui.select.cancel") || data === "t") { options.back(); return; }
			if (data === "q") { options.close(); return; }
			if (matchesKey(data, "shift+left")) move(cursor - 5);
			else if (matchesKey(data, "shift+right")) move(cursor + 5);
			else if (matchesKey(data, "left") || data === "h") move(cursor - 1);
			else if (matchesKey(data, "right") || data === "l") move(cursor + 1);
			else if (matchesKey(data, "home") || data === "g") move(0);
			else if (matchesKey(data, "end") || data === "G") move(events.length - 1);
			else if (data === "[" || data === "]") {
				const forward = data === "]";
				const order = events.map((_, i) => i);
				const next = (forward ? order.slice(cursor + 1) : order.slice(0, cursor).reverse()).find(i => events[i]!.lane === "you");
				if (next !== undefined) move(next);
			} else if (data === "e") {
				const order = [...events.keys()];
				const next = [...order.slice(cursor + 1), ...order.slice(0, cursor + 1)].find(i => events[i]!.call?.isError);
				if (next !== undefined) move(next);
			} else {
				const step = matchesKey(data, "pageUp") ? -detailHeight : matchesKey(data, "pageDown") ? detailHeight
					: keys.matches(data, "tui.select.up") || data === "k" ? -1 : keys.matches(data, "tui.select.down") || data === "j" ? 1 : 0;
				if (!step) return;
				detailOffset = Math.max(0, Math.min(Math.max(0, detailLength - detailHeight), detailOffset + step));
			}
			refresh();
		},
		handleMouse(ev: any) {
			if (ev.type === "wheel") {
				detailOffset = Math.max(0, Math.min(Math.max(0, detailLength - detailHeight), detailOffset + (ev.wheelDelta ?? 0)));
				refresh();
				return { handled: true };
			}
			const { laneTop, trackX, laneWidth } = geometry;
			const x = (ev.x ?? -1) - trackX, row = (ev.y ?? -1) - laneTop;
			if (ev.button !== "left" || (ev.type !== "click" && ev.type !== "drag") || x < 0 || x >= laneWidth || row < 0 || row > 4) return { handled: true, render: false };
			const { at, col } = layout(laneWidth), lane = LANES[row];
			const i = Math.max(0, Math.min(events.length - 1, at(x)));
			// Compressed timelines share columns: prefer an event of the clicked lane in that column.
			const reach = Math.ceil(events.length / laneWidth) + 1, same: number[] = [];
			for (let j = Math.max(0, i - reach); j <= Math.min(events.length - 1, i + reach); j++) if (col(j) === col(i)) same.push(j);
			move(same.find(j => events[j]!.lane === lane) ?? i);
			refresh();
			return { handled: true };
		},
		render(width: number) {
			const c = panelChrome(theme, width, tui.terminal.rows, tui);
			const { inner, narrow, frame, fit } = c;
			const laneWidth = Math.max(1, inner - LABEL_WIDTH);
			const { col, span } = layout(laneWidth);
			if (trackCache?.width !== laneWidth) trackCache = { width: laneWidth, ...tracks(laneWidth) };
			const { cells, turns } = trackCache;
			const current = events[cursor];
			const from = col(cursor), to = from + span;
			const trackRow = (lane: number) => {
				// One SGR run per (tone, highlight) stretch keeps long tracks cheap.
				let out = "", run = "", key = "";
				for (let x = 0; x <= laneWidth; x++) {
					const tone = cells[lane]![x], lit = x >= from && x < to, next = tone ? `${tone}:${lit}` : "";
					if (next !== key && run) { const [t, l] = key.split(":"); out += paint(t as Tone, run, l === "true"); run = ""; }
					if (!tone) break;
					key = next;
					run += tone === "track" ? GLYPH.shade[0]! : GLYPH.shade[3]!;
				}
				return out;
			};
			const label = (lane: Lane) => fit(lane === current?.lane ? theme.bold(theme.fg("accent", `${GLYPH.caret} ${lane}`)) : theme.fg("muted", `  ${lane}`), LABEL_WIDTH);
			let axis = "";
			for (let x = 0; x < laneWidth; x++) axis += turns.has(x) ? GLYPH.box.teeDown : GLYPH.box.h;
			const stamp = current ? `${current.lane} · turn ${current.turn}${current.ts ? " · " + time(current.ts) : ""}` : "";
			const marker = from + 2 + stamp.length <= laneWidth ? " ".repeat(from) + theme.fg("accent", "▲ " + stamp)
				: " ".repeat(Math.max(0, from - stamp.length - 1)) + theme.fg("accent", stamp + " ▲");
			const first = events.find(e => e.ts)?.ts, last = [...events].reverse().find(e => e.ts)?.ts;
			const calls = events.filter(e => e.call), errors = calls.filter(e => e.call!.isError).length;
			const header = theme.fg("muted", `${events.filter(e => e.lane === "you").length} turns · ${events.length} events · ${calls.length} calls · ${errors} errors`
				+ (first && last ? ` · ${time(first)} → ${time(last)}` : ""));
			const body = detail(current).flatMap(line => wrapTextWithAnsi(line, Math.max(1, inner)));
			detailHeight = Math.max(1, c.height - TOP_ROWS - BOTTOM_ROWS - (narrow ? 1 : 0));
			detailLength = body.length;
			detailOffset = Math.min(detailOffset, Math.max(0, body.length - detailHeight));
			const lines = [c.border(true, "Tool calls · timeline"), ...(narrow ? [frame(theme.bold("Tool calls · timeline"))] : []),
				frame(header), frame(""),
				...LANES.map((lane, i) => frame(label(lane) + trackRow(i))),
				frame(" ".repeat(LABEL_WIDTH) + theme.fg("dim", axis)),
				frame(" ".repeat(LABEL_WIDTH) + marker),
				frame(theme.fg("borderMuted", GLYPH.box.h.repeat(inner))),
				...Array.from({ length: detailHeight }, (_, i) => frame(body[detailOffset + i] ?? "")),
				frame(theme.fg("muted", `${events.length ? cursor + 1 : 0} / ${events.length}${body.length > detailHeight ? ` · detail ${detailOffset + 1}–${Math.min(body.length, detailOffset + detailHeight)}/${body.length}` : ""}`)),
				frame(theme.fg("muted", "←→ scrub · Shift+←→ 5 · [ ] turn · e next error · ↑↓ scroll detail · t list · Esc back")),
				c.border(false)];
			geometry = { laneTop: 3 + (narrow ? 1 : 0), trackX: 2 + LABEL_WIDTH, laneWidth };
			return c.finish(lines);
		},
	};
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
			const session = collectSession(ctx, descriptions);
			const all = session.calls.reverse(); // newest first
			if (!all.length) return ctx.ui.notify("No tool calls in this session yet", "info");

			let panelTui: any;
			await ctx.ui.custom<void>(
				(tui, theme, kb, done) => {
					panelTui = tui;
					let errorsOnly = false, mode: "list" | "timeline" = "list";
					const timeline = createTimeline(tui, theme, kb, session.events, {
						back: () => { mode = "list"; tui.requestRender(); },
						close: () => panelDismiss(done),
					});
					const list = createBrowserPanel(tui, theme, kb, done, {
						title: "Tool calls", group: "Calls",
						items: () => all.filter(c => !errorsOnly || c.isError),
						searchText: c => `${c.name} ${summary(c)} ${c.description ?? ""} ${JSON.stringify(c.args)}`,
						label: c => `${c.isError ? "✗" : c.result === undefined ? "…" : "✓"} ${c.name} ${summary(c)}`,
						status: () => `${all.length} calls · ${all.filter(c => c.isError).length} errors${errorsOnly ? " · errors only" : ""}`,
						help: "e errors · t timeline · x export",
						detailTitle: c => `${c.name} ${summary(c)}`,
						details: c => callDetails(theme, c),
						action: (data, items) => {
							if (data === "e") { errorsOnly = !errorsOnly; return true; }
							if (data === "t") { mode = "timeline"; return true; }
							if (data !== "x") return false;
							const file = join(ctx.cwd, "toolcalls.md");
							try {
								writeFileSync(file, toMarkdown([...items].reverse()));
								ctx.ui.notify(`Exported ${items.length} tool calls to ${file}`, "info");
							} catch (err: any) { ctx.ui.notify(`Export failed: ${err?.message ?? err}`, "error"); }
							return true;
						},
					});
					// The list stays the default view; t swaps in the timeline over the same panel surface.
					return panelScreen({
						get focused() { return list.focused; },
						set focused(value: boolean) { list.focused = value; },
						capturesViewportInput: true,
						invalidate: () => list.invalidate(),
						handleInput: (data: string) => mode === "timeline" ? timeline.handleInput(data) : list.handleInput(data),
						handleMouse: (event: any) => mode === "timeline" ? timeline.handleMouse(event) : undefined,
						render: (width: number) => mode === "timeline" ? timeline.render(width) : list.render(width),
					}, () => panelTui);
				},
				panelOverlay(() => panelTui),
			);
		},
	});
}
