import http from "node:http";
import { KILL_APP_SCRIPT } from "./kill.ts";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import type { IngressAccess, IngressAllowInfo, VM } from "@earendil-works/gondolin";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const APP_GUIDANCE = "When the user asks you to run a web app for browser access, start it inside Gondolin using bash, keep it running across tool calls (for example, nohup setsid with stdin from /dev/null and stdout/stderr redirected to a VM-local log), determine its actual guest HTTP port from its logs, then use gondolin_app action=expose. Report only the verified host URL returned by gondolin_app, not guest localhost. If startup or exposure fails, inspect the app log and report the failure. Do not expose unrelated listening services or run the app on the host. Multiple apps can be exposed per VM; Gondolin allocates a distinct host-local URL automatically for each guest port, with no manual host-port coordination. Separate sessions can reuse identical guest ports. Use gondolin_app action=check to recheck access (guestPort selects one app; omitted checks all), action=status to list known apps (including closed apps), and action=close with guestPort to remove one app's access or all=true to close all (this does not stop the servers). Use action=kill with guestPort only when asked to stop the guest server, not merely close access. /web and /web list open the app management panel with expose, close and confirmed kill controls.";

type AppVM = Pick<VM, "id" | "exec" | "setIngressRoutes" | "enableIngress">;
export type AppStatus = { vmId: string; exposed: boolean; guestPort?: number; url?: string; stopped?: boolean };
export type AppCheck = AppStatus & { ready: boolean; guestStatus?: number; hostStatus?: number; checkedAt: string };
export type AppInventory = AppStatus & { apps: AppStatus[] };
type Entry = { access: IngressAccess; active: boolean; checkPath: string; stopped?: boolean };

function validatePath(value: string): void {
	if (!value.startsWith("/") || value.startsWith("//") || /[\\\r\n#]/.test(value) || value.length > 2048) {
		throw new Error("checkPath must be a local HTTP path starting with / (no hostname, fragment or backslash).");
	}
}
function validatePort(port: number): void {
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("guestPort must be an integer between 1 and 65535.");
}
function successful(status: number | undefined): boolean {
	return status !== undefined && status >= 200 && status < 400;
}

// Fixed loopback target, no redirects, no body buffering or host credentials.
export function probeHost(port: number, checkPath: string, signal: AbortSignal): Promise<number> {
	return new Promise((resolve, reject) => {
		const request = http.get({ hostname: "127.0.0.1", port, path: checkPath, agent: false, signal }, (response) => {
			resolve(response.statusCode ?? 0);
			response.destroy();
		});
		request.on("error", reject);
	});
}

// Extra listeners forward only to the SDK's fixed HTTP/WebSocket gateway, not
// arbitrary guest TCP services. Preserve HTTP bytes (including Host/Origin) so
// the SDK parses, validates and routes both normal requests and upgrades.
async function appListener(gatewayPort: number): Promise<IngressAccess> {
	const sockets = new Set<net.Socket>();
	const server = net.createServer((client) => {
		const upstream = net.connect(gatewayPort, "127.0.0.1");
		for (const socket of [client, upstream]) {
			sockets.add(socket);
			socket.on("close", () => sockets.delete(socket));
			socket.on("error", () => { client.destroy(); upstream.destroy(); });
		}
		client.on("close", () => upstream.destroy());
		upstream.on("close", () => client.destroy());
		client.pipe(upstream).pipe(client);
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => { server.removeListener("error", reject); resolve(); });
	});
	const port = (server.address() as net.AddressInfo).port;
	let closed = false;
	return { host: "127.0.0.1", port, url: `http://127.0.0.1:${port}`,
		close: () => {
			if (closed) return Promise.resolve();
			closed = true;
			return new Promise<void>((resolve, reject) => {
				server.close(error => error ? reject(error) : resolve());
				for (const socket of sockets) socket.destroy();
			});
		},
	};
}

const WEB_HELP = [
	"/web or /web list — manage known apps in the current session; check readiness",
	"/web help — show these commands",
	"/web expose <port> — expose an already-running Gondolin server (example: /web expose 3000)",
	"/web close <port> — remove one app's browser access; keep its server running",
	"/web close all — remove all browser access; bare close works with a single exposed app",
	"/web kill <port> — stop the guest listener process(es), including closed apps",
	"Panel: e expose selected, n expose another port, c close, a close all, x kill (confirmed)",
	"",
	"Each guest port gets an automatically allocated host-local URL. Host servers and other sessions are not listed.",
	"Use /gondolin for VM status and /web-search for search controls.",
].join("\n");

