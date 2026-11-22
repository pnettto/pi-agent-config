/**
 * Splash: replaces the startup header (public `ctx.ui.setHeader`) with a block-letter logo
 * and a small card: project, branch, model, VM, last session and quick keys. Details load
 * asynchronously after the first frame; any key dismisses the splash (the key still goes
 * through to the editor). Shown on startup and /new only.
 */

import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import type { ExtensionAPI, ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import { borderBands, cached, ink } from './shared/ornament';
import { splashKeys } from './which-key';

// "ANSI Shadow" style letters: █ is painted in stepped bands, the box-drawing shadow stays dim.
export const LOGO = [
	'██████╗ ██╗',
	'██╔══██╗██║',
	'██████╔╝██║',
	'██╔═══╝ ██║',
	'██║     ██║',
	'╚═╝     ╚═╝',
];
const LOGO_WIDTH = Math.max(...LOGO.map(l => Array.from(l).length));

export type SplashInfo = {
	project: string; branch?: string; model?: string; vm?: string;
	last?: { title: string; ago: string } | null; keys: [string, string][];
};

function logo(theme: Theme) {
	return cached(theme, 'splash:logo', () => {
		const steps = borderBands(theme);
		return LOGO.map((line, row) => line.replace(/█+|[^█]+/g, run => run[0] === '█'
			? (steps.length ? ink(steps[Math.min(steps.length - 1, row)]!, run) : theme.fg('accent', run))
			: theme.fg('dim', run)));
	});
}

export function renderSplash(theme: Theme, info: SplashInfo, width: number): string[] {
	const loading = theme.fg('dim', '…');
	const label = (text: string) => theme.fg('muted', text.padEnd(8));
	const card = [
		`${theme.bold(theme.fg('accent', info.project))}${info.branch ? theme.fg('muted', `  ⎇ ${info.branch}`) : info.branch === undefined ? ` ${loading}` : ''}`,
		`${label('model')}${info.model ? theme.fg('text', info.model) : loading}`,
		`${label('runs in')}${info.vm ? theme.fg('text', info.vm) : loading}`,
		`${label('last')}${info.last === undefined ? loading : info.last ? `${theme.fg('text', info.last.title)}${theme.fg('dim', ` · ${info.last.ago}`)}` : theme.fg('dim', 'no earlier session here')}`,
		'',
		info.keys.map(([k, what]) => `${theme.fg('accent', k)} ${theme.fg('muted', what)}`).join(theme.fg('dim', '  ')),
	];
	const art = logo(theme);
	const side = width >= LOGO_WIDTH + 4 + 36;
	const lines = side
		? art.map((l, i) => ` ${l}    ${card[i] ?? ''}`)
		: [...(width >= LOGO_WIDTH + 2 ? art.map(l => ` ${l}`) : []), '', ...card.map(l => ` ${l}`)];
	return ['', ...lines, ''].map(l => truncateToWidth(l, width));
}

export const ago = (ms: number, now = Date.now()) => {
	const m = Math.max(0, Math.round((now - ms) / 60_000));
	return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 48 * 60 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

/** Newest other session in this project's session folder: title from its name or first prompt (reads ≤ 64 KB). */
export async function lastSession(dir: string, current?: string, now = Date.now()): Promise<{ title: string; ago: string } | null> {
	let names: string[];
	try { names = (await fs.readdir(dir)).filter(n => n.endsWith('.jsonl') && join(dir, n) !== current).sort().reverse(); } catch { return null; }
	for (const name of names.slice(0, 5)) {
		const file = join(dir, name);
		try {
			const st = await fs.stat(file);
			const handle = await fs.open(file, 'r');
			let text = '';
			try { const buf = Buffer.alloc(Math.min(65536, st.size)); await handle.read(buf, 0, buf.length, 0); text = buf.toString('utf8'); }
			finally { await handle.close(); }
			let title = '';
			for (const line of text.split('\n')) {
				if (line.includes('"type":"session_info"')) { try { title = JSON.parse(line).name || title; } catch {} }
				else if (!title && line.includes('"role":"user"')) {
					try {
						const c = JSON.parse(line).message?.content;
						title = typeof c === 'string' ? c : (c ?? []).find((b: any) => b?.type === 'text')?.text ?? '';
					} catch {}
				}
			}
			title = title.replace(/\s+/g, ' ').trim();
			if (title) return { title: truncateToWidth(title, 60, '…'), ago: ago(st.mtimeMs, now) };
		} catch { /* unreadable: try the next one */ }
	}
	return null;
}

const vmLabel = () => {
	const off = ['1', 'true', 'yes'].includes((process.env.PI_NO_GONDOLIN ?? '').toLowerCase())
		|| ['--no-vm', '--no-gondolin'].some(f => process.argv.includes(f));
	return off ? 'host (no VM)' : 'Gondolin VM';
};
const modelLabel = (ctx: ExtensionContext, level?: string) => ctx.model ? `${ctx.model.provider}/${ctx.model.id}${level && level !== 'off' ? ` · ${level}` : ''}` : 'no model';
// Raw input that is not a key press: SGR mouse reports and focus in/out.
const notAKey = (data: string) => /^\x1b\[<[\d;]+[mM]$/.test(data) || data === '\x1b[I' || data === '\x1b[O';

export default function (pi: ExtensionAPI) {
	let dismiss: (() => void) | undefined, current: { info: SplashInfo; render(): void } | undefined;
	const updateModel = async (_event: unknown, ctx: ExtensionContext) => {
		if (!current) return;
		current.info.model = modelLabel(ctx, pi.getThinkingLevel?.()); current.render();
	};

	pi.on('session_start', async (event, ctx) => {
		if (ctx.mode !== 'tui' || (event.reason !== 'startup' && event.reason !== 'new')) return;
		const commands = pi.getCommands().filter(c => c.source === 'extension').map(c => c.name);
		const info: SplashInfo = { project: basename(ctx.cwd), model: modelLabel(ctx, pi.getThinkingLevel?.()), vm: vmLabel(), keys: splashKeys(commands) };
		let dismissed = false, render: (() => void) | undefined, unsubscribe: (() => void) | undefined;
		dismiss = () => { if (dismissed) return; dismissed = true; current = undefined; unsubscribe?.(); render?.(); };
		unsubscribe = ctx.ui.onTerminalInput(data => { if (!notAKey(data)) dismiss?.(); return undefined; });
		ctx.ui.setHeader((tui, theme) => {
			render = () => tui.requestRender();
			let key = '', lines: string[] = [];
			return {
				render(width: number) {
					if (dismissed) return [];
					const next = `${width}:${JSON.stringify(info)}`;
					if (next !== key) { key = next; lines = renderSplash(theme, info, width); }
					return lines;
				},
				invalidate() { key = ''; },
				dispose() { unsubscribe?.(); render = undefined; },
			};
		});
		// Async details: never block startup.
		void pi.exec('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ctx.cwd, timeout: 3000 })
			.then(r => { info.branch = r.code === 0 ? r.stdout.trim() : ''; }, () => { info.branch = ''; })
			.finally(() => render?.());
		void lastSession(ctx.sessionManager.getSessionDir(), ctx.sessionManager.getSessionFile())
			.then(last => { info.last = last; }, () => { info.last = null; })
			.finally(() => render?.());
		current = { info, render: () => render?.() };
	});
	pi.on('model_select', updateModel);
	pi.on('thinking_level_select', updateModel);
	pi.on('agent_start', async () => dismiss?.());
	pi.on('session_shutdown', async () => { dismiss?.(); dismiss = undefined; current = undefined; });
}
