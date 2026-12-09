import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { parseColor, matchesKey, replaceControlCharacters, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { execFile } from "node:child_process";
import * as path from "node:path";
import { patchJson } from "./extensions-manager/index";
import { moodByName } from "./shared/mood-catalog";
import { PANEL, panelChrome, panelScreen, panelOverlay, panelViewport } from "./shared/panel";
import { borderBands, cached, ink, inkBg, palette, xterm256 } from "./shared/ornament";

/**
 * Centered "Source Control" panel using shared panel chrome.
 * Same feel as file-explorer.ts (only one of the two panels is open at a time).
 *
 *   ctrl+g              toggle the panel (open + focus / close)
 *   (pi's external-editor key moved to ctrl+shift+g in ~/.pi/agent/keybindings.json)
 *   /changes            open, or re-focus an open panel
 *   /changes close      close the panel
 *
 * Files stay on the left; selecting/clicking a file previews its diff on the right.
 *   ↑/↓ j/k select · Enter/→ focus diff · ← collapse/parent · c fold/unfold all folders · v tree/flat file list
 *   d toggle inline/side-by-side diff (saved) · s/u stage/unstage · o open externally · a/@ reference · . ignored · r refresh
 * Diff focus: ↑↓ scroll · Shift+↑↓ 5 lines · PgUp/PgDn page · [ ] hunks
 *   ←/Esc/q return to list · Tab switches panes · ctrl+g closes both
 * Mouse: click file selects; click group expands/collapses; wheel scrolls its pane.
 * Clicks never steal keyboard focus from chat; click outside closes the panel.
 */

const PANEL_ID = "git-changes";
const PANEL_EVENT = "side-panel:open"; // shared with file-explorer.ts
const MIN_TERM_WIDTH = 90;
const REFRESH_MS = 4000;
const MAX_DIFF_LINES = 20000;

type Group = "merge" | "staged" | "changes" | "ignored";
interface Entry {
	group: Group;
	code: string; // M A D R C T U(ntracked) !(conflict)
	path: string; // relative to repo root
	orig?: string; // rename/copy source
}
type Row = { depth: number; key: string } & (
	{ kind: "header"; group: Group; count: number } | { kind: "folder"; group: Group; name: string } | { kind: "file"; entry: Entry }
);

function fileRows(entries: Entry[], flat: boolean): Row[] {
	interface Dir { dirs: Map<string, Dir>; files: Entry[] }
	const dir = (): Dir => ({ dirs: new Map(), files: [] });
	const out: Row[] = [];
	for (const group of GROUP_ORDER) {
		const list = entries.filter(e => e.group === group);
		if (!list.length) continue;
		out.push({kind: "header", group, count: list.length, key: group, depth: 0});
		if (flat) {
			for (const entry of list) out.push({kind: "file", entry, depth: 1, key: `${group}:${entry.path}`});
			continue;
		}
		const root = dir();
		for (const entry of list) {
			let node = root;
			// Git can report an ignored directory as a single leaf ending in '/'.
			for (const name of entry.path.replace(/\/$/, "").split("/").slice(0, -1)) {
				if (!node.dirs.has(name)) node.dirs.set(name, dir());
				node = node.dirs.get(name)!;
			}
			node.files.push(entry);
		}
		const visit = (node: Dir, prefix: string, depth: number) => {
			for (const [name, child] of [...node.dirs].sort(([a],[b]) => a.localeCompare(b))) {
				const key = `${prefix}/${name}`;
				out.push({kind: "folder", group, depth, key, name});
				visit(child, key, depth + 1);
			}
			for (const entry of node.files) out.push({kind: "file", entry, depth, key: `${group}:${entry.path}`});
		};
		visit(root, group, 1);
	}
	return out;
}
interface DiffLine {
	kind: "add" | "del" | "ctx" | "hunk" | "meta";
	old?: number;
	nw?: number;
	text: string;
}

type DiffLayout = "inline" | "side-by-side";
interface DiffRow { source: number; continuation?: boolean; line?: DiffLine; left?: DiffLine; right?: DiffLine }

/** Pair each contiguous change block, without pairing across context or hunk boundaries. */
function splitDiff(lines: DiffLine[]): DiffRow[] {
	const rows: DiffRow[] = [];
	for (let i = 0; i < lines.length;) {
		const line = lines[i]!;
		if (line.kind === "add" || line.kind === "del") {
			const start = i, left: DiffLine[] = [], right: DiffLine[] = [];
			while (i < lines.length && (lines[i]!.kind === "add" || lines[i]!.kind === "del")) {
				const item = lines[i++]!;
				(item.kind === "del" ? left : right).push(item);
			}
			for (let j = 0; j < Math.max(left.length, right.length); j++) rows.push({source: start + j, left: left[j], right: right[j]});
		} else {
			rows.push(line.kind === "ctx" ? {source: i, left: line, right: line} : {source: i, line});
			i++;
		}
	}
	return rows;
}

// Hard-wrap by terminal columns without dropping indentation or splitting graphemes.
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function wrapLine(line: DiffLine | undefined, width: number): DiffLine[] {
	if (!line) return [];
	if (visibleWidth(line.text) <= width) return [line];
	const parts: DiffLine[] = [];
	let text = "", columns = 0;
	const flush = () => {
		parts.push(parts.length ? { kind: line.kind, text } : { ...line, text });
		text = ""; columns = 0;
	};
	for (const {segment} of graphemes.segment(line.text)) {
		const size = visibleWidth(segment);
		if (columns && columns + size > width) flush();
		text += segment; columns += size;
	}
	flush();
	return parts;
}

// ---------- diff minimap (#6) ----------

/** 0 none · 1 hunk header · 2 added · 3 deleted · 4 added + deleted. */
type MapMark = 0 | 1 | 2 | 3 | 4;

/** Bucket the displayed diff rows onto `height` minimap rows (stretched when the diff is short). */
function minimapMarks(rows: DiffRow[], height: number): MapMark[] {
	const n = rows.length, out: MapMark[] = [];
	for (let i = 0; i < height; i++) {
		const from = Math.floor((i * n) / height), to = Math.max(from + 1, Math.floor(((i + 1) * n) / height));
		let add = false, del = false, hunk = false;
		for (let r = from; r < Math.min(n, to); r++) {
			const row = rows[r]!;
			for (const line of [row.line, row.left, row.right]) {
				if (line?.kind === "add") add = true;
				else if (line?.kind === "del") del = true;
				else if (line?.kind === "hunk") hunk = true;
			}
		}
		out.push(add && del ? 4 : add ? 2 : del ? 3 : hunk ? 1 : 0);
	}
	return out;
}

/** Minimap rows [first, last] covered by the viewport [top, top + height) of `n` diff rows. */
function minimapThumb(n: number, top: number, height: number): [number, number] {
	if (n <= height) return [0, height - 1];
	const first = Math.min(height - 1, Math.floor((top * height) / n));
	return [first, Math.min(height - 1, Math.max(first, Math.ceil(((top + height) * height) / n) - 1))];
}

/** Diff row to show at the top when the minimap row `y` is clicked/dragged (centres the viewport on it). */
function minimapJump(n: number, y: number, height: number): number {
	const row = Math.max(0, Math.min(height - 1, y));
	return Math.max(0, Math.min(Math.max(0, n - height), Math.round(((row + 0.5) * n) / height - height / 2)));
}

const GROUP_LABEL: Record<Group, string> = { merge: "MERGE CHANGES", staged: "STAGED CHANGES", changes: "CHANGES", ignored: "IGNORED" };
const GROUP_ORDER: Group[] = ["merge", "staged", "changes", "ignored"];

const codeColor = (code: string) =>
	code === "I" ? "dim" : code === "A" || code === "U" ? "success" : code === "D" || code === "!" ? "error" : code === "R" || code === "C" ? "accent" : "warning";

function git(cwd: string, args: string[], okCodes: number[] = [0], signal?: AbortSignal): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile("git", ["-C", cwd, ...args], { signal, timeout: 15000, maxBuffer: 64 * 1024 * 1024 }, (err: any, stdout, stderr) => {
			if (err && !okCodes.includes(typeof err.code === "number" ? err.code : -1)) {
				reject(new Error(String(stderr || err.message).trim().split("\n")[0]));
			} else resolve(String(stdout));
		});
	});
}

