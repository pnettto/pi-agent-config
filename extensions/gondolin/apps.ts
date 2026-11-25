import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import type { IngressAccess, IngressAllowInfo, VM } from "@earendil-works/gondolin";

export const APP_GUIDANCE = "When the user asks you to run a web app for browser access, start it inside Gondolin using bash, keep it running across tool calls (for example, nohup setsid with stdin from /dev/null and stdout/stderr redirected to a VM-local log), determine its actual guest HTTP port from its logs, then use gondolin_app action=expose. Report only the verified host URL returned by gondolin_app, not guest localhost. If startup or exposure fails, inspect the app log and report the failure. Do not expose unrelated listening services or run the app on the host. One app can be exposed per VM; separate Pi/Gondolin sessions can expose apps simultaneously, even on identical guest ports. Use gondolin_app action=check to recheck access and action=close to remove access (this does not stop the app).";

type AppVM = Pick<VM, "id" | "exec" | "setIngressRoutes" | "enableIngress">;
export type AppStatus = { vmId: string; exposed: boolean; guestPort?: number; url?: string };
export type AppCheck = AppStatus & { ready: boolean; guestStatus?: number; hostStatus?: number; checkedAt: string };

function validatePath(value: string): void {
	if (!value.startsWith("/") || value.startsWith("//") || /[\\\r\n#]/.test(value) || value.length > 2048) {
		throw new Error("checkPath must be a local HTTP path starting with / (no hostname, fragment or backslash).");
	}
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

/** One session-owned gateway. No sockets are opened until expose is requested. */
export class GondolinApps {
	private access?: IngressAccess;
	private guestPort?: number;
	private checkPath = "/";
	private queue: Promise<unknown> = Promise.resolve();
	private shutdownController = new AbortController();

	private vm: AppVM;

	constructor(vm: AppVM) { this.vm = vm; }

	status(): AppStatus {
		return {
			vmId: this.vm.id,
			exposed: this.guestPort !== undefined,
			...(this.guestPort === undefined ? {} : { guestPort: this.guestPort, url: this.access?.url }),
		};
	}

	private serialize<T>(work: () => Promise<T>): Promise<T> {
		const result = this.queue.then(() => {
			this.shutdownController.signal.throwIfAborted();
			return work();
		});
		this.queue = result.catch(() => undefined);
		return result;
	}

	private signal(signal?: AbortSignal, timeoutMs = 2000): AbortSignal {
		return AbortSignal.any([this.shutdownController.signal, AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
	}

	private allowed(info: IngressAllowInfo): boolean {
		// Also constrain routes if the guest edits its listeners file. Reject DNS
		// rebinding and cross-origin browser requests, including WebSocket upgrades.
		const host = `127.0.0.1:${this.access?.port}`;
		return this.guestPort !== undefined && info.route.port === this.guestPort && info.route.prefix === "/" &&
			info.headers.host === host &&
			(info.headers.origin === undefined || info.headers.origin === `http://${host}`) &&
			(info.headers["sec-fetch-site"] === undefined || ["same-origin", "none"].includes(String(info.headers["sec-fetch-site"])));
	}

	private async probe(port: number, checkPath: string, signal?: AbortSignal): Promise<AppCheck> {
		signal?.throwIfAborted();
		this.shutdownController.signal.throwIfAborted();
		let guestStatus: number | undefined;
		let hostStatus: number | undefined;
		try {
			const result = await this.vm.exec([
				"/usr/bin/curl", "--disable", "--silent", "--noproxy", "*", "--max-time", "2",
				"--output", "/dev/null", "--write-out", "%{http_code}", "--", `http://127.0.0.1:${port}${checkPath}`,
			], { signal: this.signal(signal) });
			if (result.exitCode === 0 && /^\d{3}$/.test(result.stdout.trim())) guestStatus = Number(result.stdout.trim());
		} catch {
			// Connection/attempt timeout means not ready; caller cancellation still throws below.
		}
		if (successful(guestStatus) && this.access && this.guestPort === port) {
			try { hostStatus = await probeHost(this.access.port, checkPath, this.signal(signal)); } catch {}
		}
		signal?.throwIfAborted();
		this.shutdownController.signal.throwIfAborted();
		return { ...this.status(), ready: successful(guestStatus) && successful(hostStatus), guestStatus, hostStatus, checkedAt: new Date().toISOString() };
	}

	expose(port: number, checkPath = "/", waitMs = 15000, signal?: AbortSignal): Promise<AppCheck> {
		if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("guestPort must be an integer between 1 and 65535.");
		if (!Number.isInteger(waitMs) || waitMs < 1 || waitMs > 60000) throw new Error("waitMs must be between 1 and 60000.");
		validatePath(checkPath);
		return this.serialize(async () => {
			signal?.throwIfAborted();
			if (this.guestPort !== undefined && this.guestPort !== port) {
				throw new Error(`Guest port ${this.guestPort} is already exposed. Close its exposure before exposing a different app.`);
			}
			const previousPort = this.guestPort;
			const previousPath = this.checkPath;
			const deadline = Date.now() + waitMs;
			const attemptSignal = this.signal(signal, waitMs);
			let last: AppCheck | undefined;
			try {
				do {
					last = await this.probe(port, checkPath, attemptSignal);
					if (successful(last.guestStatus)) {
						this.guestPort = port;
						this.vm.setIngressRoutes([{ prefix: "/", port, stripPrefix: true }]);
						if (!this.access) {
							this.access = await this.vm.enableIngress({
								listenHost: "127.0.0.1", listenPort: 0, allowWebSockets: true,
								upstreamHeaderTimeoutMs: 30000,
								hooks: { isAllowed: (info) => this.allowed(info) },
							});
						}
						last = await this.probe(port, checkPath, attemptSignal);
						if (last.ready) {
							this.checkPath = checkPath;
							return last;
						}
					}
					await delay(Math.min(250, Math.max(1, deadline - Date.now())), undefined, { signal: attemptSignal });
				} while (Date.now() < deadline);
			} catch (error) {
				this.guestPort = previousPort;
				this.checkPath = previousPath;
				this.vm.setIngressRoutes(previousPort === undefined ? [] : [{ prefix: "/", port: previousPort, stripPrefix: true }]);
				signal?.throwIfAborted();
				this.shutdownController.signal.throwIfAborted();
				if (!attemptSignal.aborted) throw error;
			}
			this.guestPort = previousPort;
			this.checkPath = previousPath;
			this.vm.setIngressRoutes(previousPort === undefined ? [] : [{ prefix: "/", port: previousPort, stripPrefix: true }]);
			throw new Error(`App not ready on guest port ${port}${checkPath} (guest HTTP ${last?.guestStatus ?? "unreachable"}, host HTTP ${last?.hostStatus ?? "unreachable"}). Inspect the app log. Readiness requires HTTP 2xx/3xx; use a suitable checkPath for apps with authentication.`);
		});
	}

	check(signal?: AbortSignal): Promise<AppCheck> {
		return this.serialize(async () => this.guestPort === undefined
			? { ...this.status(), ready: false, checkedAt: new Date().toISOString() }
			: this.probe(this.guestPort, this.checkPath, signal));
	}

	close(): Promise<AppStatus> {
		return this.serialize(async () => {
			// Gondolin 0.14 caches IngressAccess even after access.close(). Clear
			// routes instead, retaining an idle gateway for reliable re-exposure.
			this.guestPort = undefined;
			this.vm.setIngressRoutes([]);
			return this.status();
		});
	}

	async shutdown(): Promise<void> {
		this.shutdownController.abort();
		await this.queue;
		this.guestPort = undefined;
		this.vm.setIngressRoutes([]);
		// SDK gateway close waits for established WebSockets. Begin closing now,
		// but let VM.close tear down the guest after a bounded drain; its cached
		// handle then sees an already-closing gateway rather than waiting forever.
		if (this.access) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				await Promise.race([
					this.access.close(),
					new Promise<void>((resolve) => { timer = setTimeout(resolve, 1000); }),
				]);
			} finally {
				if (timer) clearTimeout(timer);
			}
		}
	}
}
