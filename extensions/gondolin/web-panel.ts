import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { wrapTextWithAnsi } from '@earendil-works/pi-tui';
import { createBrowserPanel, panelChrome, panelOverlay, panelPage, panelScreen } from '../shared/panel';
import type { AppCheck, GondolinApps } from './apps';

export async function showWebPanel(pi: ExtensionAPI, ctx: ExtensionContext, getApps: () => GondolinApps | undefined) {
 let host: Parameters<typeof createBrowserPanel>[0] | undefined;
 let records: AppCheck[] = [], message = 'Loading…', busy = false, disposed = false;
 const controller = new AbortController();
 await ctx.ui.custom<void>((tui, theme, keys, done) => {
  host = tui;
  // Inline confirmation owns this overlay's input. ctx.ui.confirm would appear
  // underneath the full-screen overlay and wait forever for inaccessible input.
  let prompt: { port: number } | undefined;
  const dismissPrompt = () => { prompt = undefined; tui.requestRender(); };
  const run = (work: () => Promise<unknown>, progress = 'Checking…') => {
   if (busy || disposed) return;
   busy = true; message = progress; tui.requestRender();
   void work().then(async () => {
    if (disposed) return;
    const apps = getApps();
    records = apps ? (await apps.check(controller.signal)).apps : [];
    message = apps ? records.length ? `${records.filter(app => app.exposed).length} exposed · ${records.length} known` : 'No known apps · use /web expose <port>' : 'Gondolin is not running';
    if (!disposed) ctx.ui.setStatus('gondolin-app', apps?.footerStatus());
   }).catch(async error => {
     if (disposed) return;
     try { const apps = getApps(); records = apps ? (await apps.check(controller.signal)).apps : []; } catch {}
     if (!disposed) { message = error instanceof Error ? error.message : String(error); ctx.ui.setStatus('gondolin-app', getApps()?.footerStatus()); }
    })
    .finally(() => { busy = false; if (!disposed) tui.requestRender(); });
  };
  const panel = createBrowserPanel(tui, theme, keys, done, {
   title: 'Web apps', group: 'Known apps', items: () => records,
   label: app => `${app.ready ? '●' : '○'} Guest ${app.guestPort}${app.stopped ? ' · stopped' : !app.exposed ? ' · closed' : ''}`,
   searchText: app => `${app.guestPort} ${app.url} ${app.vmId}`,
   detailTitle: app => `Guest ${app.guestPort}`,
   facts: app => `${app.stopped ? 'Stopped' : !app.exposed ? 'Closed' : app.ready ? 'Ready' : 'Unreachable or unhealthy'} · ${app.vmId}`,
   details: app => [theme.bold('Browser URL'), app.url!, '', `Guest port: ${app.guestPort}`,
    `Guest HTTP: ${app.guestStatus ?? 'unreachable'}`, `Host HTTP: ${app.hostStatus ?? 'unreachable'}`,
    `Checked: ${app.checkedAt}`, '', 'Closing access does not stop the server.',
    'e re-exposes this port; /web expose <port> exposes another running app.',
    'x stops the guest listener process(es), after confirmation.',
    'Restart a killed server before exposing it again.'],
   status: () => message, help: 'o open · e expose · r refresh · c close · a all · x kill',
   itemAction: (data, app) => {
    if (data === 'c') { run(async () => getApps()?.close(app.guestPort)); return true; }
    if (data === 'e') { run(async () => getApps()?.expose(app.guestPort!, undefined, 15000, controller.signal)); return true; }
    if (data === 'x') {
     if (!busy && !disposed) { prompt = { port: app.guestPort! }; tui.requestRender(); }
     return true;
    }
    if (data === 'o') {
     run(async () => {
      const checked = await getApps()?.check(controller.signal, app.guestPort!);
      if (!checked?.exposed) throw new Error('Browser access is closed; press e to re-expose the running server.');
      if (!checked.ready || !checked.url) throw new Error('App is not ready; inspect its log.');
      const result = await pi.exec(process.platform === 'darwin' ? 'open' : 'xdg-open', [checked.url], { signal: controller.signal });
      if (result.code !== 0) throw new Error(`Could not open browser: ${checked.url}`);
     }); return true;
    }
    return false;
   },
   action: data => {
    if (data === 'r') { run(async () => {}); return false; }
    if (data === 'a') { run(async () => getApps()?.closeAll()); return true; }
    return false;
   },
  });
  run(async () => {});
  return panelScreen({
   get focused() { return panel.focused; },
   set focused(value: boolean) { panel.focused = value; },
   capturesViewportInput: true,
   invalidate() { panel.invalidate(); },
   handleInput(data: string) {
    if (!prompt) { panel.handleInput(data); return; }
    if (keys.matches(data, 'tui.select.cancel') || data === 'n') {
     dismissPrompt(); return;
    }
    // Require an explicit yes; Enter is deliberately not a destructive default.
    if (data === 'y') {
     const port = prompt.port;
     dismissPrompt();
     run(async () => getApps()?.kill(port, controller.signal), `Stopping guest server on port ${port}…`);
    }
    tui.requestRender();
   },
   render(width: number) {
    if (!prompt) return panel.render(width);
    const chrome = panelChrome(theme, width, tui.terminal.rows, tui);
    const body = [
     `Stop the guest listener process(es) on port ${prompt.port}?`, '',
     'TERM is sent first, then KILL if needed. Unsaved server state may be lost.',
     'Other ports served by the same process will also stop.', '',
     'The server is not stopped until you press y.',
    ].flatMap(line => line ? wrapTextWithAnsi(line, Math.max(1, chrome.inner)) : ['']);
    return panelPage(chrome, 'Confirm guest kill', body, {
     bottom: [theme.fg('warning', 'y kill · n / Esc cancel')],
    }).lines;
   },
   dispose() { disposed = true; prompt = undefined; controller.abort(); },
  }, () => host);
 }, panelOverlay(() => host));
}
