import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { once } from "node:events";
import test from "node:test";
import { APP_GUIDANCE, GondolinApps } from "../gondolin/apps.ts";
import { IngressGateway, GondolinListeners, MemoryProvider } from "../gondolin/node_modules/@earendil-works/gondolin/dist/src/index.js";

// Exercise the real installed HTTP/WebSocket gateway with an in-memory VM
// adapter. No QEMU, guest assets, host config or temporary files are written.
async function fixture(t, id = "vm-a") {
	let status = 200;
	let available = true;
	let guestProbes = 0;
	let enableCount = 0;
	let options;
	let access;
	const sockets = new Set();
	const backend = http.createServer((req, res) => { res.writeHead(status); res.end(`app ${req.url}`); });
	backend.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
	backend.on("upgrade", (_req, socket) => {
		socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
		socket.on("data", (data) => socket.write(data));
	});
	backend.listen(0, "127.0.0.1");
	await once(backend, "listening");
	const listeners = new GondolinListeners(new MemoryProvider());
	const vm = {
		id,
		exec: async (argv, opts) => {
			opts.signal.throwIfAborted();
			guestProbes++;
			assert.equal(argv[0], "/usr/bin/curl");
			assert.ok(argv.includes("--noproxy"));
			assert.ok(!argv.includes("--location"));
			return { exitCode: available ? 0 : 7, stdout: available ? String(status) : "000" };
		},
		setIngressRoutes: (routes) => listeners.setRoutes(routes),
		enableIngress: async (opts) => {
			enableCount++;
			options = opts;
			if (!access) {
				const gateway = new IngressGateway({ openIngressStream: async ({ port }) => {
					assert.equal(port, 3000);
					const socket = net.connect(backend.address().port, "127.0.0.1");
					await once(socket, "connect");
					return socket;
				} }, listeners);
				access = await gateway.listen(opts);
			}
			return access;
		},
	};
	const apps = new GondolinApps(vm);
	t.after(async () => {
		await apps.shutdown();
		for (const socket of sockets) socket.destroy();
		await access?.close();
		await new Promise((resolve) => backend.close(resolve));
	});
	return { apps, vm, listeners, setStatus: (s) => { status = s; }, setAvailable: (a) => { available = a; },
		get enableCount() { return enableCount; }, get guestProbes() { return guestProbes; }, get options() { return options; } };
}

async function request(url, headers = {}) {
	return new Promise((resolve, reject) => {
		const req = http.get(url, { headers, agent: false }, (res) => { res.resume(); resolve(res.statusCode); });
		req.on("error", reject);
	});
}

test("expose verifies the real gateway, reuses its URL, closes routes, and re-exposes", async (t) => {
	const f = await fixture(t);
	assert.equal(f.apps.status().exposed, false);
	const first = await f.apps.expose(3000);
	assert.equal(first.ready, true);
	assert.equal(first.guestStatus, 200);
	assert.equal(first.hostStatus, 200);
	assert.equal(f.options.listenHost, "127.0.0.1");
	assert.equal(f.options.listenPort, 0);
	assert.equal(f.options.allowWebSockets, true);
	assert.match(first.url, /^http:\/\/127\.0\.0\.1:\d+$/);
	assert.equal((await f.apps.expose(3000)).url, first.url);
	assert.equal(f.enableCount, 1);
	await assert.rejects(f.apps.expose(5173), /already exposed/);
	assert.equal((await f.apps.close()).exposed, false);
	assert.equal(await request(first.url), 404);
	assert.equal((await f.apps.check()).ready, false);
	assert.equal((await f.apps.expose(3000)).url, first.url);
	assert.equal(f.enableCount, 1);
});

test("two sessions expose the same guest port at distinct host URLs concurrently", async (t) => {
	const a = await fixture(t, "vm-a");
	const b = await fixture(t, "vm-b");
	const [one, two] = await Promise.all([a.apps.expose(3000), b.apps.expose(3000)]);
	assert.notEqual(one.url, two.url);
	assert.equal(await request(one.url), 200);
	assert.equal(await request(two.url), 200);
	await a.apps.close();
	assert.equal(await request(two.url), 200);
});

test("readiness failures do not expose a service; check detects a stopped app", async (t) => {
	const f = await fixture(t);
	f.setAvailable(false);
	await assert.rejects(f.apps.expose(3000, "/", 30), /not ready/);
	assert.equal(f.enableCount, 0);
	assert.equal(f.apps.status().exposed, false);
	f.setAvailable(true);
	f.setStatus(500);
	await assert.rejects(f.apps.expose(3000, "/", 30), /guest HTTP 500/);
	assert.equal(f.enableCount, 0);
	f.setStatus(200);
	await f.apps.expose(3000);
	f.setAvailable(false);
	assert.equal((await f.apps.check()).ready, false);
});

