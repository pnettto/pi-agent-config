import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Markdown, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PANEL, panelChrome, panelOverlay, panelViewport } from "./shared/panel";

// shared with git-changes.ts
const SETTINGS_FILE = path.join(os.homedir(), ".pi", "agent", "side-panels.json");
const HIDDEN_EVENT = "side-panel:show-hidden";
function loadShowHidden(): boolean {
	try {
		return JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")).showHidden !== false;
	} catch {
		return true;
	}
}
function saveShowHidden(v: boolean) {
	try {
		let cur: any = {};
		try {
			cur = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
		} catch {}
		fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ ...cur, showHidden: v }, null, 2) + "\n");
	} catch {}
}

/**
 * Centered file explorer and preview using shared panel chrome.
 *
 *   ctrl+f              toggle the panel (open + focus / close)
 *   (ctrl+f cursor-right is moved to the → key only in ~/.pi/agent/keybindings.json)
 *   /explorer           open, or re-focus an open panel
 *   /explorer close     close the panel
 *
 * When focused:
 *   ↑/↓ j/k   move          →/l        expand dir / focus file preview
 *   ←/h       collapse folder / jump to parent
 *   enter (file) add @path to the message (focus stays)
 *   .         toggle hidden files (tree and Git status auto-refresh every 3s while open)
 *   c         clear change markers
 *   Selecting files automatically previews text (rendered Markdown for .md/.markdown) to the right of the tree.
 *   o         focus text preview (configurable in /extensions); unsupported files/folders externally
 *   z         toggle full-screen Zen reader (100 content columns); z/Esc returns to prior pane.
 * Reader: ↑/↓ scroll, Shift+↑/↓ jump 5 lines, PgUp/PgDn page, ←/Esc/q return to tree.
 *   esc / q   close panel and return to editor
 *
 * Mouse (pi fullscreen mode, the default):
 *   click file    select and preview it without stealing chat focus
 *   click folder  expand / collapse
 *   wheel         scroll the pane under the pointer
 *   click outside close the panel
 *   Clicks never take keyboard focus, so typing keeps going to the chat input.
 *
 * Files changed by the agent (write/edit tools) are marked A/M and their
 * folders are auto-expanded; git status decorations are shown when in a repo.
 */

const ZEN_CONTENT_WIDTH = 100;
const ZEN_VERTICAL_PADDING = 2;
const PANEL_WIDTH = 40;
const MIN_TERM_WIDTH = 90;
const MAX_DIR_ENTRIES = 500;
const REFRESH_INTERVAL_MS = 3000;
const GUEST_WORKSPACE = "/workspace"; // gondolin sandbox mount point

type Mark = "A" | "M" | "D" | "?";
interface Row {
	abs: string;
	name: string;
	depth: number;
	isDir: boolean;
}

