import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { once } from "node:events";
import test from "node:test";
import { APP_GUIDANCE, GondolinApps, registerWebCommand } from "../gondolin/apps.ts";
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
	const backends = new Map();
	const unhealthy = new Set();
	const openedPorts = [];
	for (const port of [3000, 5173]) {
		const backend = http.createServer((req, res) => { res.writeHead(unhealthy.has(port) ? 500 : status); res.end(`app ${port} ${req.url}`); });
		backend.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
		backend.on("upgrade", (_req, socket) => {
			socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
			socket.on("data", data => socket.write(`${port}: ${data}`));
		});
		backend.listen(0, "127.0.0.1");
		await once(backend, "listening");
		backends.set(port, backend);
	}
	const listeners = new GondolinListeners(new MemoryProvider());
	const vm = {
		id,
		exec: async (argv, opts) => {
			opts.signal.throwIfAborted();
			guestProbes++;
			assert.equal(argv[0], "/usr/bin/curl");
			assert.ok(argv.includes("--noproxy"));
			assert.ok(!argv.includes("--location"));
			const port = Number(new URL(argv.at(-1)).port);
			return { exitCode: available ? 0 : 7, stdout: available ? String(unhealthy.has(port) ? 500 : status) : "000" };
		},
		setIngressRoutes: (routes) => listeners.setRoutes(routes),
		enableIngress: async (opts) => {
			enableCount++;
			options = opts;
			if (!access) {
				const gateway = new IngressGateway({ openIngressStream: async ({ port }) => {
					assert.ok(backends.has(port));
					openedPorts.push(port);
					const socket = net.connect(backends.get(port).address().port, "127.0.0.1");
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
		await Promise.all([...backends.values()].map(backend => new Promise(resolve => backend.close(resolve))));
	});
	return { apps, vm, listeners, openedPorts, unhealthy, setStatus: (s) => { status = s; }, setAvailable: (a) => { available = a; },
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
	const second = await f.apps.expose(5173);
	assert.notEqual(second.url, first.url);
	assert.equal(await request(second.url), 200);
	await assert.rejects(f.apps.close(), /Multiple apps/);
	await f.apps.close(5173);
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
	assert.equal(echo.toString(), "3000: echo");
	await f.apps.close();
	socket.write("still connected");
	const [afterClose] = await once(socket, "data");
	assert.equal(afterClose.toString(), "3000: still connected");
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

function commandFixture(apps) {
	const commands = new Map();
	const notifications = [];
	const statuses = new Map();
	registerWebCommand({ registerCommand: (name, command) => commands.set(name, command) }, () => apps);
	const ctx = { ui: {
		notify: (text, level) => notifications.push({ text, level }),
		setStatus: (key, value) => statuses.set(key, value),
	} };
	return { commands, notifications, statuses, run: (args) => commands.get("web").handler(args, ctx) };
}

test("/web help and completion work without a VM; invalid commands do no work", async () => {
	const h = commandFixture(undefined);
	assert.deepEqual([...h.commands.keys()], ["web"]);
	await h.run("help");
	assert.match(h.notifications.at(-1).text, /\/web list/);
	assert.match(h.notifications.at(-1).text, /\/web-search/);
	assert.doesNotMatch(h.notifications.at(-1).text, /\/web (check|stop)/);
	await h.run("");
	assert.match(h.notifications.at(-1).text, /\/web help/);
	assert.deepEqual(h.commands.get("web").getArgumentCompletions("").map((item) => item.value), ["list", "help", "expose", "close", "close all", "kill"]);
	assert.deepEqual(h.commands.get("web").getArgumentCompletions("ex").map((item) => item.value), ["expose"]);
	for (const arg of ["check", "help extra", "apps extra", "close extra", "expose", "expose abc", "expose 3000 extra", "setup", "off", "kill", "kill all", "kill abc", "kill 3000 extra"]) {
		await h.run(arg);
		assert.match(h.notifications.at(-1).text, /Usage: \/web/);
	}
	await h.run("list");
	assert.match(h.notifications.at(-1).text, /Gondolin is not running/);
});

test("/web list reports current-session readiness; expose and close manage access only", async (t) => {
	const f = await fixture(t);
	const h = commandFixture(f.apps);
	await h.run("list");
	assert.match(h.notifications.at(-1).text, /No known web apps in the current session/);
	assert.equal(f.guestProbes, 0);
	await h.run("expose 3000");
	assert.match(h.notifications.at(-1).text, /Web app exposed: http:\/\/127\.0\.0\.1:/);
	await h.run("list");
	const listing = h.notifications.at(-1);
	for (const text of ["current session", "vm-a", "Guest port: 3000", f.apps.status().url, "Readiness: ready"]) {
		assert.ok(listing.text.includes(text));
	}
	assert.equal(listing.level, "info");
	f.setAvailable(false);
	await h.run("list");
	assert.match(h.notifications.at(-1).text, /unreachable or unhealthy/);
	assert.equal(h.notifications.at(-1).level, "warning");
	await h.run("close");
	assert.match(h.notifications.at(-1).text, /server is still running/);
	assert.equal(f.apps.status().exposed, false);
	assert.equal(h.statuses.get("gondolin-app"), undefined);
	await h.run("expose 65536");
	assert.match(h.notifications.at(-1).text, /guestPort/);
	assert.equal(h.notifications.at(-1).level, "error");
});

test("agent guidance covers background startup, actual port, verified URLs and intentional exposure", () => {
	for (const text of ["nohup setsid", "actual guest HTTP port", "gondolin_app action=expose", "verified host URL", "Do not expose unrelated"]) {
		assert.ok(APP_GUIDANCE.includes(text));
	}
});

async function body(url) {
 return new Promise((resolve, reject) => {
  const req = http.get(url, {agent: false}, res => { let text = ''; res.on('data', chunk => text += chunk); res.on('end', () => resolve(text)); });
  req.on('error', reject);
 });
}

test('one VM routes distinct root URLs to distinct apps; close and rollback are isolated', async t => {
 const f = await fixture(t);
 const [one, two] = await Promise.all([f.apps.expose(3000), f.apps.expose(5173)]);
 assert.equal(f.enableCount, 1);
 assert.equal(await body(`${one.url}/assets/app.js?x=1`), 'app 3000 /assets/app.js?x=1');
 assert.equal(await body(`${two.url}/assets/app.js?x=2`), 'app 5173 /assets/app.js?x=2');
 assert.deepEqual(f.apps.status().apps.map(a => a.guestPort), [3000, 5173]);
 assert.equal(f.apps.status().url, undefined, 'multi-app inventory must not imply one URL');
 assert.equal((await f.apps.check(undefined, 5173)).url, two.url);
 assert.equal(await request(two.url, { Origin: one.url }), 403);
 assert.equal(await request(two.url, { Host: 'evil.example' }), 403);
 assert.equal(await request(two.url, { 'Sec-Fetch-Site': 'cross-site' }), 403);
 f.unhealthy.add(5173);
 await assert.rejects(f.apps.expose(5173, '/health', 30), /not ready/);
 assert.equal(await request(one.url), 200);
 assert.equal((await f.apps.check()).apps.find(a => a.guestPort === 5173).ready, false);
 f.unhealthy.delete(5173);
 await f.apps.close(3000);
 assert.equal(await request(one.url), 403);
 assert.equal(await body(two.url), 'app 5173 /');
 assert.equal((await f.apps.expose(3000)).url, one.url);
 await f.apps.closeAll();
 assert.equal(f.apps.status().apps.length, 2);
 assert.ok(f.apps.status().apps.every(app => !app.exposed));
 assert.equal(await request(two.url), 404);
 assert.equal((await f.apps.expose(5173)).url, two.url);
 assert.equal(await body(two.url), 'app 5173 /');
});

test('extra app listener forwards WebSockets, preserves streams on close and shuts down', { timeout: 5000 }, async t => {
 const f = await fixture(t);
 const one = await f.apps.expose(3000), two = await f.apps.expose(5173);
 const socket = net.connect(Number(new URL(two.url).port), '127.0.0.1');
 t.after(() => socket.destroy());
 await once(socket, 'connect');
 const websocketKey = Buffer.from('the sample nonce').toString('base64');
 socket.write(`GET /live HTTP/1.1\r\nHost: ${new URL(two.url).host}\r\nOrigin: ${two.url}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${websocketKey}\r\n\r\n`);
 assert.match((await once(socket, 'data'))[0].toString(), /101 Switching Protocols/);
 await f.apps.close(5173);
 socket.write('still live');
 assert.equal((await once(socket, 'data'))[0].toString(), '5173: still live');
 assert.equal(await request(two.url), 403);
 assert.equal(await request(one.url), 200);
 await f.apps.shutdown();
 await assert.rejects(request(two.url), /ECONNREFUSED/);
 await f.apps.shutdown();
});

test('failed second app exposure leaves the first ready and its URL unchanged', async t => {
 const f = await fixture(t);
 const one = await f.apps.expose(3000);
 f.unhealthy.add(5173);
 await assert.rejects(f.apps.expose(5173, '/', 30), /not ready/);
 assert.deepEqual(f.apps.status().apps.map(a => a.guestPort), [3000]);
 assert.equal((await f.apps.check(undefined, 3000)).url, one.url);
 assert.equal(await body(one.url), 'app 3000 /');
 f.unhealthy.delete(5173);
 const two = await f.apps.expose(5173);
 f.listeners.setRoutes([{ prefix: '/', port: 9999, stripPrefix: true }]);
 assert.equal(await request(one.url), 403);
 assert.equal(await request(two.url), 403);
 await f.apps.closeAll();
});


test('closed apps remain listed, retain health paths and URLs, and complete for re-exposure', async t => {
 const f = await fixture(t), h = commandFixture(f.apps);
 const first = await f.apps.expose(3000, '/health');
 await f.apps.expose(5173);
 await h.run('close all');
 const inventory = await f.apps.check();
 assert.deepEqual(inventory.apps.map(app => [app.guestPort, app.exposed, app.guestStatus]), [[3000, false, 200], [5173, false, 200]]);
 assert.equal(f.apps.footerStatus(), undefined);
 assert.ok(h.commands.get('web').getArgumentCompletions('expose ').some(item => item.value === 'expose 3000'));
 assert.ok(h.commands.get('web').getArgumentCompletions('kill ').some(item => item.value === 'kill 3000'));
 const exec = f.vm.exec;
 f.vm.exec = (argv, opts) => { assert.ok(argv.at(-1).endsWith('/health')); return exec(argv, opts); };
 await h.run('expose 3000');
 assert.equal(f.apps.status(3000).url, first.url);
 assert.equal(await request(first.url), 200);
 assert.equal(f.apps.status(5173).exposed, false);
 await h.run('close'); // Closed entries must not make bare close ambiguous.
 assert.equal(f.apps.status().exposed, false);
});

test('kill command runs only in the guest, closes the selected route and removes its inventory entry', async t => {
 const f = await fixture(t), h = commandFixture(f.apps);
 const first = await f.apps.expose(3000), second = await f.apps.expose(5173);
 const exec = f.vm.exec;
 const kills = [];
 f.vm.exec = async (argv, opts) => {
  if (argv[0] !== 'python3') return exec(argv, opts);
  opts.signal.throwIfAborted(); kills.push(argv);
  return {exitCode: 0, stdout: JSON.stringify({stopped: true, pids: [123]})};
 };
 await h.run('kill 3000');
 assert.equal(kills.length, 1);
 assert.equal(kills[0].at(-1), '3000');
 assert.deepEqual(f.apps.status().apps.map(app => app.guestPort), [5173]);
 assert.equal(f.apps.status(3000).url, undefined);
 assert.equal((await f.apps.check()).apps.some(app => app.guestPort === 3000), false);
 assert.ok(!h.commands.get('web').getArgumentCompletions('kill ').some(item => item.value === 'kill 3000'));
 assert.notEqual(await request(first.url), 200);
 assert.equal(f.apps.status(3000).exposed, false);
 assert.equal(await request(second.url), 200);
 assert.match(h.notifications.at(-1).text, /Guest server on port 3000 stopped/);
 assert.equal((await f.apps.expose(3000)).stopped, false, 'a restarted server clears the stopped marker');
 await f.apps.close(3000);
 await f.apps.kill(3000);
 assert.equal(kills.length, 2, 'kill works on closed apps');
 assert.deepEqual(f.apps.status().apps.map(app => app.guestPort), [5173]);
 await f.apps.kill(5173);
 assert.deepEqual(f.apps.status().apps, []);
 await assert.rejects(f.apps.kill(5173, AbortSignal.abort()), /abort/i);
 const restarted = await f.apps.expose(5173);
 assert.equal(restarted.url, second.url);
 assert.equal(await request(restarted.url), 200);
 await f.apps.kill(5173);
 await f.apps.shutdown();
 await assert.rejects(request(first.url), /ECONNREFUSED/);
 await assert.rejects(request(second.url), /ECONNREFUSED/);
 await assert.rejects(f.apps.expose(5173), /abort/i);
 for (const port of [0, 65536, undefined, '3000; kill -1']) assert.throws(() => f.apps.kill(port), /guestPort/);

});

test('kill failures are reported, leave browser access closed, and do not claim a stopped process', async t => {
 const f = await fixture(t), h = commandFixture(f.apps);
 await f.apps.expose(3000);
 const exec = f.vm.exec;
 f.vm.exec = (argv, opts) => argv[0] === 'python3' ? Promise.resolve({exitCode: 1, stdout: '', stderr: 'permission denied'}) : exec(argv, opts);
 await h.run('kill 3000');
 assert.equal(h.notifications.at(-1).level, 'error');
 assert.match(h.notifications.at(-1).text, /permission denied/);
 assert.equal(f.apps.status(3000).exposed, false);
 assert.equal(f.apps.status(3000).stopped, false);
 assert.deepEqual((await f.apps.check()).apps.map(app => [app.guestPort, app.exposed]), [[3000, false]]);
 assert.equal(h.statuses.get('gondolin-app'), undefined);
});

test('guest kill script stops real IPv4/IPv6 listeners, forces TERM-resistant processes, and isolates other ports', {skip: process.platform !== 'linux', timeout: 15000}, async t => {
 const {spawn, execFile} = await import('node:child_process');
 const {promisify} = await import('node:util');
 const {createInterface} = await import('node:readline');
 const {KILL_APP_SCRIPT} = await import('../gondolin/kill.ts');
 const run = promisify(execFile);
 async function server(ignoreTerm, family = 'AF_INET') {
  const child = spawn('python3', ['-u', '-c', `import socket,signal,time\ns=socket.socket(socket.${family}); s.bind(('::1' if '${family}' == 'AF_INET6' else '127.0.0.1',0)); s.listen(); ${ignoreTerm ? 'signal.signal(signal.SIGTERM,signal.SIG_IGN);' : ''} print(s.getsockname()[1]); time.sleep(60)`], {stdio: ['ignore', 'pipe', 'pipe']});
  const exited = once(child, 'exit');
  t.after(async () => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exited;});
  const lines = createInterface({input: child.stdout});
  const [line] = await once(lines, 'line'); lines.close();
  return {child, port: Number(line), exited};
 }
 const first = await server(false), second = await server(true), third = await server(false, 'AF_INET6');
 const stopped = JSON.parse((await run('python3', ['-c', KILL_APP_SCRIPT, String(first.port)])).stdout);
 assert.deepEqual(stopped, {pids: [first.child.pid], stopped: true});
 await first.exited;
 assert.equal(second.child.exitCode, null);
 assert.equal(second.child.signalCode, null);
 assert.equal(third.child.signalCode, null);
 const forced = JSON.parse((await run('python3', ['-c', KILL_APP_SCRIPT, String(second.port)])).stdout);
 assert.deepEqual(forced.pids, [second.child.pid]); await second.exited;
 assert.equal(second.child.signalCode, 'SIGKILL');
 assert.deepEqual(JSON.parse((await run('python3', ['-c', KILL_APP_SCRIPT, String(first.port)])).stdout), {pids: [], stopped: true});
 const ipv6 = JSON.parse((await run('python3', ['-c', KILL_APP_SCRIPT, String(third.port)])).stdout);
 assert.deepEqual(ipv6.pids, [third.child.pid]); await third.exited;
});