/** Register browser-app controls separately from VM status and web search. */
export function registerWebCommand(pi: ExtensionAPI, getApps: () => GondolinApps | undefined): void {
	pi.registerCommand("web", {
		description: "Manage Gondolin web apps: list | help | expose <port> | close <port|all> | kill <port>",
		getArgumentCompletions: (prefix) => ["list", "help", "expose", "close", "close all", "kill",
			...(getApps()?.status().apps.flatMap(app => [`expose ${app.guestPort}`, `kill ${app.guestPort}`, ...(app.exposed ? [`close ${app.guestPort}`] : [])]) ?? [])]
			.filter(value => value.startsWith(prefix)).map(value => ({ value, label: value })),
		handler: async (args, ctx) => {
			const parts = args.trim().split(/\s+/);
			if (parts[0] === "help" && parts.length === 1) { ctx.ui.notify(WEB_HELP, "info"); return; }
			const listing = !args.trim() || (parts[0] === "list" && parts.length === 1);
			const closing = parts[0] === "close" && (parts.length === 1 || (parts.length === 2 && (parts[1] === "all" || /^\d+$/.test(parts[1]))));
			const exposing = parts[0] === "expose" && parts.length === 2 && /^\d+$/.test(parts[1]);
			const killing = parts[0] === "kill" && parts.length === 2 && /^\d+$/.test(parts[1]);
			if (!listing && !closing && !exposing && !killing) {
				ctx.ui.notify("Usage: /web [list | help | expose <port> | close <port|all> | kill <port>]", "warning"); return;
			}
			try {
				const apps = getApps();
				if (!apps) {
					if (listing && ctx.mode === "tui" && ctx.hasUI) {
						const { showWebPanel } = await import("./web-panel.ts");
						await showWebPanel(pi, ctx, getApps);
					} else ctx.ui.notify("Gondolin is not running. /web manages guest apps only, not host servers. Use /web help for commands.", "warning");
					return;
				}
				if (listing) {
					if (ctx.mode === "tui" && ctx.hasUI) {
						const { showWebPanel } = await import("./web-panel.ts");
						await showWebPanel(pi, ctx, getApps);
						return;
					}
					const result = await apps.check(ctx.signal);
					ctx.ui.setStatus("gondolin-app", apps.footerStatus());
					ctx.ui.notify(result.apps.length ? ["Web apps — current session", ...result.apps.flatMap(app => [
						`VM: ${app.vmId}`, `Guest port: ${app.guestPort}`, `Browser URL: ${app.url}`,
						`Readiness: ${app.stopped ? "stopped" : !app.exposed ? "closed (server still running or unchecked)" : app.ready ? "ready" : "unreachable or unhealthy"}`, "",
					])].join("\n") : "No known web apps in the current session.", result.apps.length && !result.ready ? "warning" : "info");
					return;
				}
				const result = killing ? await apps.kill(Number(parts[1]), ctx.signal) : closing
					? parts[1] === "all" ? await apps.closeAll() : await apps.close(parts[1] ? Number(parts[1]) : undefined)
					: await apps.expose(Number(parts[1]), undefined, 15000, ctx.signal);
				ctx.ui.setStatus("gondolin-app", apps.footerStatus());
				ctx.ui.notify(killing ? `Guest server on port ${parts[1]} stopped. Browser access closed.` : closing ? "Browser access closed. The server is still running." : `Web app exposed: ${result.url} (guest port ${result.guestPort})`, "info");
			} catch (error) {
				ctx.ui.setStatus("gondolin-app", getApps()?.footerStatus());
				ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
			}
		},
	});
}

/** Session-owned app URLs; sockets are opened only on intentional exposure. */
export class GondolinApps {
	private access?: IngressAccess;
	private routePort?: number;
	private entries = new Map<number, Entry>();
	// Listener ownership outlives inventory entries removed by successful kills.
	private accesses = new Map<number, IngressAccess>();
	private queue: Promise<unknown> = Promise.resolve();
	private shutdownController = new AbortController();
	private vm: AppVM;
	constructor(vm: AppVM) { this.vm = vm; }

	status(): AppInventory;
	status(port: number): AppStatus;
	status(port?: number): AppInventory | AppStatus {
		if (port !== undefined) {
			validatePort(port);
			const entry = this.entries.get(port);
			return { vmId: this.vm.id, exposed: entry?.active ?? false,
				guestPort: port, ...(entry ? { url: entry.access.url, stopped: entry.stopped ?? false } : {}) };
		}
		const apps = [...this.entries].map(([port]) => this.status(port));
		const active = apps.filter(app => app.exposed);
		return { vmId: this.vm.id, exposed: active.length > 0, apps,
			...(active.length === 1 ? { guestPort: active[0].guestPort, url: active[0].url } : {}) };
	}