function parseStatus(out: string): { branch: string; entries: Entry[] } {
	const parts = out.split("\0");
	const entries: Entry[] = [];
	let branch = "";
	for (let i = 0; i < parts.length; i++) {
		const p = parts[i];
		if (!p) continue;
		if (p.startsWith("## ")) {
			branch = p.slice(3);
			continue;
		}
		const x = p[0]!;
		const y = p[1]!;
		const file = p.slice(3);
		let orig: string | undefined;
		if ("RC".includes(x) || "RC".includes(y)) orig = parts[++i];
		if (x === "!") continue;
		if (x === "?") {
			entries.push({ group: "changes", code: "U", path: file });
			continue;
		}
		if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) {
			entries.push({ group: "merge", code: "!", path: file });
			continue;
		}
		if (x !== " ") entries.push({ group: "staged", code: x, path: file, orig: "RC".includes(x) ? orig : undefined });
		if (y !== " ") entries.push({ group: "changes", code: y, path: file, orig: "RC".includes(y) ? orig : undefined });
	}
	entries.sort((a, b) => a.path.localeCompare(b.path));
	return { branch, entries };
}

function formatBranch(raw: string): string {
	if (!raw) return "";
	let s = raw.replace(/^No commits yet on /, "");
	const ahead = /ahead (\d+)/.exec(s)?.[1];
	const behind = /behind (\d+)/.exec(s)?.[1];
	s = s.replace(/ \[.*\]$/, "").split("...")[0]!;
	return `${s}${ahead ? ` ↑${ahead}` : ""}${behind ? ` ↓${behind}` : ""}`;
}

function parseDiff(out: string): DiffLine[] {
	const res: DiffLine[] = [];
	let o = 0;
	let n = 0;
	let inHunks = false;
	let combined = false;
	for (const raw0 of out.split("\n")) {
		if (res.length >= MAX_DIFF_LINES) {
			res.push({ kind: "meta", text: "… diff truncated" });
			break;
		}
		const raw = replaceControlCharacters(raw0.replace(/\t/g, "    "));
		if (/^(diff --git|diff --cc|diff --combined|index |--- |\+\+\+ )/.test(raw)) continue;
		const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
		if (m) {
			o = Number(m[1]);
			n = Number(m[2]);
			inHunks = true;
			combined = false;
			res.push({ kind: "hunk", text: raw });
			continue;
		}
		if (raw.startsWith("@@@")) {
			inHunks = true;
			combined = true;
			res.push({ kind: "hunk", text: raw });
			continue;
		}
		if (!inHunks) {
			if (raw) res.push({ kind: "meta", text: raw });
			continue;
		}
		if (combined) {
			const pre = raw.slice(0, 2);
			res.push({ kind: pre.includes("+") ? "add" : pre.includes("-") ? "del" : "ctx", text: raw });
			continue;
		}
		const c = raw[0];
		if (c === "+") res.push({ kind: "add", nw: n++, text: raw.slice(1) });
		else if (c === "-") res.push({ kind: "del", old: o++, text: raw.slice(1) });
		else if (c === " ") res.push({ kind: "ctx", old: o++, nw: n++, text: raw.slice(1) });
		else if (c === "\\") res.push({ kind: "meta", text: raw });
	}
	if (res.length === 0) res.push({ kind: "meta", text: "No textual changes" });
	return res;
}

