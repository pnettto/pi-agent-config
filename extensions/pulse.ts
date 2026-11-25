/**
 * /pulse: activity heatmaps (sessions, active time or cost; commits in this repo),
 * today's active time / sessions / cost, current and best streak, a 30-day cost sparkline
 * and per-model cost/usage bars for the whole indexed horizon.
 *
 * Data comes from a small cached index (`<agentDir>/pulse-index.json`, local only) that is
 * refreshed in the background at session start when it is older than 30 minutes, and only
 * re-reads session files whose size or mtime changed. Opening /pulse never scans sessions:
 * it uses the index plus the live current session. `r` in the panel refreshes on demand.
 *
 * Each session line is scanned once for `timestamp`, `cost.total` and `model`; per-day stats
 * keep `{ ms, cost, msgs }` plus a per-model breakdown, and `Data.models` holds the totals
 * for the model section. Index version 2 added the model dimension: a version-1 index is
 * discarded and rebuilt (it is a local cache, never tracked).
 */

import { promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { ExtensionAPI, ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import { getAgentDir } from '@earendil-works/pi-coding-agent';
import { matchesKey, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import { GLYPH, bands, cached, ink, palette } from './shared/ornament';
import { panelChrome, panelDismiss, panelKey, panelOverlay, panelScreen } from './shared/panel';

export const IDLE_MS = 5 * 60_000;       // gaps longer than this are not active time
export const STALE_MS = 30 * 60_000;     // background refresh when the index is older than this
export const HORIZON_DAYS = 400;
const DAY = 86_400_000;

/** Cost and message count attributed to one model reference (`provider/id`). */
export type ModelStat = { cost: number; msgs: number };
export type DayStat = { ms: number; cost: number; msgs: number; models?: Record<string, ModelStat> };
export type FileStat = { mtimeMs: number; size: number; days: Record<string, DayStat> };
export type Index = { version: 2; builtAt: number; files: Record<string, FileStat>; commits: Record<string, { builtAt: number; days: Record<string, number> }> };
export type Data = { sessions: Record<string, { sessions: number; ms: number; cost: number }>; commits: Record<string, number>; models: Record<string, ModelStat> };
/** Bump when the index shape changes: older files are discarded and rebuilt. */
export const INDEX_VERSION = 2;

const pad = (n: number) => String(n).padStart(2, '0');
export const dayKey = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const emptyIndex = (): Index => ({ version: INDEX_VERSION, builtAt: 0, files: {}, commits: {} });

/** `provider/id`, dropping any ` · <thinking level>` suffix so levels do not split a model. */
export const modelKey = (value: unknown) => typeof value === 'string' ? value.split(' · ')[0]!.trim() : '';

/** Fold (timestamp, cost, isMessage, model) points into per-day active time, cost, messages and per-model totals. */
export function accumulate(points: Iterable<[number, number, boolean, string?]>): Record<string, DayStat> {
	const days: Record<string, DayStat> = {};
	let prev = 0;
	for (const [ts, cost, msg, rawModel] of points) {
		if (!Number.isFinite(ts)) continue;
		const day = (days[dayKey(ts)] ??= { ms: 0, cost: 0, msgs: 0 });
		if (prev && ts >= prev && ts - prev <= IDLE_MS) day.ms += ts - prev;
		day.cost += cost; if (msg) day.msgs++;
		const model = modelKey(rawModel);
		if (model) {
			const per = ((day.models ??= {})[model] ??= { cost: 0, msgs: 0 });
			per.cost += cost; if (msg) per.msgs++;
		}
		prev = Math.max(prev, ts);
	}
	return days;
}

// Regex scan of JSONL lines (no JSON.parse): top-level timestamp comes first, cost objects are flat,
// and an escaped `\"model\":\"…\"` inside message text never matches (the quote is preceded by a backslash).
const TS = /"timestamp":"([^"]+)"/, COST = /"cost":\{[^{}]*"total":(-?[\d.eE+-]+)/, MODEL = /"model":"([^"]+)"/;
export function* textPoints(text: string): Generator<[number, number, boolean, string?]> {
	for (const line of text.split('\n')) {
		const ts = TS.exec(line);
		if (!ts) continue;
		const cost = COST.exec(line), model = MODEL.exec(line);
		yield [Date.parse(ts[1]!), cost ? Number(cost[1]) || 0 : 0, line.startsWith('{"type":"message"'), model ? modelKey(model[1]) : undefined];
	}
}
export function* entryPoints(entries: readonly any[]): Generator<[number, number, boolean, string?]> {
	for (const e of entries) {
		const usage = e?.message?.usage ?? e?.usage;
		yield [Date.parse(e?.timestamp), Number(usage?.cost?.total) || 0, e?.type === 'message', modelKey(e?.message?.model)];
	}
}

/** Session files under the sessions root (one level of per-project folders, plus the root itself). */
async function sessionFiles(root: string): Promise<string[]> {
	const out: string[] = [];
	const list = async (dir: string, depth: number) => {
		let entries;
		try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
		for (const e of entries) {
			if (e.isFile() && e.name.endsWith('.jsonl')) out.push(join(dir, e.name));
			else if (e.isDirectory() && depth > 0) await list(join(dir, e.name), depth - 1);
		}
	};
	await list(root, 1);
	return out;
}
export const sessionsRoot = (sessionDir: string) => /^--.*--$/.test(basename(sessionDir)) ? dirname(sessionDir) : sessionDir;

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
/** Incremental refresh: re-read only changed files, drop deleted ones. Yields between files. */
export async function refreshIndex(index: Index, root: string, options: { now?: number; onProgress?(done: number, total: number): void; signal?: AbortSignal } = {}) {
	const now = options.now ?? Date.now();
	const files = await sessionFiles(root);
	const seen = new Set<string>();
	let done = 0;
	for (const file of files) {
		if (options.signal?.aborted) return index;
		seen.add(file);
		try {
			const st = await fs.stat(file);
			const old = index.files[file];
			if (old && old.mtimeMs === st.mtimeMs && old.size === st.size) continue;
			if (!old && st.mtimeMs < now - HORIZON_DAYS * DAY) continue;
			index.files[file] = { mtimeMs: st.mtimeMs, size: st.size, days: accumulate(textPoints(await fs.readFile(file, 'utf8'))) };
		} catch { delete index.files[file]; }
		options.onProgress?.(++done, files.length);
		await tick();
	}
	for (const file of Object.keys(index.files)) if (!seen.has(file)) delete index.files[file];
	index.builtAt = now;
	return index;
}

export async function loadIndex(path: string): Promise<Index | undefined> {
	try {
		const data = JSON.parse(await fs.readFile(path, 'utf8'));
		return data?.version === INDEX_VERSION && data.files ? { ...emptyIndex(), ...data } : undefined;
	} catch { return undefined; }
}
export async function saveIndex(path: string, index: Index) {
	await fs.mkdir(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.tmp`;
	await fs.writeFile(tmp, JSON.stringify(index));
	await fs.rename(tmp, path);
}

/** Combine the index with the live current session (which replaces its own, possibly stale, index entry). */
export function aggregate(index: Index | undefined, cwd: string, live?: { file?: string; days: Record<string, DayStat> }): Data {
	const sessions: Data['sessions'] = {};
	const models: Data['models'] = {};
	const add = (days: Record<string, DayStat>) => {
		for (const [day, s] of Object.entries(days)) {
			const t = (sessions[day] ??= { sessions: 0, ms: 0, cost: 0 });
			t.sessions++; t.ms += s.ms; t.cost += s.cost;
			for (const [model, m] of Object.entries(s.models ?? {})) {
				const total = (models[model] ??= { cost: 0, msgs: 0 });
				total.cost += m.cost; total.msgs += m.msgs;
			}
		}
	};
	for (const [file, stat] of Object.entries(index?.files ?? {})) if (file !== live?.file) add(stat.days);
	if (live) add(live.days);
	return { sessions, commits: { ...(index?.commits[cwd]?.days ?? {}) }, models };
}

export function streaks(data: Data, now: number) {
	const active = (day: string) => (data.sessions[day]?.sessions ?? 0) > 0 || (data.commits[day] ?? 0) > 0;
	const step = (ms: number, n: number) => { const d = new Date(ms); d.setDate(d.getDate() + n); return d.getTime(); };
	let at = active(dayKey(now)) ? now : step(now, -1), current = 0;
	while (active(dayKey(at))) { current++; at = step(at, -1); }
	const days = [...new Set([...Object.keys(data.sessions), ...Object.keys(data.commits)])].filter(active).sort();
	let best = 0, run = 0, last = '';
	for (const day of days) {
		const [y, m, d] = day.split('-').map(Number);
		run = last && dayKey(step(new Date(y!, m! - 1, d!).getTime(), -1)) === last ? run + 1 : 1;
		best = Math.max(best, run); last = day;
	}
	return { current, best: Math.max(best, current) };
}

export const fmtDuration = (ms: number) => {
	const m = Math.round(ms / 60_000);
	return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${pad(m % 60)}m`;
};
const fmtCost = (n: number) => `$${n < 10 ? n.toFixed(2) : n < 1000 ? n.toFixed(1) : Math.round(n)}`;

export const METRICS = ['sessions', 'time', 'cost', 'commits'] as const;
export type Metric = (typeof METRICS)[number];
const metricValue = (data: Data, metric: Metric, day: string) => metric === 'commits' ? data.commits[day] ?? 0
	: metric === 'time' ? (data.sessions[day]?.ms ?? 0) : metric === 'cost' ? (data.sessions[day]?.cost ?? 0) : (data.sessions[day]?.sessions ?? 0);
const METRIC_LABEL: Record<Metric, string> = { sessions: 'Sessions', time: 'Active time', cost: 'Cost', commits: 'Commits · this repo' };

function levels(theme: Theme) {
	return cached(theme, 'pulse:levels', () => { const p = palette(theme); return p?.accent ? bands(p.borderMuted, p.accent, 4) : []; });
}
const WEEKDAYS = ['Mon', '', 'Wed', '', 'Fri', '', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** GitHub-style heatmap: 7 weekday rows (Mon first) plus a month row; newest week on the right. */
export function heatmap(theme: Theme, data: Data, metric: Metric, width: number, now: number): string[] {
	const weeks = Math.max(1, Math.min(53, Math.floor((width - 4) / 2)));
	const today = new Date(now); today.setHours(12, 0, 0, 0);
	const weekday = (today.getDay() + 6) % 7; // Mon = 0
	const start = new Date(today); start.setDate(today.getDate() - weekday - (weeks - 1) * 7);
	const dayAt = (w: number, d: number) => { const x = new Date(start); x.setDate(start.getDate() + w * 7 + d); return x; };
	const values: number[] = [];
	for (let w = 0; w < weeks; w++) for (let d = 0; d < 7; d++) { const x = dayAt(w, d); if (x <= today) values.push(metricValue(data, metric, dayKey(x.getTime()))); }
	const max = Math.max(0, ...values);
	const steps = levels(theme);
	const cell = (v: number) => {
		if (v <= 0) return theme.fg('dim', '·');
		const level = Math.min(3, Math.floor(v / max * 4 - 1e-9));
		return steps.length ? ink(steps[level]!, '■') : theme.fg('accent', '■');
	};
	let months = '    ', lastMonth = -1;
	for (let w = 0; w < weeks; w++) {
		const m = dayAt(w, 0).getMonth();
		if (m !== lastMonth && visibleWidth(months) <= 4 + w * 2) { months += ' '.repeat(Math.max(0, 4 + w * 2 - visibleWidth(months))) + MONTHS[m]; }
		lastMonth = m;
	}
	const rows = [theme.fg('muted', truncateToWidth(months, width))];
	for (let d = 0; d < 7; d++) {
		let row = theme.fg('muted', WEEKDAYS[d]!.padEnd(4));
		for (let w = 0; w < weeks; w++) { const x = dayAt(w, d); row += (x <= today ? cell(metricValue(data, metric, dayKey(x.getTime()))) : ' ') + ' '; }
		rows.push(row);
	}
	return rows;
}

export function sparkline(theme: Theme, values: number[]): string {
	const max = Math.max(0, ...values), steps = levels(theme);
	return values.map(v => {
		const i = max > 0 && v > 0 ? Math.max(1, Math.round(v / max * (GLYPH.bar.length - 1))) : 0;
		const glyph = v > 0 ? GLYPH.bar[i]! : theme.fg('dim', GLYPH.bar[0]!);
		return v > 0 && steps.length ? ink(steps[Math.min(3, Math.floor(i / 2))]!, glyph) : glyph;
	}).join('');
}

/** Last seven days as stepped bars of active time, newest last. */
export function week(theme: Theme, data: Data, now: number, width: number): string[] {
	const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(now); d.setDate(d.getDate() - 6 + i); return d; });
	const stats = days.map(d => data.sessions[dayKey(d.getTime())] ?? { sessions: 0, ms: 0, cost: 0 });
	const max = Math.max(1, ...stats.map(s => s.ms)), barWidth = Math.max(4, Math.min(40, width - 40));
	const steps = levels(theme);
	return [theme.bold(theme.fg('accent', 'Last 7 days')), ...days.map((d, i) => {
		const s = stats[i]!, n = Math.round(s.ms / max * barWidth);
		const bar = Array.from({ length: n }, (_, k) => steps.length ? ink(steps[Math.min(3, Math.floor(k * 4 / barWidth))]!, '█') : theme.fg('accent', '█')).join('');
		const name = d.toLocaleDateString('en-US', { weekday: 'short' });
		return `${theme.fg(i === 6 ? 'accent' : 'muted', name.padEnd(4))}${bar}${theme.fg('dim', GLYPH.shade[0]!.repeat(barWidth - n))} ${theme.fg('text', fmtDuration(s.ms).padStart(6))}${theme.fg('muted', ` · ${s.sessions} session${s.sessions === 1 ? '' : 's'} · ${fmtCost(s.cost)}`)}`;
	})];
}

export type PulseState = {
	metric: number;
	status: string;
	/** `m` expands the model section from the top 5 to every model with usage. */
	models?: boolean;
};

/** Entries kept in the collapsed model section; the rest rolls up into `Other`. */
export const MODEL_ROWS = 5;

const fitText = (text: string, size: number) => {
	const clipped = truncateToWidth(text, Math.max(0, size));
	return clipped + ' '.repeat(Math.max(0, size - visibleWidth(clipped)));
};

/**
 * Per-model cost for the whole indexed horizon: a header with the total, then cost bars ranked
 * highest first. `rows` bounds the whole section including the header — anything that does not fit
 * rolls into one `Other` row. Message counts sit next to the cost when the width allows.
 */
export function modelBars(theme: Theme, models: Data['models'], width: number, rows = MODEL_ROWS + 1): string[] {
	const ranked = Object.entries(models)
		.filter(([, s]) => s.cost > 0 || s.msgs > 0)
		.sort((a, b) => b[1].cost - a[1].cost || b[1].msgs - a[1].msgs || a[0].localeCompare(b[0]));
	const total = ranked.reduce((n, [, s]) => n + s.cost, 0);
	const head = `${theme.bold(theme.fg('accent', 'Models'))}${theme.fg('muted', ` · ${fmtCost(total)} · ${ranked.length} model${ranked.length === 1 ? '' : 's'}`)}`;
	if (!ranked.length) return [head, theme.fg('muted', 'no per-model usage indexed yet')];
	const room = Math.max(1, rows - 1);
	const kept = ranked.length <= room ? ranked : ranked.slice(0, Math.max(1, room - 1));
	const rest = ranked.slice(kept.length);
	const shown = kept.map(([name, s]) => ({ name, ...s }));
	if (rest.length) shown.push({
		name: `Other · ${rest.length}`,
		cost: rest.reduce((n, [, s]) => n + s.cost, 0),
		msgs: rest.reduce((n, [, s]) => n + s.msgs, 0),
	});
	const max = Math.max(...shown.map(r => r.cost), 0) || 1;
	const costW = width >= 48 ? 14 : 8;
	const nameW = Math.max(10, Math.min(28, Math.floor(width * 0.32)));
	const barW = Math.max(4, width - nameW - costW - 1);
	const steps = levels(theme);
	// Prefer the bare model id over a truncated `provider/id` when the column is narrow.
	const label = (name: string) => visibleWidth(name) <= nameW || !name.includes('/') ? name : name.slice(name.indexOf('/') + 1);
	return [head, ...shown.map(r => {
		const n = r.cost > 0 ? Math.max(1, Math.round(r.cost / max * barW)) : 0;
		// One band per row, by share of the biggest model: the top spender is brightest.
		const level = n ? Math.min(steps.length - 1, Math.max(0, Math.floor(r.cost / max * steps.length - 1e-9))) : 0;
		const bar = n ? (steps.length ? ink(steps[level]!, '█'.repeat(n)) : theme.fg('accent', '█'.repeat(n))) : '';
		const suffix = costW > 8 ? `${fmtCost(r.cost)} · ${r.msgs}` : fmtCost(r.cost);
		return theme.fg(r.cost > 0 ? 'text' : 'dim', fitText(label(r.name), nameW)) + ' ' + bar +
			theme.fg('dim', GLYPH.shade[0]!.repeat(barW - n)) + theme.fg(r.cost > 0 ? 'text' : 'dim', suffix.padStart(costW));
	})];
}

export function renderPulse(theme: Theme, data: Data, state: PulseState, width: number, rows: number, now: number, host?: any) {
	const c = panelChrome(theme, width, rows, host);
	const { inner, narrow, paint, frame } = c;
	const t = dayKey(now), today = data.sessions[t] ?? { sessions: 0, ms: 0, cost: 0 };
	const { current, best } = streaks(data, now);
	const head = narrow ? [c.border(true), frame(theme.bold(paint('Pulse', 'accent')))] : [c.border(true, 'Pulse')];
	const stat = (label: string, value: string) => `${paint(label, 'muted')} ${theme.bold(paint(value, 'text'))}`;
	const sep = paint('  ·  ', 'border');
	const todayParts = [stat('Today', fmtDuration(today.ms)), stat('sessions', String(today.sessions)), stat('cost', fmtCost(today.cost)), stat('commits', String(data.commits[t] ?? 0))];
	const streakParts = [`${paint(GLYPH.star, current ? 'warning' : 'dim')} ${stat('streak', `${current} day${current === 1 ? '' : 's'}`)}`, stat('best', String(best))];
	const oneRow = [...todayParts, ...streakParts].join(sep);
	const todayRows = visibleWidth(oneRow) <= inner ? [oneRow] : [todayParts.join(sep), streakParts.join(sep)];
	const metrics: Metric[] = narrow || inner < 100 ? [...METRICS] : ['sessions', 'time', 'cost'];
	const metric = metrics[state.metric % metrics.length]!;
	const pair = !narrow && inner >= 100;
	const half = pair ? Math.floor((inner - 3) / 2) : inner;
	const legend = (m: Metric) => `${theme.bold(paint(METRIC_LABEL[m], 'accent'))}${m !== 'commits' ? paint(' · Tab', 'muted') : ''}`;
	const leftMap = heatmap(theme, data, metric, half, now);
	let maps: string[];
	if (pair) {
		const right = heatmap(theme, data, 'commits', half, now);
		maps = [c.fit(legend(metric), half) + '   ' + legend('commits'), ...leftMap.map((l, i) => c.fit(l, half) + '   ' + right[i])];
	} else maps = [legend(metric), ...leftMap];
	const days = Math.max(7, Math.min(60, inner - 24));
	const costs = Array.from({ length: days }, (_, i) => data.sessions[dayKey(now - (days - 1 - i) * DAY)]?.cost ?? 0);
	const scale = levels(theme);
	const key = `${paint('less', 'muted')} ${theme.fg('dim', '·')} ${(scale.length ? scale : [0, 0, 0, 0]).map(i => scale.length ? ink(i, '■') : paint('■', 'accent')).join(' ')} ${paint('more', 'muted')}`;
	const body = [...todayRows, '', ...maps, key, '',
		`${paint(`Cost · ${days}d`.padEnd(12), 'muted')}${sparkline(theme, costs)} ${paint(fmtCost(costs.reduce((a, b) => a + b, 0)), 'text')}`];
	const room0 = c.height - head.length - 3;
	// Bottom sections: the 7-day bars on the left and per-model cost on the right when two columns fit
	// (`m` expands the model list to the column height); stacked, models first, on narrower terminals.
	const spare = room0 - body.length;
	if (pair && spare >= 5) {
		const rows = spare - 1, weekRows = week(theme, data, now, half);
		const bars = modelBars(theme, data.models, half, state.models ? rows : Math.min(MODEL_ROWS + 1, rows));
		const height = Math.min(rows, Math.max(weekRows.length, bars.length));
		body.push('', ...Array.from({ length: height }, (_, i) => c.fit(weekRows[i] ?? '', half) + '   ' + (bars[i] ?? '')));
	} else {
		// Narrow: models first, keeping room for the 7-day bars unless `m` expands the model list.
		const budget = spare - 1 - (state.models ? 0 : 8);
		if (budget >= 2) body.push('', ...modelBars(theme, data.models, inner, state.models ? Infinity : Math.min(MODEL_ROWS + 1, budget)));
		if (room0 - body.length >= 8) body.push(...(room0 - body.length >= 9 ? [''] : []), ...week(theme, data, now, inner));
	}
	const tail = [frame(paint(state.status, 'muted')), frame(paint(`Tab metric · m models · r refresh · Esc close`, 'muted')), c.border(false)];
	const room = Math.max(0, c.height - head.length - tail.length);
	const shown = body.slice(0, room);
	return c.finish([...head, ...shown.map(frame), ...Array.from({ length: room - shown.length }, () => frame('')), ...tail]);
}

async function gitCommits(pi: ExtensionAPI, cwd: string): Promise<Record<string, number> | undefined> {
	const email = await pi.exec('git', ['config', 'user.email'], { cwd, timeout: 3000 }).catch(() => undefined);
	const args = ['log', `--since=${HORIZON_DAYS} days ago`, '--format=%ad', '--date=format:%Y-%m-%d'];
	if (email?.code === 0 && email.stdout.trim()) args.push(`--author=${email.stdout.trim()}`);
	const r = await pi.exec('git', args, { cwd, timeout: 10_000 }).catch(() => undefined);
	if (!r || r.code !== 0) return undefined;
	const days: Record<string, number> = {};
	for (const day of r.stdout.split('\n').map(s => s.trim()).filter(Boolean)) days[day] = (days[day] ?? 0) + 1;
	return days;
}

export default function (pi: ExtensionAPI) {
	const indexPath = join(getAgentDir(), 'pulse-index.json');
	let index: Index | undefined, loading: Promise<void> | undefined, refreshing: Promise<void> | undefined;
	let progress = '', timer: ReturnType<typeof setTimeout> | undefined, abort: AbortController | undefined;
	let repaint: (() => void) | undefined;

	const ensureLoaded = () => loading ??= loadIndex(indexPath).then(i => { index ??= i; });
	const refresh = (ctx: ExtensionContext) => refreshing ??= (async () => {
		abort = new AbortController();
		try {
			await ensureLoaded();
			const next = structuredClone(index ?? emptyIndex());
			await refreshIndex(next, sessionsRoot(ctx.sessionManager.getSessionDir()), { signal: abort.signal,
				onProgress: (n, total) => { progress = `indexing ${n}/${total}`; repaint?.(); } });
			if (abort.signal.aborted) return;
			const commits = await gitCommits(pi, ctx.cwd);
			if (commits) next.commits[ctx.cwd] = { builtAt: Date.now(), days: commits };
			index = next;
			await saveIndex(indexPath, next);
		} catch { /* best effort: keep the previous index */ }
		finally { progress = ''; refreshing = undefined; repaint?.(); }
	})();

	pi.on('session_start', async (_event, ctx) => {
		// Background only: wait a little so startup and first input are never contended.
		timer = setTimeout(() => {
			void ensureLoaded().then(() => { if (!index || Date.now() - index.builtAt > STALE_MS) void refresh(ctx); });
		}, 5000);
		(timer as { unref?(): void }).unref?.();
	});
	pi.on('session_shutdown', async () => { if (timer) clearTimeout(timer); abort?.abort(); });

	pi.registerCommand('pulse', {
		description: 'Activity pulse: heatmaps, today, streak, cost and per-model cost',
		handler: async (_args, ctx) => {
			if (ctx.mode !== 'tui') return ctx.ui.notify('/pulse needs the TUI', 'warning');
			void ensureLoaded().then(() => { if (!index) void refresh(ctx); repaint?.(); });
			const liveFile = ctx.sessionManager.getSessionFile();
			const state: PulseState = { metric: 0, status: '' };
			let host: any, memo: { index: Index | undefined; entries: number; data: Data } | undefined;
			const status = () => progress || (index ? `${Object.keys(index.files).length} sessions indexed · updated ${new Date(index.builtAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`
				: refreshing ? 'building index…' : 'no index yet · r to build');
			await ctx.ui.custom<void>((tui, theme, keys, done) => {
				host = tui;
				repaint = () => tui.requestRender();
				return panelScreen({
					render: (width: number) => {
						state.status = status();
						const entries = ctx.sessionManager.getEntries();
						if (!memo || memo.index !== index || memo.entries !== entries.length) {
							const live = { file: liveFile, days: accumulate(entryPoints(entries)) };
							memo = { index, entries: entries.length, data: aggregate(index, ctx.cwd, live) };
						}
						return renderPulse(theme, memo.data, state, width, tui.terminal.rows, Date.now(), tui);
					},
					handleInput(data: string) {
						const key = panelKey(data, keys);
						if (key === 'cancel' || data === 'q') { repaint = undefined; return panelDismiss(done); }
						if (key === 'focus' || matchesKey(data, 'tab')) state.metric++;
						else if (data === 'm') state.models = !state.models;
						else if (data === 'r') void refresh(ctx);
						else return;
						tui.requestRender();
					},
					invalidate() {},
				}, () => host);
			}, panelOverlay(() => host));
			repaint = undefined;
		},
	});
}