export default function fileExplorer(pi: ExtensionAPI) {
	let root = process.cwd();
	const expanded = new Set<string>();
	const agentMarks = new Map<string, Mark>(); // abs path -> mark from agent tool calls
	let gitMarks = new Map<string, Mark>();
	let showHidden = loadShowHidden();
	pi.events.on(HIDDEN_EVENT, (v: unknown) => {
		if (typeof v === "boolean") showHidden = v;
	});
	let selected = 0;
	let scroll = 0;
	let keepSelectionVisible = true; // false after mouse wheel/click so the view isn't yanked back

	let refreshTimer: ReturnType<typeof setInterval> | undefined;
	let gitRefresh: AbortController | undefined;
	let handle: any | undefined;
	let closePanel: (() => void) | undefined;
	let viewerFocused = false;
	let zen = false;
	let preZenViewerFocused = false;
	let previewKey = "";
	let previewPath: string | undefined;
	let previewText = "";
	let previewReadable = false;
	let previewOffset = 0;
	let previewWidth = -1;
	let previewContentCap = Infinity;
	let previewLines: string[] = [];
	let previewNumbers: (number | undefined)[] = [];
	let previewNumberWidth = 2;
	let previewMarkdown: Markdown | undefined;
	let renderedListWidth = PANEL_WIDTH;
	let tuiRef: any | undefined;
	let panelComp: any | undefined;
	let unpatchOutsideClick: (() => void) | undefined;
	// Component that had focus before the panel took it (normally the chat editor).
	// Restored explicitly on unfocus: the overlay's own "preFocus" was captured at
	// startup, when nothing was focused yet, so the default unfocus() lost focus.
	let returnFocus: any | undefined;
	let themeRef: any | undefined;
	let lastCtx: ExtensionContext | undefined;
	const pending = new Map<string, { abs: string; existed: boolean }>();

	// ---------- filesystem ----------

	const toHostPath = (p: string): string => {
		let abs = path.isAbsolute(p) ? p : path.resolve(root, p);
		if (!fs.existsSync(abs) && (abs === GUEST_WORKSPACE || abs.startsWith(GUEST_WORKSPACE + "/"))) {
			abs = path.join(root, abs.slice(GUEST_WORKSPACE.length));
		}
		return abs;
	};

	const listDir = (dir: string): Row[] => {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return [];
		}
		return entries
			.filter((e) => showHidden || !e.name.startsWith("."))
			.map((e) => {
				const abs = path.join(dir, e.name);
				let isDir = e.isDirectory();
				if (e.isSymbolicLink()) {
					try {
						isDir = fs.statSync(abs).isDirectory();
					} catch {}
				}
				return { abs, name: e.name, depth: 0, isDir };
			})
			.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)))
			.slice(0, MAX_DIR_ENTRIES);
	};

	let rowsCache: Row[] | undefined;
	const rows = (): Row[] => {
		if (rowsCache) return rowsCache;
		const out: Row[] = [];
		const walk = (dir: string, depth: number) => {
			for (const r of listDir(dir)) {
				out.push({ ...r, depth });
				if (r.isDir && expanded.has(r.abs)) walk(r.abs, depth + 1);
			}
		};
		walk(root, 0);
		rowsCache = out;
		return out;
	};

	const markOf = (abs: string): Mark | undefined => agentMarks.get(abs) ?? gitMarks.get(abs);
	const dirHasChanges = (abs: string): boolean => {
		const prefix = abs + path.sep;
		for (const k of agentMarks.keys()) if (k.startsWith(prefix)) return true;
		for (const k of gitMarks.keys()) if (k.startsWith(prefix)) return true;
		return false;
	};

	const refreshGit = () => {
		if (gitRefresh) return; // tool events and polling must not overlap Git processes
		const controller = new AbortController();
		gitRefresh = controller;
		const signal = controller.signal;
		execFile("git", ["-C", root, "rev-parse", "--show-toplevel"], { timeout: 2000, signal }, (err, top) => {
			if (err || signal.aborted) {
				gitRefresh = undefined;
				if (!signal.aborted) {
					gitMarks = new Map();
					tuiRef?.requestRender();
				}
				return;
			}
			const repoRoot = top.trim();
			execFile(
				"git",
				["-C", root, "status", "--porcelain", "-uall"],
				{ timeout: 4000, maxBuffer: 4 * 1024 * 1024, signal },
				(err2, out) => {
					gitRefresh = undefined;
					if (err2 || signal.aborted) return;
					const m = new Map<string, Mark>();
					for (const line of out.split("\n")) {
						if (line.length < 4) continue;
						const code = line.slice(0, 2);
						let file = line.slice(3);
						if (file.includes(" -> ")) file = file.split(" -> ")[1]!;
						file = file.replace(/^"|"$/g, "");
						const mark: Mark = code === "??" ? "?" : code.includes("A") ? "A" : code.includes("D") ? "D" : "M";
						m.set(path.join(repoRoot, file), mark);
					}
					gitMarks = m;
					tuiRef?.requestRender();
				},
			);
		});
	};

	// ---------- panel lifecycle ----------

	const invalidate = () => {
		rowsCache = undefined;
		tuiRef?.requestRender();
	};

	const stopPolling = () => {
		if (refreshTimer) clearInterval(refreshTimer);
		refreshTimer = undefined;
		gitRefresh?.abort();
	};

	const startPolling = () => {
		if (refreshTimer) return;
		refreshTimer = setInterval(() => {
			if (!handle || handle.isHidden() || (!zen && (tuiRef?.terminal?.columns ?? MIN_TERM_WIDTH) < MIN_TERM_WIDTH)) return;
			// Only root and expanded directories are read by rows(). Keep selection on its path.
			const selectedPath = rows()[selected]?.abs;
			rowsCache = undefined;
			const list = rows();
			const index = selectedPath ? list.findIndex((r) => r.abs === selectedPath) : -1;
			selected = index >= 0 ? index : Math.max(0, Math.min(selected, list.length - 1));
			tuiRef?.requestRender();
			refreshGit();
		}, REFRESH_INTERVAL_MS);
		refreshTimer.unref();
	};

	const zenPadding = () => Math.max(0, Math.min(ZEN_VERTICAL_PADDING, Math.floor(((tuiRef?.terminal?.rows ?? 30) - 3) / 2)));
	const panelHeight = () => Math.max(1, zen ? (tuiRef?.terminal?.rows ?? 30) - 2 - 2 * zenPadding() : panelViewport(tuiRef).height - 5);

	const revealPath = (abs: string) => {
		let dir = path.dirname(abs);
		while (dir.startsWith(root) && dir !== root) {
			expanded.add(dir);
			dir = path.dirname(dir);
		}
	};

	/** Relative paths currently referenced as @path in the chat input. */
	const referenced = (): Set<string> => {
		const text = lastCtx?.ui.getEditorText?.() ?? "";
		return new Set([...text.matchAll(/(?:^|\s)@(\S+)/g)].map((m) => m[1]!));
	};

	const insertIntoEditor = (abs: string) => {
		if (!lastCtx) return;
		const rel = path.relative(root, abs) || ".";
		if (referenced().has(rel)) {
			lastCtx.ui.notify(`@${rel} is already in your message`, "info");
			return;
		}
		const text = lastCtx.ui.getEditorText?.() ?? "";
		const sep = text && !/\s$/.test(text) ? " " : "";
		lastCtx.ui.pasteToEditor(`${sep}@${rel} `);
	};

	const focusPanel = () => {
		if (!handle) return;
		if (handle.isHidden()) handle.setHidden(false);
		const cur = tuiRef?.getFocusedComponent?.();
		if (cur && cur !== panelComp) returnFocus = cur;
		handle.focus();
		if (!handle.isFocused()) lastCtx?.ui.notify(`Explorer needs a terminal at least ${MIN_TERM_WIDTH} columns wide`, "warning");
		tuiRef?.requestRender();
	};

	const unfocusPanel = () => {
		if (!handle) return;
		if (returnFocus) handle.unfocus({ target: returnFocus });
		else handle.unfocus();
		tuiRef?.requestRender();
	};

	/** Open a path with the OS default handler (runs on the host where pi runs). */
	const openExternally = (abs: string) => {
		const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
		execFile(cmd, [abs], { timeout: 10000 }, (err) => {
			if (err) lastCtx?.ui.notify(`Could not open ${path.relative(root, abs)}: ${String(err.message).split("\n")[0]}`, "error");
		});
	};

	/** Automatic previews never launch applications or add anything to chat. */
	const syncPreview = () => {
		const list = rows();
		selected = Math.max(0, Math.min(selected, list.length - 1));
		const row = list[selected];
		const enabled = (pi.getSettings() as any).extensionPreferences?.["file-explorer"]?.textReader !== false;
		let key = `${row?.abs ?? ""}:${enabled}`;
		let stat: fs.Stats | undefined;
		try { if (row && !row.isDir && enabled) stat = fs.statSync(row.abs); } catch {}
		key += `:${stat?.mtimeMs}:${stat?.ctimeMs}:${stat?.size}`;
		if (key === previewKey) return;
		const sameFile = previewPath === row?.abs;
		previewPath = row?.abs;
		previewKey = key;
		previewReadable = false;
		previewMarkdown = undefined;
		previewWidth = -1;
		if (!sameFile) previewOffset = 0;
		previewText = !row || row.isDir ? "Select a file to preview." : !enabled ? "Text preview disabled · press o to open externally." : "Preview unavailable · press o to open externally.";
		if (!row || row.isDir || !enabled) { viewerFocused = false; return; }
		try {
			// Bound reads and avoid devices/pipes; binary/large files stay in the browser.
			if (!stat?.isFile() || stat.size > 2 * 1024 * 1024) return;
			const text = fs.readFileSync(row.abs, "utf8");
			if (/[\x00-\x08\x0b\x0e-\x1f\x7f-\x9f\ufffd]/.test(text)) return;
			previewText = text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").replace(/\f/g, " ");
			previewReadable = true;
			if (/\.(md|markdown)$/i.test(row.name)) {
				previewMarkdown = new Markdown(previewText, 0, 0, getMarkdownTheme());
			}
		} catch { previewText = "Could not read file · press o to retry externally."; }
	};

	const clampPreview = () => {
		previewOffset = Math.max(0, Math.min(previewOffset, Math.max(0, previewLines.length - panelHeight())));
	};

	const openFile = (abs: string) => {
		syncPreview();
		if (previewReadable) viewerFocused = true;
		else openExternally(abs);
		tuiRef?.requestRender();
	};

	// ---------- mouse ----------

	const handleMouse = (ev: any) => {
		// Border and title occupy rows 0..1; tree content starts at row 2.
		const h = panelHeight();
		if (zen || (ev.x ?? 0) >= renderedListWidth) {
			// Let Pi own presses/drags/releases: it selects displayed text and activates
			// OSC 8 Markdown links. Claim only wheel events for independent reader scrolling.
			if (ev.type !== "wheel") return { handled: false };
			previewOffset += ev.wheelDelta ?? 0;
			clampPreview();
			tuiRef?.requestRender();
			return { handled: true };
		}
		if (ev.type === "wheel") {
			const max = Math.max(0, rows().length - h);
			scroll = Math.max(0, Math.min(max, scroll + (ev.wheelDelta ?? 0)));
			keepSelectionVisible = false;
			tuiRef?.requestRender();
			return { handled: true };
		}
		if (ev.button !== "left") return { handled: true };
		// Must handle "press" so the TUI follows up with a "click" (and skips text selection).
		if (ev.type !== "click") return { handled: true, render: false };
		const idx = ev.y >= 2 && ev.y < h + 2 ? scroll + ev.y - 2 : -1;
		const row = rows()[idx];
		if (!row) return { handled: true };
		selected = idx;
		keepSelectionVisible = false;
		if (row.isDir) {
			if (expanded.has(row.abs)) expanded.delete(row.abs);
			else expanded.add(row.abs);
		}
		viewerFocused = false;
		invalidate();
		return { handled: true };
	};

	/**
	 * Close the panel on a left click outside it. Pi's fullscreen renderer consumes mouse
	 * input before extension input listeners run, so we wrap its overlay hit-test instead:
	 * a press that hits no overlay means the click landed outside the panel.
	 */
	const patchOutsideClick = (tui: any) => {
		const original = tui?.dispatchMouseToOverlay;
		if (typeof original !== "function") return; // other renderer / API changed: feature off
		const patched = function (this: any, event: any) {
			const result = original.call(this, event);
			if (!result?.hit && event?.type === "press" && event?.button === "left" && handle && !handle.isHidden()) {
				queueMicrotask(() => close()); // after pi finishes handling the click
			}
			return result;
		};
		tui.dispatchMouseToOverlay = patched;
		unpatchOutsideClick = () => {
			if (tui.dispatchMouseToOverlay === patched) delete tui.dispatchMouseToOverlay;
			unpatchOutsideClick = undefined;
		};
	};

	const open = (ctx: ExtensionContext, focus: boolean) => {
		lastCtx = ctx;
		if (handle) {
			handle.setHidden(false);
			if (focus) focusPanel();
			return;
		}
		if (ctx.mode !== "tui") return;
		root = ctx.cwd ?? process.cwd();
		pi.events.emit("side-panel:open", "file-explorer"); // close the git changes panel if open

		void ctx.ui.custom<void>(
			(tui, theme, _kb, done) => {
				tuiRef = tui;
				themeRef = theme;
				closePanel = () => done();
				patchOutsideClick(tui);
				refreshGit();
				panelComp = {
					render: (width: number) => render(width),
					handleInput: (data: string) => handleInput(data),
					handleMouse: (ev: any) => handleMouse(ev),
					invalidate: () => {
						rowsCache = undefined;
						previewWidth = -1;
						previewMarkdown?.invalidate();
					},
					dispose: () => {
						zen = false;
						viewerFocused = false;
						previewKey = "";
						previewMarkdown = undefined;
						previewLines = [];
						previewNumbers = [];
						stopPolling();
						unpatchOutsideClick?.();
						handle = undefined;
						closePanel = undefined;
						tuiRef = undefined;
						panelComp = undefined;
					},
				};
				return panelComp;
			},
			{
				...panelOverlay(() => tuiRef),
				overlayOptions: () => ({
					get anchor() { return zen ? "top-left" as const : "center" as const; },
					get width() { return zen ? tuiRef?.terminal?.columns ?? PANEL.width : panelViewport(tuiRef).width; },
					get maxHeight() { return zen ? tuiRef?.terminal?.rows ?? 30 : panelViewport(tuiRef).height; },
					get margin() { return zen ? 0 : panelOverlay(() => tuiRef).overlayOptions.margin; },
					nonCapturing: true,
					visible: (w: number) => zen || w >= MIN_TERM_WIDTH,
				}),
				onHandle: (h) => {
					handle = h;
					startPolling();
					if (focus) focusPanel();
				},
			},
		);
	};

	const close = () => {
		zen = false;
		viewerFocused = false;
		stopPolling();
		if (handle?.isFocused()) unfocusPanel(); // hand focus back before removing
		closePanel?.();
	};

	const toggle = (ctx: ExtensionContext) => {
		lastCtx = ctx;
		if (handle) close();
		else open(ctx, true);
	};

	// ---------- input ----------

	const handleInput = (data: string) => {
		syncPreview();
		if (zen && (data === "z" || data === "q" || data === "h" || matchesKey(data, "escape") || matchesKey(data, "left"))) {
			zen = false;
			viewerFocused = preZenViewerFocused;
			tuiRef?.requestRender();
			return;
		}
		if (data === "z") {
			if (previewReadable) {
				preZenViewerFocused = viewerFocused;
				zen = true;
				viewerFocused = true;
				tuiRef?.requestRender();
			}
			return;
		}
		if ((zen || viewerFocused) && !matchesKey(data, "ctrl+f")) {
			if (matchesKey(data, "left") || data === "h" || matchesKey(data, "escape") || data === "q") viewerFocused = false;
			else if (matchesKey(data, "shift+up")) previewOffset -= 5;
			else if (matchesKey(data, "shift+down")) previewOffset += 5;
			else if (matchesKey(data, "pageUp")) previewOffset -= panelHeight();
			else if (matchesKey(data, "pageDown")) previewOffset += panelHeight();
			else if (matchesKey(data, "up") || data === "k") previewOffset--;
			else if (matchesKey(data, "down") || data === "j") previewOffset++;
			else if (matchesKey(data, "home")) previewOffset = 0;
			else if (matchesKey(data, "end")) previewOffset = previewLines.length;
			else if (matchesKey(data, "return")) { const row = rows()[selected]; if (row && !row.isDir) insertIntoEditor(row.abs); }
			clampPreview();
			tuiRef?.requestRender();
			return;
		}
		const list = rows();
		const cur = list[selected];
		const move = (d: number) => {
			selected = Math.max(0, Math.min(list.length - 1, selected + d));
		};

		if (matchesKey(data, "escape")) {
			close();
			return;
		} else if (data === "q" || matchesKey(data, "ctrl+f")) {
			close();
			return;
		} else if (matchesKey(data, "up") || data === "k") move(-1);
		else if (matchesKey(data, "down") || data === "j") move(1);
		else if (matchesKey(data, "pageUp")) move(-panelHeight());
		else if (matchesKey(data, "pageDown")) move(panelHeight());
		else if (matchesKey(data, "home") || data === "g") selected = 0;
		else if (matchesKey(data, "end") || data === "G") selected = list.length - 1;
		else if (matchesKey(data, "right") || data === "l") {
			if (cur?.isDir) {
				if (!expanded.has(cur.abs)) expanded.add(cur.abs);
				else move(1);
			} else if (cur) viewerFocused = true;
		} else if (matchesKey(data, "left") || data === "h") {
			if (cur?.isDir && expanded.has(cur.abs)) expanded.delete(cur.abs);
			else if (cur) {
				const parent = path.dirname(cur.abs);
				const idx = list.findIndex((r) => r.abs === parent);
				if (idx >= 0) selected = idx;
			}
		} else if (matchesKey(data, "return")) {
			if (cur?.isDir) {
				if (expanded.has(cur.abs)) expanded.delete(cur.abs);
				else expanded.add(cur.abs);
			} else if (cur) {
				insertIntoEditor(cur.abs); // keep focus so several files can be added
			}
		} else if (data === "o") {
			if (cur) {
				if (cur.isDir) openExternally(cur.abs);
				else openFile(cur.abs);
			}
		} else if (data === ".") {
			showHidden = !showHidden;
			saveShowHidden(showHidden);
			pi.events.emit(HIDDEN_EVENT, showHidden);
		} else if (data === "c") {
			agentMarks.clear();
		} else return;

		keepSelectionVisible = true;
		invalidate();
	};

	// ---------- render ----------

	const layoutPreview = (inner: number, contentCap = Infinity) => {
		const gutterWidth = () => previewReadable && inner >= previewNumberWidth + 4 ? previewNumberWidth + 3 : 0;
		if (previewWidth !== inner || previewContentCap !== contentCap) {
			// Preserve the top source line when changing layouts; Markdown uses display rows.
			let anchor = previewOffset;
			while (anchor > 0 && previewNumbers[anchor] === undefined) anchor--;
			const sourceLine = !previewMarkdown && previewWidth >= 0 ? previewNumbers[anchor] : undefined;
			const continuation = previewOffset - anchor;
			// Cache layout/highlighting across scrolls; reserve gutter space before wrapping.
			const sourceLines = previewText.split("\n");
			previewNumberWidth = Math.max(2, String(sourceLines.length).length);
			for (;;) {
				const contentWidth = Math.max(1, Math.min(contentCap, inner - gutterWidth()));
				try {
					previewLines = previewMarkdown ? previewMarkdown.render(contentWidth) : [];
				} catch {
					// Malformed Markdown must never break the explorer; keep the source readable.
					previewMarkdown = undefined;
				}
				if (previewMarkdown) {
					if (!previewLines.length) previewLines = [""];
					// Rendered Markdown has no 1:1 source mapping: number its display rows.
					previewNumbers = previewLines.map((_, i) => i + 1);
				} else {
					previewNumbers = [];
					previewLines = sourceLines.flatMap((line, i) => {
						const wrapped = line ? wrapTextWithAnsi(line, contentWidth) : [""];
						for (let j = 0; j < wrapped.length; j++) previewNumbers.push(j === 0 ? i + 1 : undefined);
						return wrapped;
					});
				}
				const digits = String(previewMarkdown ? previewLines.length : sourceLines.length).length;
				if (digits <= previewNumberWidth) break;
				// Wrapping can increase Markdown's row count enough to need another digit.
				previewNumberWidth = digits;
			}
			if (sourceLine !== undefined) {
				const index = previewNumbers.indexOf(sourceLine);
				if (index >= 0) {
					let next = index + 1;
					while (next < previewNumbers.length && previewNumbers[next] === undefined) next++;
					previewOffset = index + Math.min(continuation, next - index - 1);
				}
			}
			previewWidth = inner;
			previewContentCap = contentCap;
		}
		return gutterWidth;
	};

	const previewLine = (index: number, gutter: number) => {
		if (index >= previewLines.length) return "";
		const number = previewNumbers[index];
		return (gutter ? themeRef.fg("dim", `${(number === undefined ? "" : String(number)).padStart(previewNumberWidth)} │ `) : "") + previewLines[index];
	};

	const renderZen = (width: number): string[] => {
		const w = Math.max(1, width), height = Math.max(1, tuiRef?.terminal?.rows ?? 30);
		// Cap the document itself at 100 columns, in addition to its line-number gutter.
		const gutter = layoutPreview(w, ZEN_CONTENT_WIDTH)();
		clampPreview();
		const columnWidth = Math.min(w, ZEN_CONTENT_WIDTH + gutter);
		const left = " ".repeat(Math.max(0, Math.floor((w - columnWidth) / 2)));
		const fit = (text: string) => {
			const line = left + truncateToWidth(text, columnWidth);
			return line + " ".repeat(Math.max(0, w - visibleWidth(line)));
		};
		const label = (previewPath ? path.relative(root, previewPath) : "File").replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
		const padding = zenPadding();
		const blank = " ".repeat(w);
		const out = Array<string>(padding).fill(blank);
		out.push(fit(themeRef.fg("accent", themeRef.bold(`ZEN · ${label}`))));
		for (let i = 0; i < Math.max(0, height - 2 - 2 * padding); i++) out.push(fit(previewLine(previewOffset + i, gutter)));
		if (height > 1) out.push(fit(themeRef.fg("muted", `${previewMarkdown ? "rows " : ""}${previewOffset + 1}–${Math.min(previewLines.length, previewOffset + panelHeight())}/${previewLines.length} · ↑↓ scroll · z/Esc back · ^F close`)));
		out.push(...Array<string>(padding).fill(blank));
		return out;
	};

	const render = (width: number): string[] => {
		syncPreview();
		if (zen) return renderZen(width);
		const th = themeRef;
		const totalWidth = Math.max(1, Math.min(PANEL.width, width));
		const w = Math.min(PANEL_WIDTH, totalWidth);
		renderedListWidth = w;
		const pw = Math.max(0, totalWidth - w);
		const chrome = panelChrome(th, w, tuiRef?.terminal?.rows ?? 30, tuiRef);
		const inner = Math.max(1, chrome.inner);
		const h = panelHeight();
		const list = rows();
		const refs = referenced();
		const focused = !!handle?.isFocused() && !viewerFocused;
		if (keepSelectionVisible) {
			if (selected < scroll) scroll = selected;
			if (selected >= scroll + h) scroll = selected - h + 1;
		}
		if (scroll > Math.max(0, list.length - h)) scroll = Math.max(0, list.length - h);

		const fit = (s: string) => truncateToWidth(s, inner, "…", true);

		const title = `Explorer · ${path.basename(root) || root}`;
		const out: string[] = [chrome.border(true), chrome.frame(th.bold(title))];

		for (let i = 0; i < h; i++) {
			const r = list[scroll + i];
			let line = "";
			if (r) {
				const indent = "  ".repeat(r.depth);
				const isRef = !r.isDir && refs.has(path.relative(root, r.abs));
				const icon = r.isDir ? (expanded.has(r.abs) ? "▾ " : "▸ ") : isRef ? "@ " : "  ";
				const mark = r.isDir ? (dirHasChanges(r.abs) ? "•" : "") : (markOf(r.abs) ?? "");
				const color =
					mark === "A" || mark === "?"
						? "success"
						: mark === "M" || mark === "•"
							? "warning"
							: mark === "D"
								? "error"
								: r.isDir
									? "accent"
									: "text";
				const nameW = Math.max(1, inner - visibleWidth(indent + icon) - (mark ? 2 : 0) - 1);
				const label = truncateToWidth(r.name + (r.isDir ? "/" : ""), nameW, "…");
				const pad = " ".repeat(Math.max(0, nameW - visibleWidth(label)));
				const isSel = scroll + i === selected;
				const styledName = isSel && !focused ? th.underline(label) : label;
				line = fit(` ${indent}${th.fg(isRef ? "accent" : "dim", icon)}${th.fg(color, styledName)}${pad}${mark ? " " + th.fg(color, mark) : ""}`);
				if (isSel && focused) line = chrome.paint(line, "text", true);
			} else if (i === 0) {
				line = fit(th.fg("dim", " (empty)"));
			} else line = fit("");
			out.push(chrome.frame(line));
		}

		const hint = focused ? " ↑↓ browse · → read · z zen · ⏎ @ " : " ^F close · /explorer ";
		const pos = list.length ? ` ${selected + 1}/${list.length} ` : "";
		out.push(chrome.frame(th.fg("muted", pos)), chrome.frame(th.fg("muted", hint)), chrome.border(false));
		if (pw < 4) return panelChrome(th, totalWidth, tuiRef?.terminal?.rows ?? 30, tuiRef).finish(out);
		const previewChrome = panelChrome(th, pw, tuiRef?.terminal?.rows ?? 30, tuiRef);
		const gutterWidth = layoutPreview(previewChrome.inner);
		clampPreview();
		const frame = previewChrome.frame;
		const row = list[selected];
		const label = (row ? path.relative(root, row.abs) : "Preview").replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
		const previewTitle = truncateToWidth(` ${viewerFocused ? "READER" : "PREVIEW"} · ${label} `, pw - 2);
		const hintText = viewerFocused ? "↑↓ scroll · Shift+↑↓ 5 lines · z zen · ← browser" : "→ focus preview · z zen";
		const position = previewReadable ? ` · ${previewMarkdown ? "rows " : ""}${previewOffset + 1}–${Math.min(previewLines.length, previewOffset + h)}/${previewLines.length}` : "";
		const preview = [
			previewChrome.border(true), frame(th.bold(previewTitle)),
			...Array.from({ length: h }, (_, i) => {
				return frame(previewLine(previewOffset + i, gutterWidth()));
			}),
			frame(th.fg("muted", position)), frame(th.fg("muted", hintText)), previewChrome.border(false),
		];
		return panelChrome(th, totalWidth, tuiRef?.terminal?.rows ?? 30, tuiRef).finish(out.map((line, i) => chrome.fit(line, w) + preview[i]!));
	};

	// ---------- registration ----------

	for (const key of ["ctrl+f"]) {
		pi.registerShortcut(key, {
			description: "Toggle file explorer",
			handler: async (ctx) => toggle(ctx),
		});
	}

	pi.registerCommand("explorer", {
		description: "Open/focus file explorer (args: close | refresh)",
		handler: async (args, ctx) => {
			if (ctx.mode !== "tui") return ctx.ui.notify("explorer requires interactive mode", "error");
			const a = (args ?? "").trim();
			if (a === "close") return close();
			if (a === "refresh") {
				refreshGit();
				return invalidate();
			}
			open(ctx, true); // opens, or re-focuses if already open
		},
	});

	pi.on("session_start", async (_e, ctx) => {
		lastCtx = ctx; // panel starts closed; ctrl+f or /explorer opens it
		root = ctx.cwd ?? process.cwd(); // so change tracking resolves paths before first open
	});

	pi.on("session_shutdown", async () => close());

	// Only one right-side panel at a time (shared with git-changes.ts)
	pi.events.on("side-panel:open", (id: unknown) => {
		if (id !== "file-explorer" && handle) close();
	});

	pi.on("tool_execution_start", async (event: any) => {
		const name = String(event.toolName).toLowerCase();
		if (name !== "write" && name !== "edit") return;
		const p = event.args?.path ?? event.args?.file_path;
		if (!p) return;
		const abs = toHostPath(p);
		pending.set(event.toolCallId, { abs, existed: fs.existsSync(abs) });
	});

	pi.on("tool_execution_end", async (event: any) => {
		const info = pending.get(event.toolCallId);
		pending.delete(event.toolCallId);
		if (info && !event.isError) {
			const prev = agentMarks.get(info.abs);
			agentMarks.set(info.abs, prev === "A" || !info.existed ? "A" : "M");
			revealPath(info.abs);
		}
		// any tool (incl. bash) may have changed the tree; only refresh while open
		if (handle) {
			refreshGit();
			invalidate();
		}
	});
}
