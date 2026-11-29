import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildRules, canonical, decide, escapeRegex, matches } from "../sandbox/policy.ts";
import { buildProfile } from "../sandbox/profile.ts";

const home = "/Users/me";
const root = "/Users/me/dev/app";
const rules = buildRules({ root, home, tmpDirs: ["/private/var/folders/ab/T"] });
const none = { read: [], write: [] };
const write = (path, grants = none) => decide("write", path, rules, grants);
const read = (path, grants = none) => decide("read", path, rules, grants);

test("writes: inside X, temp, caches and devices are allowed", () => {
	for (const path of [
		`${root}/src/index.ts`,
		`${root}/node_modules/x/y.js`,
		`${root}/.gitignore`,
		`${root}/.git/index`,
		`${root}/.git/objects/ab/cd`,
		`${root}/.github/workflows/ci.yml`,
		"/private/tmp/build",
		"/private/var/folders/ab/T/x",
		`${home}/.npm/_cacache/x`,
		`${home}/Library/Caches/pip/x`,
		`${home}/.node_repl_history`,
		"/dev/null",
		"/dev/ttys003",
		"/dev/fd/3",
	]) assert.equal(write(path), "allow", path);
});

test("writes: outside X and protected paths inside X ask", () => {
	for (const path of [
		`${home}/.zshrc`,
		`${home}/.gitconfig`,
		`${home}/.ssh/config`,
		`${home}/.cargo/bin/tool`,
		`${home}/dev/other/file`,
		`${home}/.node_repl_history.bak`,
		"/opt/homebrew/bin/x",
		"/dev/disk0",
		`${root}/.git`,
		`${root}/.git/hooks/pre-commit`,
		`${root}/.git/config`,
		`${root}/.vscode/tasks.json`,
		`${root}/packages/web/.vscode/settings.json`,
		`${root}/.pi/settings.json`,
		`${root}/.envrc`,
		`${root}/AGENTS.md`,
		`${root}/docs/AGENTS.md`,
		`${root}/.npmrc`,
		`${root}/vendor/lib/.git/hooks/post-checkout`,
	]) assert.equal(write(path), "ask", path);
});

test("writes: protected names only match whole segments", () => {
	for (const path of [`${root}/.github/x`, `${root}/.gitmodules.bak`, `${root}/my.pi/x`, `${root}/NOTAGENTS.md`, `${root}/.vscode-test/x`])
		assert.equal(write(path), "allow", path);
});

test("reads: secrets ask, everything else (including CA bundles) is allowed", () => {
	for (const path of [
		`${root}/.env`,
		`${root}/.env.local`,
		`${root}/apps/api/.env.production`,
		`${root}/.dev.vars`,
		`${root}/certs/server.key`,
		`${root}/certs/privkey.pem`,
		`${home}/.ssh/id_ed25519`,
		`${home}/.ssh/config`,
		`${home}/.aws/credentials`,
		`${home}/.config/gh/hosts.yml`,
		`${home}/.pi/agent/auth.json`,
		`${home}/.netrc`,
	]) assert.equal(read(path), "ask", path);
	for (const path of [
		`${root}/.env.example`,
		`${root}/src/env.ts`,
		`${root}/.envrc`,
		`${root}/.venv/lib/python3.12/site-packages/certifi/cacert.pem`,
		"/etc/ssl/cert.pem",
		`${home}/keys/id_ed25519.pub`,
		`${home}/.gitconfig`,
		"/usr/lib/libz.dylib",
	]) assert.equal(read(path), "allow", path);
});

test("secrets outside home are protected when X is outside home", () => {
	const external = buildRules({ root: "/Volumes/work/app", home, tmpDirs: [] });
	assert.equal(decide("read", "/Volumes/work/app/.env", external, none), "ask");
	assert.equal(decide("read", "/Volumes/other/.env", external, none), "allow");
});