	footerStatus(): string | undefined {
		const apps = this.status().apps.filter(app => app.exposed);
		return apps.length > 1 ? `${apps.length} web apps · /web` : apps[0]?.url;
	}

	private serialize<T>(work: () => Promise<T>): Promise<T> {
		const result = this.queue.then(() => { this.shutdownController.signal.throwIfAborted(); return work(); });
		this.queue = result.catch(() => undefined);
		return result;
	}
	private signal(signal?: AbortSignal, timeoutMs = 2000): AbortSignal {
		return AbortSignal.any([this.shutdownController.signal, AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
	}
	private syncRoutes(): void {
		this.vm.setIngressRoutes(this.status().exposed ? [{ prefix: "/", port: this.routePort!, stripPrefix: true }] : []);
	}
	private target(host: unknown): number | undefined {
		return [...this.entries].find(([, entry]) => entry.active && host === `127.0.0.1:${entry.access.port}`)?.[0];
	}
	private allowed(info: IngressAllowInfo): boolean {
		// The public listener's exact Host chooses the app; guest route edits never
		// choose an upstream. The SDK onRequest hook rewrites to that approved port.
		return this.target(info.headers.host) !== undefined && info.route.port === this.routePort &&
			info.route.prefix === "/" && info.route.stripPrefix === true &&
			(info.headers.origin === undefined || info.headers.origin === `http://${info.headers.host}`) &&
			(info.headers["sec-fetch-site"] === undefined || ["same-origin", "none"].includes(String(info.headers["sec-fetch-site"])));
	}

	private async probe(port: number, checkPath: string, signal?: AbortSignal): Promise<AppCheck> {
		signal?.throwIfAborted(); this.shutdownController.signal.throwIfAborted();
		let guestStatus: number | undefined;
		let hostStatus: number | undefined;
		try {
			const result = await this.vm.exec([
				"/usr/bin/curl", "--disable", "--silent", "--noproxy", "*", "--max-time", "2",
				"--output", "/dev/null", "--write-out", "%{http_code}", "--", `http://127.0.0.1:${port}${checkPath}`,
			], { signal: this.signal(signal) });
			if (result.exitCode === 0 && /^\d{3}$/.test(result.stdout.trim())) guestStatus = Number(result.stdout.trim());
		} catch { /* Attempt timeout means not ready; cancellation still throws below. */ }
		const entry = this.entries.get(port);
		if (successful(guestStatus) && entry?.active) {
			try { hostStatus = await probeHost(entry.access.port, checkPath, this.signal(signal)); } catch {}
		}
		signal?.throwIfAborted(); this.shutdownController.signal.throwIfAborted();
		return { ...this.status(port), ready: successful(guestStatus) && successful(hostStatus), guestStatus, hostStatus, checkedAt: new Date().toISOString() };
	}

	expose(port: number, checkPath?: string, waitMs = 15000, signal?: AbortSignal): Promise<AppCheck> {
		validatePort(port);
		if (!Number.isInteger(waitMs) || waitMs < 1 || waitMs > 60000) throw new Error("waitMs must be between 1 and 60000.");
		checkPath ??= this.entries.get(port)?.checkPath ?? "/";
		validatePath(checkPath);
		return this.serialize(async () => {
			signal?.throwIfAborted();
			const previous = this.entries.get(port);
			const previousActive = previous?.active ?? false;
			const previousPath = previous?.checkPath ?? "/";
			const deadline = Date.now() + waitMs;
			const attemptSignal = this.signal(signal, waitMs);
			let last: AppCheck | undefined;
			try {
				do {
					last = await this.probe(port, checkPath, attemptSignal);
					if (successful(last.guestStatus)) {
						if (!this.access) {
							this.routePort = port;
							this.vm.setIngressRoutes([{ prefix: "/", port, stripPrefix: true }]);
							this.access = await this.vm.enableIngress({
								listenHost: "127.0.0.1", listenPort: 0, allowWebSockets: true, upstreamHeaderTimeoutMs: 30000,
								hooks: {
									isAllowed: info => this.allowed(info),
									onRequest: request => {
										const backendPort = this.target(request.headers.host);
										if (backendPort === undefined) throw new Error("App exposure was closed.");
										return { backendPort };
									},
								},
							});
						}
						let entry = this.entries.get(port);
						if (!entry) {
							const access = this.accesses.get(port) ?? (this.accesses.size === 0 ? this.access : await appListener(this.access.port));
							this.accesses.set(port, access);
							entry = { access, active: false, checkPath };
							this.entries.set(port, entry);
						}
						entry.active = true;
						this.syncRoutes();
						last = await this.probe(port, checkPath, attemptSignal);
						if (last.ready) { entry.checkPath = checkPath; entry.stopped = false; return { ...last, stopped: false }; }
					}
					await delay(Math.min(250, Math.max(1, deadline - Date.now())), undefined, { signal: attemptSignal });
				} while (Date.now() < deadline);
			} catch (error) {
				const entry = this.entries.get(port);
				if (entry) { entry.active = previousActive; entry.checkPath = previousPath; }
				this.syncRoutes();
				signal?.throwIfAborted(); this.shutdownController.signal.throwIfAborted();
				if (!attemptSignal.aborted) throw error;
			}
			const entry = this.entries.get(port);
			if (entry) { entry.active = previousActive; entry.checkPath = previousPath; }
			this.syncRoutes();
			throw new Error(`App not ready on guest port ${port}${checkPath} (guest HTTP ${last?.guestStatus ?? "unreachable"}, host HTTP ${last?.hostStatus ?? "unreachable"}). Inspect the app log. Readiness requires HTTP 2xx/3xx; use a suitable checkPath for apps with authentication.`);
		});
	}

	check(signal?: AbortSignal): Promise<AppInventory & { ready: boolean; apps: AppCheck[] }>;
	check(signal: AbortSignal | undefined, port: number): Promise<AppCheck>;
	check(signal?: AbortSignal, port?: number): Promise<(AppInventory & { ready: boolean; apps: AppCheck[] }) | AppCheck> {
		if (port !== undefined) validatePort(port);
		return this.serialize(async () => {
			signal?.throwIfAborted();
			if (port !== undefined) {
				const entry = this.entries.get(port);
				return entry ? this.probe(port, entry.checkPath, signal)
					: { ...this.status(port), ready: false, checkedAt: new Date().toISOString() };
			}
			const apps: AppCheck[] = [];
			for (const app of this.status().apps) apps.push(await this.probe(app.guestPort!, this.entries.get(app.guestPort!)!.checkPath, signal));
			const active = apps.filter(app => app.exposed);
			return { ...this.status(), apps, ready: active.length > 0 && active.every(app => app.ready) };
		});
	}

	close(port?: number): Promise<AppInventory> {
		if (port !== undefined) validatePort(port);
		return this.serialize(async () => {
			const active = this.status().apps.filter(app => app.exposed);
			if (port === undefined && active.length > 1) throw new Error("Multiple apps are exposed. Specify guestPort, /web close <port>, or /web close all (tool: all=true).");
			const entry = this.entries.get(port ?? active[0]?.guestPort!);
			if (entry) entry.active = false;
			this.syncRoutes();
			return this.status();
		});
	}
	closeAll(): Promise<AppInventory> {
		return this.serialize(async () => {
			for (const entry of this.entries.values()) entry.active = false;
			this.syncRoutes(); return this.status();
		});
	}

	kill(port: number, signal?: AbortSignal): Promise<AppStatus & { stopped: boolean; pids: number[] }> {
		validatePort(port);
		return this.serialize(async () => {
			signal?.throwIfAborted();
			const entry = this.entries.get(port);
			if (entry) entry.active = false;
			this.syncRoutes();
			const result = await this.vm.exec(["python3", "-c", KILL_APP_SCRIPT, String(port)], { signal: this.signal(signal, 10000) });
			if (result.exitCode !== 0) throw new Error(`Could not stop guest server on port ${port}: ${result.stderr?.trim() || "guest process termination failed"}. Browser access remains closed.`);
			const killed = JSON.parse(result.stdout);
			if (killed.stopped !== true || !Array.isArray(killed.pids) || !killed.pids.every((pid: unknown) => Number.isInteger(pid) && Number(pid) > 1)) throw new Error("Invalid guest kill result; browser access remains closed.");
			const status = this.status(port);
			this.entries.delete(port);
			return { ...status, stopped: true, pids: killed.pids };
		});
	}

	async shutdown(): Promise<void> {
		this.shutdownController.abort();
		await this.queue;
		for (const entry of this.entries.values()) entry.active = false;
		this.vm.setIngressRoutes([]);
		// SDK close can wait for WebSockets. Bound its drain; VM.close tears down
		// the guest. Extra loopback listeners own their streams and destroy them.
		const accesses = new Set(this.accesses.values());
		if (this.access) accesses.add(this.access);
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				Promise.all([...accesses].map(access => access.close())),
				new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); }),
			]);
		} finally { if (timer) clearTimeout(timer); }
	}
}