export default function gitChanges(pi: ExtensionAPI) {
	let cwd = process.cwd();
	let repoRoot: string | undefined;
	let repoError: string | undefined;
	let branch = "";
	let entries: Entry[] = [];
	let loaded = false;
	const collapsed = new Set<string>();
	let selected = 0;
	let scroll = 0;
	let keepSelectionVisible = true;

	let handle: any | undefined;
	let closePanel: (() => void) | undefined;
	let tuiRef: any | undefined;
	let themeRef: any | undefined;
	let panelComp: any | undefined;
	let returnFocus: any | undefined;
	let lastCtx: ExtensionContext | undefined;
	let unpatchOutsideClick: (() => void) | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let refreshRequest: AbortController | undefined;
	let viewerFocused = false;
	let zen = false;
	let previewKey = "";
	let previewEntryKey = "";
	let previewRevision = 0;
	let previewRequest: AbortController | undefined;
	let previewLines: DiffLine[] = [];
	let previewTop = 0;
	let renderedListWidth = 40;
	let diffLayout: DiffLayout = "inline";
	let layoutLoaded = false;
	let previewSplit = false;
	let cachedLines: DiffLine[] | undefined;
	let cachedSplit = false;
	let cachedRows: DiffRow[] = [];
	// Minimap marks are cached per displayed diff and height; only the thumb is recomputed per frame.
	let mapRowsKey: DiffRow[] | undefined;
	let mapHeight = 0;
	let mapMarks: MapMark[] = [];
	let mapX = -1; // body-local column of the minimap, -1 when hidden
	let mapDragging = false;
	let countsKey: DiffLine[] | undefined;
	let counts = "";
	const marksFor = (display: DiffRow[], height: number) => {
		if (mapRowsKey !== display || mapHeight !== height) {
			mapRowsKey = display;
			mapHeight = height;
			mapMarks = minimapMarks(display, height);
		}
		return mapMarks;
	};
	let contentWidth = 120, gutterDigits = 0;
	const viewRows = (): DiffRow[] => {
		if (cachedLines !== previewLines || cachedSplit !== previewSplit) {
			cachedLines = previewLines;
			cachedSplit = previewSplit;
			const logical: DiffRow[] = previewSplit ? splitDiff(previewLines) : previewLines.map((line, source) => ({line, source}));
			const leftWidth = Math.floor((contentWidth - 3) / 2);
			cachedRows = logical.flatMap<DiffRow>(row => {
				if (row.line) {
					const gutter = gutterDigits && row.line.kind !== "meta" && row.line.kind !== "hunk" ? 2 * gutterDigits + 4 : 0;
					return wrapLine(row.line, Math.max(1, contentWidth - gutter)).map((line, i) => ({ ...row, line, continuation: i > 0 }));
				}
				const left = wrapLine(row.left, leftWidth - gutterDigits - 3);
				const right = wrapLine(row.right, contentWidth - 3 - leftWidth - gutterDigits - 3);
				return Array.from({length: Math.max(left.length, right.length)}, (_, i) => ({source: row.source, left: left[i], right: right[i], continuation: i > 0}));
			});
		}
		return cachedRows;
	};
	const setLayout = (split: boolean, width: number, digits: number) => {
		if (split === previewSplit && width === contentWidth && digits === gutterDigits) return;
		const source = cachedRows[previewTop]?.source ?? 0;
		previewSplit = split; contentWidth = width; gutterDigits = digits;
		cachedLines = undefined;
		previewTop = Math.max(0, viewRows().findIndex(row => row.source >= source));
	};

	// ---------- data ----------

	let showIgnored = false;

	const keyOf = (e: Entry) => `${e.group}:${e.path}`;

	let flat = false;
	let allRows: Row[] = [], visible: Row[] | undefined;
	const rebuildRows = () => {
		allRows = fileRows(entries, flat);
		visible = undefined;
	};
	const rows = (): Row[] => {
		if (visible) return visible;
		let hiddenBelow = Infinity;
		return visible = allRows.filter(row => {
			if (row.depth > hiddenBelow) return false;
			hiddenBelow = collapsed.has(row.key) ? row.depth : Infinity;
			return true;
		});
	};

	const refresh = async () => {
		if (refreshRequest) return;
		const controller = new AbortController();
		refreshRequest = controller;
		const readGit = (root: string, args: string[]) => git(root, args, [0], controller.signal);
		let curKey: string | undefined;
		let curPath: string | undefined;
		try {
			const nextRoot = (await readGit(cwd, ["rev-parse", "--show-toplevel"])).trim();
			const st = parseStatus(await readGit(nextRoot, ["status", "--porcelain=v1", "-z", "-b", "--untracked-files=all"]));
			if (showIgnored) {
				// ignored files, with fully-ignored dirs collapsed (e.g. node_modules/)
				const ign = await readGit(nextRoot, ["status", "--porcelain=v1", "-z", "--ignored=traditional", "--untracked-files=normal"]);
				for (const p of ign.split("\0")) {
					if (p.startsWith("!! ")) st.entries.push({ group: "ignored", code: "I", path: p.slice(3) });
				}
			}
			if (controller.signal.aborted) return;
			// Capture the latest selection, not the one from before an asynchronous refresh.
			const cur = rows()[selected];
			curKey = cur?.key;
			curPath = cur?.kind === "file" ? cur.entry.path : undefined;
			repoRoot = nextRoot;
			branch = formatBranch(st.branch);
			entries = st.entries;
			repoError = undefined;
		} catch (e: any) {
			if (controller.signal.aborted) return;
			repoRoot = undefined;
			entries = [];
			branch = "";
			repoError = /not a git repository/i.test(e?.message ?? "") ? "Not a git repository" : (e?.message ?? String(e));
		} finally {
			if (refreshRequest === controller) refreshRequest = undefined;
			if (!controller.signal.aborted) loaded = true;
		}
		if (controller.signal.aborted) return;
		rebuildRows();
		// keep the selection on the same item when possible
		const list = rows();
		if (curKey) {
			let idx = list.findIndex((r) => r.key === curKey);
			// file moved group (staged/unstaged): follow it
			if (idx < 0 && curPath) idx = list.findIndex((r) => r.kind === "file" && r.entry.path === curPath);
			if (idx >= 0) selected = idx;
		}
		if (selected >= list.length) selected = Math.max(0, list.length - 1);
		previewRevision++;
		syncPreview();
		tuiRef?.requestRender();
	};

	const absOf = (e: Entry) => path.join(repoRoot ?? cwd, e.path);

	// ---------- actions ----------

	const notify = (msg: string, type: "info" | "warning" | "error" = "info") => lastCtx?.ui.notify(msg, type);

	const pathsFor = (list: Entry[]) => [...new Set(list.flatMap((e) => (e.orig ? [e.orig, e.path] : [e.path])))];

	const stage = async (list: Entry[]) => {
		list = list.filter((e) => e.group !== "ignored");
		if (!repoRoot || !list.length) return;
		try {
			await git(repoRoot, ["add", "-A", "--", ...pathsFor(list)]);
		} catch (e: any) {
			notify(`git add failed: ${e.message}`, "error");
		}
		await refresh();
	};

	const unstage = async (list: Entry[]) => {
		if (!repoRoot) return;
		list = list.filter((e) => e.group === "staged");
		if (!list.length) return notify("Nothing staged here — use s to stage", "info");
		const paths = pathsFor(list);
		try {
			await git(repoRoot, ["restore", "--staged", "--", ...paths]);
		} catch {
			try {
				await git(repoRoot, ["rm", "--cached", "-r", "-q", "--", ...paths]); // repo without commits
			} catch (e: any) {
				notify(`unstage failed: ${e.message}`, "error");
			}
		}
		await refresh();
	};

	const openExternally = (e: Entry) => {
		if (e.code === "D" && e.group !== "merge") return notify(`${e.path} is deleted`, "warning");
		const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
		execFile(cmd, [absOf(e)], { timeout: 10000 }, (err) => {
			if (err) notify(`Could not open ${e.path}: ${String(err.message).split("\n")[0]}`, "error");
		});
	};

	const referenced = (): Set<string> => {
		const text = lastCtx?.ui.getEditorText?.() ?? "";
		return new Set([...text.matchAll(/(?:^|\s)@(\S+)/g)].map((m) => m[1]!));
	};
	const refPath = (e: Entry) => path.relative(cwd, absOf(e)) || ".";

	const addReference = (e: Entry) => {
		if (!lastCtx) return;
		const rel = refPath(e);
		if (referenced().has(rel)) return notify(`@${rel} is already in your message`);
		const text = lastCtx.ui.getEditorText?.() ?? "";
		lastCtx.ui.pasteToEditor(`${text && !/\s$/.test(text) ? " " : ""}@${rel} `);
	};

	// ---------- diff viewer ----------

	const diffArgs = (e: Entry): { args: string[]; ok: number[] } => {
		if (e.group === "staged")
			return { args: ["diff", "--cached", "--no-color", "--no-ext-diff", "--no-textconv", "-M", "--", ...(e.orig ? [e.orig, e.path] : [e.path])], ok: [0] };
		if (e.code === "U") return { args: ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-index", "--", "/dev/null", e.path], ok: [0, 1] };
		return { args: ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--", e.path], ok: [0] };
	};

	const clampPreview = () => {
		previewTop = Math.max(0, Math.min(previewTop, Math.max(0, viewRows().length - panelHeight())));
	};

	/** One attached preview; cancel superseded reads and reject stale completions. */
	const syncPreview = () => {
		if (!tuiRef) return;
		const row = rows()[selected];
		const entry = row?.kind === "file" ? row.entry : undefined;
		const entryKey = entry ? keyOf(entry) : "";
		const key = JSON.stringify([repoRoot, entryKey, entry?.code, entry?.orig, previewRevision]);
		if (key === previewKey) return;
		previewKey = key;
		previewRequest?.abort();
		previewRequest = undefined;
		const sameEntry = entryKey === previewEntryKey;
		if (!sameEntry) previewTop = 0;
		previewEntryKey = entryKey;
		if (!entry || !repoRoot || entry.group === "ignored") {
			viewerFocused = false;
			previewLines = [{ kind: "meta", text: entry?.group === "ignored"
				? "Ignored file — o to open, a to reference" : "Select a changed file to preview its diff." }];
			return;
		}
		const controller = new AbortController();
		previewRequest = controller;
		// Retain the current diff while refreshing the same file (and its scroll offset).
		if (!sameEntry || !previewLines.length) previewLines = [{ kind: "meta", text: "Loading…" }];
		const { args, ok } = diffArgs(entry);
		void git(repoRoot, args, ok, controller.signal).then(out => {
			if (controller.signal.aborted || previewKey !== key) return;
			previewLines = parseDiff(out);
			clampPreview();
			tuiRef?.requestRender();
		}, err => {
			if (controller.signal.aborted || previewKey !== key) return;
			previewLines = [{ kind: "meta", text: `Error: ${replaceControlCharacters(String(err.message))}` }];
			clampPreview();
			tuiRef?.requestRender();
		});
	};

	const toggleLayout = () => {
		const next: DiffLayout = diffLayout === "inline" ? "side-by-side" : "inline";
		try {
			patchJson(path.join(getAgentDir(), "settings.json"), settings => {
				settings.extensionPreferences ??= {};
				settings.extensionPreferences["git-changes"] = {...settings.extensionPreferences["git-changes"], diffLayout: next};
				return settings;
			});
			diffLayout = next;
		} catch (err: any) { notify(`Could not save diff layout: ${err.message}`, "error"); }
		tuiRef?.requestRender();
	};

	const focusDiff = () => {
		syncPreview();
		const row = rows()[selected];
		if (row?.kind === "file" && row.entry.group !== "ignored") viewerFocused = true;
	};

	// ---------- panel lifecycle ----------

	const panelHeight = () => Math.max(1, panelViewport(tuiRef).height - 5);

	const focusPanel = () => {
		if (!handle) return;
		if (handle.isHidden()) handle.setHidden(false);
		const cur = tuiRef?.getFocusedComponent?.();
		if (cur && cur !== panelComp) returnFocus = cur;
		handle.focus();
		if (!handle.isFocused()) notify(`Changes panel needs a terminal at least ${MIN_TERM_WIDTH} columns wide`, "warning");
		tuiRef?.requestRender();
	};

	const unfocusPanel = () => {
		if (!handle) return;
		if (returnFocus) handle.unfocus({ target: returnFocus });
		else handle.unfocus();
		tuiRef?.requestRender();
	};

	/** Close on a left click outside any overlay (same technique as file-explorer.ts). */
	const patchOutsideClick = (tui: any) => {
		const original = tui?.dispatchMouseToOverlay;
		if (typeof original !== "function") return;
		const patched = function (this: any, event: any) {
			const result = original.call(this, event);
			if (!result?.hit && event?.type === "press" && event?.button === "left" && handle && !handle.isHidden()) {
				queueMicrotask(() => close());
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
		if (!layoutLoaded) {
			diffLayout = (pi.getSettings() as any).extensionPreferences?.["git-changes"]?.diffLayout === "side-by-side" ? "side-by-side" : "inline";
			layoutLoaded = true;
		}
		if (handle) {
			handle.setHidden(false);
			if (focus) focusPanel();
			return;
		}
		if (ctx.mode !== "tui") return;
		cwd = ctx.cwd ?? process.cwd();
		pi.events.emit(PANEL_EVENT, PANEL_ID); // close the file explorer if it's open

		void ctx.ui.custom<void>(
			(tui, theme, _kb, done) => {
				tuiRef = tui;
				themeRef = theme;
				closePanel = () => done();
				patchOutsideClick(tui);
				loaded = false;
				collapsed.clear();
				visible = undefined;
				void refresh();
				timer = setInterval(() => void refresh(), REFRESH_MS);
				panelComp = {
					render: (width: number) => render(width),
					handleInput: (data: string) => handleInput(data),
					handleMouse: (ev: any) => handleMouse(ev),
					invalidate: () => {},
					dispose: () => {
						zen = false;
						viewerFocused = false;
						previewRequest?.abort();
						refreshRequest?.abort();
						refreshRequest = undefined;
						previewKey = "";
						previewEntryKey = "";
						previewTop = 0;
						previewLines = [];
						cachedLines = undefined;
						cachedRows = [];
						mapRowsKey = undefined;
						mapMarks = [];
						mapX = -1;
						previewSplit = false;
						if (timer) clearInterval(timer);
						timer = undefined;
						unpatchOutsideClick?.();
						handle = undefined;
						closePanel = undefined;
						tuiRef = undefined;
						panelComp = undefined;
					},
				};
				panelComp = panelScreen(panelComp, () => tuiRef);
				return panelComp;
			},
			{
				...panelOverlay(() => tuiRef),
				overlayOptions: () => ({
					...panelOverlay(() => tuiRef).overlayOptions,
					get width() { return tuiRef?.terminal?.columns ?? PANEL.width; },
					get maxHeight() { return tuiRef?.terminal?.rows ?? 30; },
					get margin() { return panelOverlay(() => tuiRef).overlayOptions.margin; },
					nonCapturing: true,
					visible: (w: number) => zen || w >= MIN_TERM_WIDTH,
				}),
				onHandle: (h) => {
					handle = h;
					if (focus) focusPanel();
				},
			},
		);
	};

	const close = () => {
		viewerFocused = false;
		previewRequest?.abort();
		if (handle?.isFocused()) unfocusPanel();
		closePanel?.();
	};

	const toggle = (ctx: ExtensionContext) => {
		lastCtx = ctx;
		if (handle) close();
		else open(ctx, true);
	};

	// ---------- input ----------

	const activate = (r: Row | undefined) => {
		if (!r) return;
		if (r.kind !== "file") {
			if (!collapsed.delete(r.key)) collapsed.add(r.key);
			visible = undefined;
		} else if (r.entry.group === "ignored") notify("Ignored file — o to open, a to reference", "info");
		else focusDiff();
	};

	const groupEntries = (g: Group) => entries.filter((e) => e.group === g);

	const leavesDiff = (data: string) => matchesKey(data, "left") || data === "h" || matchesKey(data, "escape") || data === "q" || matchesKey(data, "tab") || matchesKey(data, "shift+tab");

	const handleDiffInput = (data: string) => {
		if (leavesDiff(data)) viewerFocused = false;
		else if (matchesKey(data, "shift+up")) previewTop -= 5;
		else if (matchesKey(data, "shift+down")) previewTop += 5;
		else if (matchesKey(data, "up") || data === "k") previewTop--;
		else if (matchesKey(data, "down") || data === "j") previewTop++;
		else if (matchesKey(data, "pageUp") || data === "b") previewTop -= panelHeight();
		else if (matchesKey(data, "pageDown") || data === " ") previewTop += panelHeight();
		else if (matchesKey(data, "home") || data === "g") previewTop = 0;
		else if (matchesKey(data, "end") || data === "G") previewTop = viewRows().length;
		else if (data === "]" || data === "n") {
			const next = viewRows().findIndex((row, i) => !row.continuation && row.line?.kind === "hunk" && i > previewTop);
			if (next >= 0) previewTop = next;
		} else if (data === "[" || data === "N") {
			previewTop = viewRows().reduce((prev, row, i) => !row.continuation && row.line?.kind === "hunk" && i < previewTop ? i : prev, 0);
		}
		clampPreview();
		tuiRef?.requestRender();
	};

	const handleInput = (data: string) => {
		syncPreview();
		if (matchesKey(data, "ctrl+g")) return close();
		if (data === "d") return toggleLayout();
		if (zen && (data === "z" || leavesDiff(data))) {
			zen = false;
			tuiRef?.requestRender();
			return;
		}
		if (data === "z") {
			const row = rows()[selected];
			zen = row?.kind === "file" && row.entry.group !== "ignored";
			tuiRef?.requestRender();
			return;
		}
		if (zen || viewerFocused) return handleDiffInput(data);
		const list = rows();
		const cur = list[selected];
		const move = (d: number) => {
			selected = Math.max(0, Math.min(list.length - 1, selected + d));
		};

		if (matchesKey(data, "escape")) return close();
		if (data === "q" || matchesKey(data, "ctrl+g")) return close();

		if (matchesKey(data, "up") || data === "k") move(-1);
		else if (matchesKey(data, "down") || data === "j") move(1);
		else if (matchesKey(data, "pageUp")) move(-panelHeight());
		else if (matchesKey(data, "pageDown")) move(panelHeight());
		else if (matchesKey(data, "home") || data === "g") selected = 0;
		else if (matchesKey(data, "end") || data === "G") selected = list.length - 1;
		else if (matchesKey(data, "tab") || matchesKey(data, "shift+tab")) focusDiff();
		else if (matchesKey(data, "return")) activate(cur);
		else if (matchesKey(data, "right") || data === "l") {
			if (cur && cur.kind !== "file") {
				if (!collapsed.delete(cur.key)) move(1);
				visible = undefined;
			} else activate(cur);
		} else if (matchesKey(data, "left") || data === "h") {
			if (cur && cur.kind !== "file" && !collapsed.has(cur.key)) {
				collapsed.add(cur.key);
				visible = undefined;
			} else if (cur && cur.depth > 0) {
				while (selected > 0 && list[selected]!.depth >= cur.depth) selected--;
			}
		} else if (data === "v") {
			flat = !flat;
			// Reveal the selected file on return to the tree without disturbing other folds.
			if (!flat && cur?.kind === "file") {
				let parent: string = cur.entry.group;
				for (const name of cur.entry.path.replace(/\/$/, "").split("/").slice(0, -1)) {
					parent += `/${name}`;
					collapsed.delete(parent);
				}
			}
			rebuildRows();
			const key = cur?.kind === "folder" ? cur.group : cur?.key;
			selected = Math.max(0, rows().findIndex(r => r.key === key));
		} else if (data === "c" && !flat) {
			const fold = list.some(r => r.kind === "folder" && !collapsed.has(r.key));
			for (const r of allRows) if (r.kind === "folder") {
				if (fold) collapsed.add(r.key);
				else collapsed.delete(r.key);
			}
			visible = undefined;
			const next = rows();
			const shown = new Set(next);
			while (selected > 0 && !shown.has(list[selected]!)) selected--;
			selected = Math.max(0, next.indexOf(list[selected]!));
		} else if (data === "s") {
			if (cur && cur.kind !== "folder") void stage(cur.kind === "header" ? groupEntries(cur.group).filter((e) => e.group !== "staged") : [cur.entry]);
		} else if (data === "u") {
			if (cur && cur.kind !== "folder") void unstage(cur.kind === "header" ? groupEntries(cur.group) : [cur.entry]);
		} else if (data === "o") {
			if (cur?.kind === "file") openExternally(cur.entry);
		} else if (data === "a" || data === "@") {
			if (cur?.kind === "file") addReference(cur.entry);
		} else if (data === ".") {
			showIgnored = !showIgnored;
			refreshRequest?.abort();
			refreshRequest = undefined;
			notify(showIgnored ? "Showing ignored files" : "Hiding ignored files", "info");
			void refresh();
		} else if (data === "r") void refresh();
		else return;

		keepSelectionVisible = true;
		syncPreview();
		tuiRef?.requestRender();
	};

	const handleMouse = (ev: any) => {
		const h = panelHeight();
		// Minimap doubles as a scrollbar: press/drag/click jumps the diff there (keyboard focus unchanged).
		if (ev.type === "release" && mapDragging) { mapDragging = false; return { handled: true, render: false }; }
		const onMap = mapX >= 0 && (ev.x ?? -1) >= mapX - 1 && (ev.x ?? -1) <= mapX + 2 && ev.y >= 2 && ev.y < h + 2;
		if (ev.button === "left" && ((onMap && (ev.type === "press" || ev.type === "click")) || (mapDragging && ev.type === "drag"))) {
			if (ev.type === "press") mapDragging = true;
			previewTop = minimapJump(viewRows().length, (ev.y ?? 2) - 2, h);
			clampPreview();
			tuiRef?.requestRender();
			return { handled: true, capture: ev.type === "press" };
		}
		if ((ev.x ?? 0) >= renderedListWidth) {
			if (ev.type === "wheel") { previewTop += ev.wheelDelta ?? 0; clampPreview(); }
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
		if (ev.type !== "click") return { handled: true, render: false };
		const idx = ev.y >= 2 && ev.y < h + 2 ? scroll + ev.y - 2 : -1;
		const row = rows()[idx];
		if (!row) return { handled: true };
		selected = idx;
		keepSelectionVisible = false;
		viewerFocused = false;
		if (row.kind !== "file") activate(row);
		syncPreview();
		tuiRef?.requestRender();
		return { handled: true };
	};

	// ---------- render ----------

	const render = (width: number): string[] => {
		syncPreview();
		const th = themeRef;
		const totalWidth = Math.max(1, Math.min(PANEL.width, width));
		renderedListWidth = zen ? 0 : Math.min(40, totalWidth);
		const chrome = panelChrome(th, renderedListWidth, tuiRef?.terminal?.rows ?? 30, tuiRef);
		const inner = Math.max(1, chrome.inner);
		const h = panelHeight();
		const list = rows();
		const refs = referenced();
		const focused = !!handle?.isFocused() && !viewerFocused;
		if (selected >= list.length) selected = Math.max(0, list.length - 1);
		if (keepSelectionVisible) {
			if (selected < scroll) scroll = selected;
			if (selected >= scroll + h) scroll = selected - h + 1;
		}
		if (scroll > Math.max(0, list.length - h)) scroll = Math.max(0, list.length - h);

		const out: string[] = [];
		if (!zen) {
			const fit = (s: string) => truncateToWidth(s, inner, "…", true);

			const title = `Source control${branch ? ` · ${branch}` : ""}`;
			out.push(chrome.border(true), chrome.frame(th.bold(title)));

			const body: string[] = [];
			if (!loaded) body.push(fit(th.fg("dim", " Loading…")));
			else if (repoError) {
				body.push(fit(th.fg("warning", ` ${repoError}`)));
				body.push(fit(th.fg("dim", ` ${cwd}`)));
				body.push(fit(""));
				body.push(fit(th.fg("dim", " Start pi inside a repo to use this.")));
			} else if (!list.length) body.push(fit(th.fg("dim", " No changes — working tree clean")));

			if (body.length) {
				for (let i = 0; i < h; i++) out.push(chrome.frame(body[i] ?? ""));
			} else {
				for (let i = 0; i < h; i++) {
					const r = list[scroll + i];
					let line = fit("");
					const isSel = scroll + i === selected;
					const cursor = isSel ? th.bold(th.fg("accent", "▸")) : " ";
					if (r?.kind === "header") {
						const icon = collapsed.has(r.group) ? "▸ " : "▾ ";
						const count = String(r.count);
						const label = truncateToWidth(GROUP_LABEL[r.group], Math.max(1, inner - 4 - count.length - 1));
						const pad = " ".repeat(Math.max(0, inner - 1 - visibleWidth(icon + label) - count.length - 1));
						const lbl = isSel && !focused ? th.underline(label) : label;
						line = fit(`${cursor}${th.fg("dim", icon)}${th.bold(th.fg("accent", lbl))}${pad}${th.fg("dim", count)} `);
					} else if (r?.kind === "folder") {
						const indent = " ".repeat(Math.min(2 * (r.depth - 1), inner >> 1));
						line = fit(`${cursor}${indent}${collapsed.has(r.key) ? "▸" : "▾"} ${replaceControlCharacters(r.name)}/`);
					} else if (r?.kind === "file") {
						const e = r.entry;
						const color = codeColor(e.code);
						const isRef = refs.has(refPath(e));
						const lead = isRef ? th.fg("accent", "@ ") : "  ";
						const indent = " ".repeat(Math.min(2 * (r.depth - 1), inner >> 1));
						const avail = Math.max(1, inner - 6 - indent.length);
						const name = path.basename(e.path) + (e.path.endsWith("/") ? "/" : "");
						const parent = path.dirname(e.path);
						const label = flat && parent !== "." ? `${name} · ${parent}` : name;
						const nameT = truncateToWidth(replaceControlCharacters(label), avail, "…");
						const pad = " ".repeat(Math.max(0, avail - visibleWidth(nameT)));
						const styledName = isSel && !focused ? th.underline(nameT) : nameT;
						line = fit(`${cursor}${indent}${lead}${th.fg("text", styledName)}${pad} ${th.bold(th.fg(color, e.code))} `);
					}
					if (isSel && focused && r) line = chrome.paint(line, "text", true);
					out.push(chrome.frame(line));
				}
			}

			const hint = focused ? (flat ? " v tree view · s/u stage " : " v flat list · c fold · s/u stage ") : " ^G close · /changes ";
			const staged = entries.filter((e) => e.group === "staged").length;
			const pos = loaded && !repoError ? ` ${entries.length - staged}·${staged}s ` : "";
			out.push(chrome.frame(th.fg("muted", pos)), chrome.frame(th.fg("muted", hint)), chrome.border(false));
		}
		const previewWidth = totalWidth - renderedListWidth;
		if (!zen && previewWidth < 4) return chrome.finish(out);
		const pc = panelChrome(th, previewWidth, tuiRef?.terminal?.rows ?? 30, tuiRef);
		const combined = previewLines.some(line => line.kind === "hunk" && line.text.startsWith("@@@"));
		const row = list[selected];
		const entry = row?.kind === "file" ? row.entry : undefined;
		const label = entry ? `${entry.orig ? `${entry.orig} → ` : ""}${entry.path} · ${entry.group === "staged" ? "Staged" : entry.group === "merge" ? "Merge conflict" : entry.code === "U" ? "Untracked" : entry.group === "ignored" ? "Ignored" : "Working tree"}` : "Diff preview";
		const hasGutter = previewLines.some(line => line.old !== undefined || line.nw !== undefined);
		const numberWidth = previewLines.reduce((width, line) => Math.max(width,
			String(line.old ?? "").length, String(line.nw ?? "").length), 4);
		const num = (v?: number) => (v === undefined ? "" : String(v)).padStart(numberWidth);
		// Minimap on the right edge: one column (plus a gap) inside the frame, for real diffs only.
		const showMap = pc.inner >= 24 && previewLines.some(line => line.kind === "add" || line.kind === "del" || line.kind === "hunk");
		const ci = showMap ? pc.inner - 2 : pc.inner;
		setLayout(diffLayout === "side-by-side" && pc.inner >= 60 && !combined, ci, hasGutter ? numberWidth : 0);
		clampPreview();
		const display = viewRows();
		const mode = previewSplit ? "Side by side (old │ new)" : diffLayout === "side-by-side" ? `Inline (${combined ? "merge" : "narrow"})` : "Inline";
		mapX = showMap ? renderedListWidth + 2 + ci + 1 : -1;
		const marks = showMap ? marksFor(display, h) : [];
		const [thumbFrom, thumbTo] = minimapThumb(display.length, previewTop, h);
		const mapCell = (row: number) => {
			const mark = marks[row] ?? 0, inThumb = row >= thumbFrom && row <= thumbTo;
			const glyph = mark === 0 ? (inThumb ? "┃" : "│") : mark === 1 ? (inThumb ? "━" : "─") : inThumb ? "█" : "▐";
			const role = ([inThumb ? "accent" : "borderMuted", "accent", "success", "error", "warning"] as const)[mark];
			if (!borderBands(th).length) return th.fg(role, glyph);
			const colors = cached(th, "git-changes:minimap", () => {
				const p = palette(th);
				return { accent: xterm256(p.accent), borderMuted: xterm256(p.borderMuted), success: xterm256(p.success),
					error: xterm256(p.error), warning: xterm256(p.warning), thumb: xterm256(p.selectedBg) };
			});
			const cell = ink(colors[role], glyph);
			return inThumb ? inkBg(colors.thumb, cell) : cell;
		};
		const frameRow = (text: string, row: number) => pc.frame(showMap ? pc.fit(text, ci) + " " + mapCell(row) : text);
		// Give changed lines a one-column cue that survives monochrome rendering.
		const signInk = (sign: string) => sign === "+" ? th.style(sign, { fg: "toolDiffAdded", inverse: true })
			: sign === "-" ? th.style(sign, { fg: "toolDiffRemoved", bold: true, underline: true }) : sign;
		// Diff bands express additions/deletions, not the execution state of a tool card.
		const diffInks = cached(th, "git-changes:diff-bands", () => {
			const mood = moodByName(th.name);
			return mood && { add: parseColor(mood.diffAddedBg), del: parseColor(mood.diffRemovedBg) };
		});
		const band = (kind: DiffLine["kind"], text: string, width: number) => {
			const fitted = pc.fit(text, width);
			if (diffInks && (kind === "add" || kind === "del")) return th.style(fitted, { bg: diffInks[kind] });
			return kind === "add" ? th.bg("toolSuccessBg", fitted) : kind === "del" ? th.bg("toolErrorBg", fitted) : fitted;
		};
		const cellWidth = Math.max(1, Math.floor((ci - 3) / 2));
		const cell = (line: DiffLine | undefined, old: boolean, width: number) => {
			if (!line) return pc.fit("", width);
			const color = line.kind === "del" ? "toolDiffRemoved" : line.kind === "add" ? "toolDiffAdded" : "toolDiffContext";
			const sign = line.old === undefined && line.nw === undefined ? " " : line.kind === "del" ? "-" : line.kind === "add" ? "+" : " ";
			return band(line.kind, th.fg("dim", `${num(old ? line.old : line.nw)} │`) + signInk(sign) + th.fg(color, line.text), width);
		};
		const content = Array.from({ length: h }, (_, i) => {
			const item = display[previewTop + i];
			if (previewSplit && item && !item.line) return frameRow(cell(item.left, true, cellWidth) + th.fg("dim", " │ ") + cell(item.right, false, ci - cellWidth - 3), i);
			const line = item?.line;
			if (!line) return frameRow("", i);
			const gutter = hasGutter && line.kind !== "hunk" && line.kind !== "meta" ? th.fg("dim", `${num(line.old)} ${num(line.nw)} │`) : "";
			const color = line.kind === "add" ? "toolDiffAdded" : line.kind === "del" ? "toolDiffRemoved" : line.kind === "ctx" ? "toolDiffContext" : line.kind === "hunk" ? "accent" : "dim";
			const prefix = item.continuation && gutter ? " " : hasGutter ? line.kind === "add" ? "+" : line.kind === "del" ? "-" : line.kind === "ctx" ? " " : "" : "";
			return frameRow(band(line.kind, gutter + signInk(prefix) + th.fg(color, line.text), ci), i);
		});
		// Wide previews carry the heading in the notched title tab; the freed row shows the hunk/line counts.
		const heading = `${zen ? "ZEN" : viewerFocused ? "DIFF" : "PREVIEW"} · ${replaceControlCharacters(label)}`;
		if (countsKey !== previewLines) {
			countsKey = previewLines;
			const n = (kind: DiffLine["kind"]) => previewLines.filter(line => line.kind === kind).length;
			counts = n("hunk") ? `${n("hunk")} hunk${n("hunk") === 1 ? "" : "s"} · +${n("add")} −${n("del")}` : "";
		}
		const preview = [...(pc.narrow ? [pc.border(true), pc.frame(th.bold(heading))] : [pc.border(true, heading), pc.frame(th.fg("muted", counts))]),
			...content, pc.frame(th.fg("muted", ` ${mode} · d layout · ${previewTop + 1}–${Math.min(display.length, previewTop + h)}/${display.length}`)),
			pc.frame(th.fg("muted", zen ? "↑↓ scroll · [ ] hunk · z/Esc back" : viewerFocused ? "↑↓ scroll · [ ] hunk · z zen · ←/Esc list" : "→/Enter focus diff · z zen · wheel scroll")), pc.border(false)];
		if (zen) return pc.finish(preview);
		const full = panelChrome(th, totalWidth, tuiRef?.terminal?.rows ?? 30, tuiRef);
		return full.finish(out.map((line, i) => chrome.fit(line, renderedListWidth) + preview[i]));
	};

	// ---------- registration ----------

	pi.registerShortcut("ctrl+g", {
		description: "Toggle git changes panel",
		handler: async (ctx) => toggle(ctx),
	});

	pi.registerCommand("changes", {
		description: "Open/focus git changes panel (args: close | refresh)",
		handler: async (args, ctx) => {
			if (ctx.mode !== "tui") return ctx.ui.notify("changes panel requires interactive mode", "error");
			const a = (args ?? "").trim();
			if (a === "close") return close();
			if (a === "refresh") return void refresh();
			open(ctx, true);
		},
	});

	pi.events.on(PANEL_EVENT, (id: unknown) => {
		if (id !== PANEL_ID && handle) close();
	});

	pi.on("session_start", async (_e, ctx) => {
		lastCtx = ctx; // panel starts closed
		cwd = ctx.cwd ?? process.cwd();
	});

	pi.on("session_shutdown", async () => close());

	pi.on("tool_execution_end", async () => {
		if (handle) void refresh();
	});
}