test("grants cover a path and its children, and beat protection", () => {
	const grants = { read: [`${root}/.env`], write: [`${home}/.cargo/bin`, `${root}/.git/hooks`] };
	assert.equal(write(`${home}/.cargo/bin/tool`, grants), "allow");
	assert.equal(write(`${home}/.cargo/binary`, grants), "ask");
	assert.equal(write(`${root}/.git/hooks/pre-commit`, grants), "allow");
	assert.equal(write(`${root}/.git/config`, grants), "ask");
	assert.equal(read(`${root}/.env`, grants), "allow");
	assert.equal(read(`${root}/.env.local`, grants), "ask");
});

test("regex rules escape special characters in paths", () => {
	const odd = buildRules({ root: "/Users/me/a+b (1)", home, tmpDirs: [] });
	assert.equal(decide("write", "/Users/me/a+b (1)/.git/config", odd, none), "ask");
	assert.equal(decide("write", "/Users/me/a+b (1)/x.git/config", odd, none), "allow");
	assert.equal(escapeRegex("a.b*c"), "a\\.b\\*c");
	assert.equal(matches({ kind: "regex", re: `^${escapeRegex("/x.y")}$` }, "/xzy"), false);
});

test("rule regexes stay within the Seatbelt-compatible subset", () => {
	for (const r of [...rules.writeAllow, ...rules.writeProtect, ...rules.readProtect, ...rules.readExceptions])
		if (r.kind === "regex") assert.doesNotMatch(r.re, /\\[dDwWsSbB]|\(\?|["\n]/, r.re);
});

test("profile: ordering mirrors decide() and every deny is tagged", () => {
	const profile = buildProfile(rules, { read: [`${root}/.env`], write: [`${home}/.cargo/bin`] }, "pi-sbx-abc-1");
	const order = [
		"(allow default)",
		'(deny file-write* (with message "pi-sbx-abc-1"))',
		"(allow file-write*",
		`(subpath "${root}")`,
		"(deny file-write*\n",
		"(allow file-write*\n" + `  (subpath "${home}/.cargo/bin")`,
		"(deny file-read-data",
		"(allow file-read-data",
		`(subpath "${root}/.env")`,
	];
	let at = 0;
	for (const piece of order) {
		const next = profile.indexOf(piece, at);
		assert.ok(next >= at, `missing or out of order: ${piece}`);
		at = next;
	}
	const denies = profile.split("(deny ").length - 1;
	assert.equal(denies, 3);
	assert.equal(profile.split('(with message "pi-sbx-abc-1")').length - 1, 3);
	assert.equal(profile.split("(").length, profile.split(")").length, "balanced parentheses");
});

test("profile: no grants means no empty allow rules; bad input is rejected", () => {
	const profile = buildProfile(rules, { read: [], write: [] }, "t");
	assert.equal(profile.split("(allow file-write*").length - 1, 1);
	assert.throws(() => buildProfile(rules, none, 'bad"tag'), /tag/);
	assert.throws(() => buildProfile(buildRules({ root: '/a"b', home, tmpDirs: [] }), none, "t"), /Unsupported/);
	assert.match(buildProfile(buildRules({ root: "/a\\b", home, tmpDirs: [] }), none, "t"), /\(subpath "\/a\\\\b"\)/);
});

test("canonical resolves ~, symlinks and missing files; rejects dangling links", (t) => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-policy-")));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	mkdirSync(join(base, "project"));
	mkdirSync(join(base, "outside"));
	writeFileSync(join(base, "outside", "target"), "x");
	symlinkSync(join(base, "outside", "target"), join(base, "project", "link"));
	symlinkSync(join(base, "outside"), join(base, "project", "dirlink"));
	symlinkSync(join(base, "missing"), join(base, "project", "dangling"));
	const cwd = join(base, "project");
	assert.equal(canonical("link", cwd, home), join(base, "outside", "target"));
	assert.equal(canonical("dirlink/new/file", cwd, home), join(base, "outside", "new", "file"));
	assert.equal(canonical("@sub/../new.txt", cwd, home), join(cwd, "new.txt"));
	assert.equal(canonical("~/x", cwd, base), join(base, "x"));
	assert.throws(() => canonical("dangling", cwd, home), /Dangling/);
});

import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { shellQuote, wrapCommand } from "../sandbox/profile.ts";
import { describeViolations, mentionsEperm, parseLogLine, pathsFromEperm, startViolationLog } from "../sandbox/violations.ts";

test("wrapCommand survives quotes, newlines and $ in both command and profile", () => {
	const command = `echo "it's $HOME" && printf '%s\\n' a'b\nprintf done`;
	assert.equal(execFileSync("/bin/bash", ["-c", `printf %s ${shellQuote(command)}`], { encoding: "utf8" }), command);
	const wrapped = wrapCommand(command, '(version 1)\n(with message "x\'y")');
	assert.match(wrapped, /^exec \/usr\/bin\/sandbox-exec -p '/);
	// Replace sandbox-exec with a printer to check what it would receive.
	const argv = execFileSync("/bin/bash", ["-c", wrapped.replace("exec /usr/bin/sandbox-exec", `exec ${process.execPath} -e "console.log(JSON.stringify(process.argv.slice(1)))" --`)], { encoding: "utf8" });
	assert.deepEqual(JSON.parse(argv), ["-p", '(version 1)\n(with message "x\'y")', "/bin/bash", "-c", command]);
});

const logLine = (message) => JSON.stringify({ eventMessage: message, processImagePath: "/kernel" });

test("parseLogLine extracts tagged file denials only", () => {
	assert.deepEqual(parseLogLine(logLine("Sandbox: python3.12(123) deny(1) file-write-create /Users/me/My Docs/x.txt\npi-sbx-ab-3")), {
		tag: "pi-sbx-ab-3",
		violation: { process: "python3.12", operation: "file-write-create", path: "/Users/me/My Docs/x.txt", op: "write" },
	});
	assert.equal(parseLogLine(logLine("Sandbox: cat(9) deny(1) file-read-data /x/.env\npi-sbx-ab-4")).violation.op, "read");
	assert.equal(parseLogLine(logLine("Sandbox: x(1) deny(1) mach-lookup com.apple.foo\npi-sbx-ab-1")), undefined);
	assert.equal(parseLogLine("Filtering the log data using \"eventMessage CONTAINS ...\""), undefined);
	assert.equal(parseLogLine("{not json"), undefined);
});

test("violation log groups by command tag, dedupes and becomes ready on first line", async () => {
	const stdout = new PassThrough();
	const child = Object.assign(new EventEmitter(), { stdout, kill() {} });
	const log = startViolationLog("pi-sbx-ab", () => child);
	stdout.write("Filtering the log data using ...\n");
	await log.ready;
	for (const message of [
		"Sandbox: bash(1) deny(1) file-write-create /out/a\npi-sbx-ab-1",
		"Sandbox: bash(2) deny(1) file-write-data /out/a\npi-sbx-ab-1",
		"Sandbox: cat(3) deny(1) file-read-data /p/.env\npi-sbx-ab-2",
		"Sandbox: cat(3) deny(1) file-read-data /p/.env\npi-sbx-other-2",
	]) stdout.write(logLine(message) + "\n");
	assert.deepEqual((await log.take("pi-sbx-ab-1", 5)).map((v) => v.path), ["/out/a"]);
	assert.deepEqual((await log.take("pi-sbx-ab-1", 5)), []);
	assert.deepEqual((await log.take("pi-sbx-ab-2", 5)).map((v) => `${v.op} ${v.path}`), ["read /p/.env"]);
	log.stop();
});

test("pathsFromEperm: targets of 'Operation not permitted' lines, not the program or other lines", () => {
	const esptool = "A fatal error occurred: Could not open /dev/cu.usbserial-2110, the port is busy or doesn't exist.\n([Errno 1] could not open port /dev/cu.usbserial-2110: [Errno 1] Operation not permitted: '/dev/cu.usbserial-2110')";
	assert.ok(mentionsEperm(esptool));
	assert.deepEqual(pathsFromEperm(esptool), ["/dev/cu.usbserial-2110"]);
	assert.deepEqual(pathsFromEperm("/bin/bash: line 1: /Users/me/.zshrc: Operation not permitted"), ["/Users/me/.zshrc"]);
	assert.deepEqual(pathsFromEperm("Error: EPERM: operation not permitted, open '/Users/me/My Docs/a.txt'"), ["/Users/me/My Docs/a.txt"]);
	assert.deepEqual(pathsFromEperm("PermissionError: [Errno 1] Operation not permitted: '~/x'"), ["~/x"]);
	assert.deepEqual(pathsFromEperm("wrote /Users/me/out\nerror: Operation not permitted (os error 1)"), []);
	assert.equal(mentionsEperm("Permission denied: /x"), false);
});

test("describeViolations is concise and uses ~", () => {
	assert.equal(describeViolations([], "/Users/me"), undefined);
	const many = Array.from({ length: 12 }, (_, i) => ({ process: "bash", op: "write", operation: "file-write-create", path: `/Users/me/f${i}` }));
	const note = describeViolations(many, "/Users/me");
	assert.match(note, /- write ~\/f0 \(bash\)/);
	assert.match(note, /…and 2 more/);
});

import { linkSync } from "node:fs";
import { decideFileTool } from "../sandbox/policy.ts";

test("file tools: same policy as bash, plus hard links inside X ask", (t) => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-tools-")));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const project = join(base, "project");
	mkdirSync(project);
	writeFileSync(join(base, "outside"), "x");
	writeFileSync(join(project, "plain"), "x");
	linkSync(join(base, "outside"), join(project, "alias"));
	const r = buildRules({ root: project, home: "/Users/nobody", tmpDirs: [] });
	assert.equal(decideFileTool("write", join(project, "plain"), project, r, none), "allow");
	assert.equal(decideFileTool("write", join(project, "new.txt"), project, r, none), "allow");
	assert.equal(decideFileTool("write", join(project, "alias"), project, r, none), "ask");
	assert.equal(decideFileTool("read", join(project, "alias"), project, r, none), "allow");
	assert.equal(decideFileTool("write", join(base, "outside"), project, r, none), "ask");
	assert.equal(decideFileTool("write", "/Users/nobody/test", project, r, none), "ask");
	assert.equal(decideFileTool("write", join(project, "alias"), project, r, { read: [], write: [join(project, "alias")] }), "allow");
});

import { hideSecretLines } from "../sandbox/policy.ts";

test("grep output: secret file lines are hidden, others kept", () => {
	const text = ["src/a.ts:3: const KEY = process.env.KEY", ".env:1: KEY=abc123", "apps/api/.env.local-2- OTHER=x", "README.md-10- KEY docs", "", "[2 matches]"].join("\n");
	const { text: out, hidden } = hideSecretLines(text, root, (p) => read(p) === "ask");
	assert.equal(out, ["src/a.ts:3: const KEY = process.env.KEY", "README.md-10- KEY docs", "", "[2 matches]"].join("\n"));
	assert.deepEqual(hidden, [`${root}/.env`, `${root}/apps/api/.env.local`]);
});

import { loadSecrets, maskDeep, maskText, secretsIn } from "../sandbox/mask.ts";

test("secretsIn: dotenv values and key material, not plain config words", () => {
	const env = [
		"# comment",
		"export SERVICE_A=Fake-Value-001",
		'DB_URL="postgres://u:p4ss@db:5432/app"',
		"NODE_ENV=development",
		"HOST=localhost",
		"PORT=3000",
		"DEBUG=true",
		"SERVICE_B='fake_0000000000' # inline",
		"SHORT=Ab1",
		"PLAIN=abc123def # note",
	].join("\n");
	assert.deepEqual(secretsIn(env, ".env"), [
		{ value: "Fake-Value-001", label: "SERVICE_A" },
		{ value: "postgres://u:p4ss@db:5432/app", label: "DB_URL" },
		{ value: "fake_0000000000", label: "SERVICE_B" },
		{ value: "abc123def", label: "PLAIN" },
	]);
	// Armor lines are built at runtime so secret scanners do not flag this fake fixture.
	const armor = (edge) => `-----${edge} OPENSSH PRIVATE ${"KEY"}-----`;
	const key = `${armor("BEGIN")}\nFake0Key0Body0Line0Long0\nAAAA\n${armor("END")}\n`;
	assert.deepEqual(secretsIn(key, "id_ed25519"), [{ value: "Fake0Key0Body0Line0Long0", label: "id_ed25519" }]);
	assert.deepEqual(secretsIn("[default]\nprofile_value = Fake/Value/0000\n", "credentials"), [
		{ value: "Fake/Value/0000", label: "profile_value" },
	]);
	assert.deepEqual(secretsIn("bin\0ary", "cert.p12"), []);
});

test("maskText/maskDeep replace verbatim values, longest first", () => {
	const secrets = [
		{ value: "abc12345", label: "A" },
		{ value: "xxabc12345yy", label: "B" },
	];
	assert.equal(maskText("k=xxabc12345yy and abc12345", secrets), "k=«secret:B» and «secret:A»");
	assert.equal(maskText("nothing here", secrets), "nothing here");
	assert.deepEqual(maskDeep({ output: "abc12345", n: 1, list: ["xxabc12345yy"], nil: null }, secrets), {
		output: "«secret:A»",
		n: 1,
		list: ["«secret:B»"],
		nil: null,
	});
});

test("loadSecrets reads approved files and directories, caches by mtime", (t) => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-mask-")));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	writeFileSync(join(base, ".env"), "KEY=Secret123\n");
	mkdirSync(join(base, "ssh"));
	writeFileSync(join(base, "ssh", "id_rsa"), "MIIEowIBAAKCAQEAx1234567\n");
	const cache = new Map();
	assert.deepEqual(loadSecrets([join(base, ".env"), join(base, "ssh"), join(base, "missing")], cache).map((s) => s.label), ["KEY", "id_rsa"]);
	assert.equal(cache.size, 2);
});

test("/perms sandbox items: each opens only its own places, secrets and sensitive files stay asked", async () => {
	const { SANDBOX_ITEMS } = await import("../sandbox/policy.ts");
	const input = { root, home, tmpDirs: [] };
	const with_ = (items) => (op, path) => decide(op, path, buildRules(input, items), none);
	const cases = {
		toolchains: [
			"/opt/homebrew/Cellar/python@3.15/3.15.2/lib/python3.15/__pycache__/csv.cpython-315.pyc.123",
			"/opt/homebrew/.git/index.lock",
			"/opt/homebrew/var/homebrew/locks/x.lock",
			`${home}/.local/share/uv/tools/.lock`,
			`${home}/.pi/agent/settings.json.lock`,
			`${home}/.pi/agent/install/update.lock`,
		],
		plugins: [`${home}/Library/Audio/Plug-Ins/VST3/My.vst3`, `${home}/Library/Audio/Plug-Ins/Components/My.component`, `${home}/Music/Ableton/User Library/x.adv`],
		"nested-git": [`${root}/plugins/.git`, `${root}/plugins/JUCE/.git/config`, `${root}/plugins/JUCE/.git/hooks/pre-commit`, `${root}/plugins/JUCE/AGENTS.md`, `${root}/a/.gitmodules`],
		"outside-writes": [`${home}/Documents/x`, "/usr/local/bin/tool", `${home}/.cargo/env`],
	};
	for (const [item, paths] of Object.entries(cases)) {
		for (const path of paths) {
			assert.equal(write(path), "ask", `base: ${path}`);
			assert.equal(with_([item])("write", path), "allow", `${item}: ${path}`);
		}
	}
	assert.equal(with_(["toolchains"])("write", `${home}/Library/Audio/Plug-Ins/x`), "ask");
	assert.equal(with_(["plugins"])("write", "/opt/homebrew/x"), "ask");

	const all = with_(SANDBOX_ITEMS.map((i) => i.id));
	for (const path of [
		`${root}/.git`,
		`${root}/.git/hooks/pre-commit`,
		`${root}/.git/config`,
		`${root}/AGENTS.md`,
		`${root}/.pi/settings.json`,
		`${home}/.zshrc`,
		`${home}/.ssh/authorized_keys`,
		`${home}/.pi/agent/extensions/evil.ts`,
		`${home}/.pi/agent/sandbox.json`,
		`${home}/.config/gh/hosts.yml`,
		`${home}/Library/LaunchAgents/x.plist`,
		"/private/etc/hosts",
	]) assert.equal(all("write", path), "ask", path);
	for (const path of [`${root}/.env`, `${home}/.ssh/id_ed25519`, `${home}/.config/gh/hosts.yml`]) assert.equal(all("read", path), "ask", path);

	const profile = buildProfile(buildRules(input, ["nested-git", "toolchains"]), none, "t");
	assert.ok(profile.lastIndexOf("(allow file-write*") > profile.lastIndexOf("(deny file-write*"), "overrides come after protection");
	for (const r of [...buildRules(input, SANDBOX_ITEMS.map((i) => i.id)).writeOverride]) assert.doesNotMatch(r.re ?? "", /\\[dDwWsSbB]|\(\?|["\n]/);
});

test("protection never covers the project itself (Pi started inside ~/.pi)", () => {
	const r = buildRules({ root: `${home}/.pi/agent`, home, tmpDirs: [] });
	assert.equal(decide("write", `${home}/.pi/agent/extensions/x.ts`, r, none), "allow");
	assert.equal(decide("write", `${home}/.pi/other`, r, none), "ask");
});

test("session grants widen outside writes to a safe folder, otherwise stay exact", async () => {
	const { sessionGrantPath, coveringItems } = await import("../sandbox/policy.ts");
	const input = { root, home, tmpDirs: [] };
	const g = (path, op = "write") => sessionGrantPath(op, path, input);
	assert.equal(g(`${home}/Library/Audio/Plug-Ins/VST3`), `${home}/Library/Audio/Plug-Ins`);
	assert.equal(g(`${home}/.local/share/uv/tools/.tmpcA4c7t`), `${home}/.local/share/uv/tools`);
	assert.equal(g("/opt/homebrew/.git/index.lock"), "/opt/homebrew/.git");
	for (const path of [
		`${home}/.zshrc`, // parent is $HOME
		`${home}/Library/x`, // parent is a direct child of $HOME
		"/opt/x", // top-level
		`${home}/.pi/agent/settings.json.lock`, // protected folder
		`${home}/.config/gh/hosts.yml`,
		`${home}/dev/other`, // parent contains the project
		`${root}/AGENTS.md`, // inside the project
	]) assert.equal(g(path), path, path);
	assert.equal(g(`${home}/Documents/a/.env`, "read"), `${home}/Documents/a/.env`);
	// Devices: never all of /dev (or a subfolder of it), always the exact node.
	assert.equal(write("/dev/cu.usbserial-2110"), "ask");
	for (const path of ["/dev/cu.usbserial-2110", "/dev/tty.usbmodem1101", "/dev/disk4s1", "/dev/fd/9/x"]) assert.equal(g(path), path, path);

	assert.deepEqual(coveringItems([{ op: "write", path: "/opt/homebrew/x" }, { op: "write", path: `${home}/Library/Audio/Plug-Ins/VST3` }], input), ["toolchains", "plugins"]);
	assert.deepEqual(coveringItems([{ op: "write", path: `${root}/plugins/JUCE/.git` }], input), ["nested-git"]);
	assert.deepEqual(coveringItems([{ op: "write", path: `${home}/Documents/x` }], input), ["outside-writes"]);
	assert.equal(coveringItems([{ op: "write", path: `${root}/AGENTS.md` }], input), undefined);
	assert.equal(coveringItems([{ op: "write", path: `${home}/.zshrc` }], input), undefined);
	assert.equal(coveringItems([{ op: "read", path: `${home}/.ssh/id_rsa` }], input), undefined);
});
