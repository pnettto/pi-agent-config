import { join } from 'node:path';
import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { panelConfirm, panelSelect, panelView } from '../shared/dialogs.ts';
import { fixPrompt, findingLabel, limitsFromEnv, rank, readable, safe, stale, Store, summary, validateResult } from './core.mjs';
import { executeLocal, hostSession, registerRuntime, requestRuntime, unsandboxed } from './runtime.mjs';

const HELP = '/audit [changed | show | fix | cancel | help] — local Lizard hotspots; only fix starts AI work';
const MANUAL = [
  '/audit — scan supported project files; save a private report.',
  '/audit changed — scan whole files changed from HEAD, plus untracked files (Git only).',
  '/audit show — view the latest report, its age and freshness.',
  '/audit fix — choose one hotspot for a guided AI refactor.',
  '/audit cancel — stop an active scan; Esc also cancels ordinary TUI scans.',
  '/audit help — show this manual.',
  'Scans/show make no AI calls or source edits. Hotspots are not proven bugs.',
].join('\n');

export default function audit(pi: ExtensionAPI) {
  const store = new Store(join(getAgentDir(), 'audit-reports'));
  let active: AbortController | undefined;
  let workflowBusy = false;
  let pending: { report: any; finding: any; cwd: string } | undefined;
  // Only an explicit double opt-out permits unsandboxed local analysis.
  if (hostSession() && unsandboxed()) registerRuntime(pi, 'host', (request: any, signal: AbortSignal) => executeLocal(pi, request, signal));

  const runtime = (cwd: string, operation: string, scope: string, signal?: AbortSignal, paths?: string[]) =>
    requestRuntime(pi, { cwd, operation, scope, limits: limitsFromEnv(), ...(paths ? { paths } : {}) }, signal) as Promise<any>;

  async function scan(ctx: ExtensionCommandContext, scope: string, signal: AbortSignal) {
    const identity = await runtime(ctx.cwd, 'identity', scope, signal);
    const unlock = await store.lock(identity.root);
    try {
      const report = validateResult(await runtime(ctx.cwd, 'scan', scope, signal));
      signal.throwIfAborted();
      report.timestamp = new Date().toISOString();
      if (scope === 'changed' && report.counts.eligible === 0 && report.status === 'complete') {
        ctx.ui.notify(`Audit changed: no eligible changed files${report.unborn ? ' (no HEAD yet)' : ''} · ${report.counts.unsupported} unsupported · ${report.counts.excluded} excluded. Previous report retained.`, 'info');
        return null;
      }
      const path = await store.save(report);
      ctx.ui.notify(`${summary(report)}\nPrivate report: ${safe(path, 1000)}`, report.status === 'complete' ? 'info' : 'warning');
      return report;
    } finally { await unlock(); }
  }

  async function latest(ctx: ExtensionCommandContext, signal: AbortSignal) {
    const identity = await runtime(ctx.cwd, 'identity', 'full', signal);
    return store.load(identity.root);
  }

  async function fix(ctx: ExtensionCommandContext, signal: AbortSignal) {
    let report = await latest(ctx, signal);
    if (!report) {
      if (!await panelConfirm(ctx, 'No audit report', 'Run a project audit first? This does not start AI work.', { signal })) return;
      report = await scan(ctx, 'full', signal);
    }
    for (let attempt = 0; report && attempt < 3; attempt++) {
      if (report.status !== 'complete') throw new Error('Incomplete audit; resolve skipped/error cases before fixing');
      const snapshot = validateResult(await runtime(ctx.cwd, 'snapshot', report.scope, signal));
      if (stale(report, snapshot)) {
        ctx.ui.notify(`Audit ${report.scope} results are stale; refreshing before selection.`, 'info');
        report = await scan(ctx, report.scope, signal);
        continue;
      }
      const findings = rank(report.functions).slice(0, 10);
      if (!findings.length) { ctx.ui.notify(`Audit ${report.scope}: no hotspots available to fix.`, 'info'); return; }
      const labels = findings.map((f: any, i: number) => `${i + 1}. ${findingLabel(f)}`);
      const picked = await panelSelect(ctx, `Audit fix · ${report.scope}\nChoose ONE finding. Escape cancels without AI work or edits.`, labels, { signal });
      if (!picked || signal.aborted) return;
      const finding = findings[labels.indexOf(picked)];
      if (!finding) return;
      const recheck = validateResult(await runtime(ctx.cwd, 'snapshot', report.scope, signal));
      if (stale(report, recheck)) {
        ctx.ui.notify('Sources changed during selection; refreshing. Select again from current results.', 'warning');
        report = await scan(ctx, report.scope, signal);
        continue;
      }
      if (!ctx.isIdle() || ctx.hasPendingMessages()) throw new Error('Agent became busy; run /audit fix again when idle');
      signal.throwIfAborted();
      pending = { report, finding, cwd: ctx.cwd };
      try { pi.sendUserMessage(fixPrompt(report, finding)); }
      catch (error) { pending = undefined; throw error; }
      return;
    }
    if (report) ctx.ui.notify('Sources are changing; audit fix stopped. Retry when the working tree is stable.', 'warning');
  }

  pi.registerCommand('audit', {
    description: HELP,
    getArgumentCompletions: (prefix: string) => {
      const matches = ['changed', 'show', 'fix', 'cancel', 'help'].filter(s => s.startsWith(prefix)).map(value => ({ value, label: value }));
      return matches.length ? matches : null;
    },
    handler: async (args, ctx) => {
      const command = args.trim();
      if (command === 'cancel') { active?.abort(); ctx.ui.notify(active ? 'Audit cancellation requested.' : 'No audit is running.', 'info'); return; }
      if (!['', 'changed', 'show', 'fix', 'help'].includes(command)) { ctx.ui.notify(HELP, 'warning'); return; }
      if (command === 'help') { ctx.ui.notify(MANUAL, 'info'); return; }
      if (!ctx.hasUI) return; // No blind fixing/scan in print or JSON mode.
      if (workflowBusy || pending || !ctx.isIdle() || ctx.hasPendingMessages()) { ctx.ui.notify('Audit: wait until the current workflow is idle.', 'warning'); return; }
      workflowBusy = true;
      const controller = new AbortController();
      active = controller;
      const offInput = ctx.mode === 'tui' ? ctx.ui.onTerminalInput(data => {
        if (data === '\u001b') { controller.abort(); return { consume: true }; }
        return undefined;
      }) : undefined;
      ctx.ui.setStatus('audit', 'Audit: working · Esc cancels');
      try {
        if (command === 'show') {
          const report = await latest(ctx, controller.signal);
          if (!report) { ctx.ui.notify('No audit report for this project. Run /audit or /audit changed.', 'info'); return; }
          let freshness = 'UNKNOWN';
          try {
            const snapshot = validateResult(await runtime(ctx.cwd, 'snapshot', report.scope, controller.signal));
            freshness = stale(report, snapshot) ? 'STALE — rerun the same scope before acting' : 'current source fingerprints match';
          } catch (error) { freshness = `UNKNOWN — ${safe((error as Error).message)}`; }
          controller.signal.throwIfAborted();
          // Shared view is display-only, never a message/model-context injection.
          offInput?.();
          await panelView(ctx, 'Audit report', readable(report, freshness));
        } else if (command === 'fix') {
          offInput?.(); // Selection handles Escape itself; /audit cancel still aborts work.
          await fix(ctx, controller.signal);
        } else await scan(ctx, command === 'changed' ? 'changed' : 'full', controller.signal);
      } catch (error) {
        ctx.ui.notify(controller.signal.aborted ? 'Audit cancelled; previous completed report retained.' : `Audit: ${safe((error as Error).message, 1200)}`, 'warning');
      } finally {
        offInput?.();
        ctx.ui.setStatus('audit', undefined);
        if (active === controller) active = undefined;
        workflowBusy = false;
      }
    },
  });

  // One non-AI verification, never an automatic fix loop or an automatic model turn.
  pi.on('agent_settled', async (event, ctx) => {
    const task = pending;
    pending = undefined;
    if (!task) return;
    if (event.aborted) { ctx.ui.notify('Audit fix aborted; post-refactor metrics not verified.', 'warning'); return; }
    const controller = new AbortController();
    active = controller;
    workflowBusy = true;
    try {
      const result = validateResult(await runtime(task.cwd, 'scan', 'files', controller.signal, [task.finding.path]));
      if (result.status !== 'complete' || !Object.hasOwn(result.fingerprints, task.finding.path)) throw new Error('affected file was skipped or is unavailable');
      const matches = result.functions.filter((f: any) => f.path === task.finding.path && f.name === task.finding.name);
      const after = matches.length === 1 ? matches[0] : undefined;
      const before = task.finding;
      const metrics = after ? `complexity ${before.complexity} -> ${after.complexity} · lines ${before.nloc} -> ${after.nloc} · parameters ${before.parameters} -> ${after.parameters}` : 'Original function renamed/split/ambiguous; no direct metric comparison.';
      ctx.ui.notify(`Audit verification: ${safe(before.path)}\n${metrics}\nFile hotspots: ${rank(task.report.functions.filter((f: any) => f.path === before.path)).length} -> ${rank(result.functions).length}. Tests: not run by verifier; see agent results. Review behavior preservation. No next finding started.`, 'info');
    } catch (error) { ctx.ui.notify(`Audit post-refactor verification not completed: ${safe((error as Error).message)}. Tests/correctness are not implied.`, 'warning'); }
    finally { if (active === controller) active = undefined; workflowBusy = false; }
  });
  pi.on('session_shutdown', () => { active?.abort(); pending = undefined; });
}