test("bad host readiness rolls back routes", async (t) => {
	const f = await fixture(t);
	const enable = f.vm.enableIngress;
	f.vm.enableIngress = async (options) => enable({ ...options, hooks: { isAllowed: () => false } });
	await assert.rejects(f.apps.expose(3000, "/", 30), /host HTTP 403/);
	assert.equal(f.apps.status().exposed, false);
	assert.deepEqual(f.listeners.getRoutes(), []);
});

test("failed re-exposure preserves the existing route and URL", async (t) => {
	const f = await fixture(t);
	const first = await f.apps.expose(3000);
	f.setStatus(500);
	await assert.rejects(f.apps.expose(3000, "/", 100), /not ready/);
	assert.equal(f.apps.status().url, first.url);
	assert.equal(f.apps.status().exposed, true);
	assert.deepEqual(f.listeners.getRoutes(), [{ prefix: "/", port: 3000, stripPrefix: true }]);
});

test("rejects invalid ports and non-local readiness paths before doing work", async (t) => {
	const f = await fixture(t);
	for (const port of [0, -1, 65536, 3.5, undefined]) assert.throws(() => f.apps.expose(port), /guestPort/);
	for (const path of ["https://example.com", "//example.com", "/\\example.com", "/\r\n", "/#fragment"]) {
		assert.throws(() => f.apps.expose(3000, path), /checkPath/);
	}
	assert.equal(f.guestProbes, 0);
});

test("gateway rejects foreign Host, cross-origin requests, and unauthorized guest routes", async (t) => {
	const f = await fixture(t);
	const { url } = await f.apps.expose(3000);
	assert.equal(await request(url, { Host: "evil.example" }), 403);
	assert.equal(await request(url, { Origin: "https://evil.example" }), 403);
	assert.equal(await request(url, { "Sec-Fetch-Site": "cross-site" }), 403);
	assert.equal(await request(url, { Origin: url }), 200);
	f.listeners.setRoutes([{ prefix: "/", port: 9999, stripPrefix: true }]);
	assert.equal(await request(url), 403);
});

test("WebSocket upgrade works, close preserves existing streams, and shutdown drains only briefly", { timeout: 5000 }, async (t) => {
	const f = await fixture(t);
	const { url } = await f.apps.expose(3000);
	const port = Number(new URL(url).port);
	const socket = net.connect(port, "127.0.0.1");
	t.after(() => socket.destroy());
	await once(socket, "connect");
	const websocketKey = Buffer.from("the sample nonce").toString("base64");
	socket.write(`GET /live HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${url}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${websocketKey}\r\n\r\n`);
	const [head] = await once(socket, "data");
	assert.match(head.toString(), /101 Switching Protocols/);
	socket.write("echo");
	const [echo] = await once(socket, "data");
	assert.equal(echo.toString(), "echo");
	await f.apps.close();
	socket.write("still connected");
	const [afterClose] = await once(socket, "data");
	assert.equal(afterClose.toString(), "still connected");
	const beforeShutdown = Date.now();
	await f.apps.shutdown();
	assert.ok(Date.now() - beforeShutdown < 3000, "open WebSockets must not block VM teardown");
	assert.equal(f.apps.status().exposed, false);
	await assert.rejects(request(url), /ECONNREFUSED/);
	socket.destroy();
});

test("parallel expose calls serialize; cancellation and shutdown leave no routes", async (t) => {
	const f = await fixture(t);
	const [one, two] = await Promise.all([f.apps.expose(3000), f.apps.expose(3000)]);
	assert.equal(one.url, two.url);
	assert.equal(f.enableCount, 1);
	await f.apps.close();
	f.setAvailable(false);
	const controller = new AbortController();
	const pending = f.apps.expose(3000, "/", 15000, controller.signal);
	controller.abort();
	await assert.rejects(pending, /abort/i);
	assert.equal(f.apps.status().exposed, false);
	const waiting = f.apps.expose(3000);
	await f.apps.shutdown();
	await assert.rejects(waiting, /abort/i);
	assert.deepEqual(f.listeners.getRoutes(), []);
	await assert.rejects(f.apps.expose(3000), /abort/i);
});

test("agent guidance covers background startup, actual port, verified URLs and intentional exposure", () => {
	for (const text of ["nohup setsid", "actual guest HTTP port", "gondolin_app action=expose", "verified host URL", "Do not expose unrelated"]) {
		assert.ok(APP_GUIDANCE.includes(text));
	}
});
