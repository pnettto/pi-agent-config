/**
 * Linux native bindings for host-installed node_modules.
 *
 * The workspace's node_modules were installed on the host (macOS), so packages
 * that ship per-platform binaries (rolldown, lightningcss, esbuild, sharp,
 * tsgo, ...) only have the darwin build. The guest is Alpine (linux, musl), so
 * vitest/vite/tsc fail with "Cannot find native binding".
 *
 * npm lockfiles list every platform's optional package, so we:
 *   1. read package-lock.json files in the workspace and pick the linux/arm64
 *      (musl-compatible) entries that aren't installed on the host;
 *   2. give each one a host cache dir keyed by name@version
 *      (<cache>/linux-node-bindings/...), mounted into the guest exactly where
 *      Node looks for it (/workspace/.../node_modules/<name>);
 *   3. fill empty cache dirs from inside the guest (`npm pack`, checked
 *      against the lockfile integrity), so the host never runs or unpacks them.
 *
 * The host's node_modules is never modified. Mounts are fixed at VM start, so a
 * lockfile change needs a new session.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export type NativeBinding = {
	name: string;
	version: string;
	integrity?: string;
	/** Host cache dir that holds the unpacked package. */
	hostDir: string;
	/** Path relative to the workspace root, e.g. app/node_modules/@rolldown/binding-linux-arm64-musl. */
	workspacePath: string;
};

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".wrangler", ".svelte-kit", ".next"]);
const MAX_DEPTH = 3;
const GUEST_CPU = "arm64";

function findLockfiles(root: string, depth = 0, found: string[] = []): string[] {
	let entries;
	try {
		entries = readdirSync(root, { withFileTypes: true });
	} catch {
		return found;
	}
	for (const entry of entries) {
		if (entry.isFile() && entry.name === "package-lock.json") found.push(path.join(root, entry.name));
		else if (entry.isDirectory() && depth < MAX_DEPTH && !SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) {
			findLockfiles(path.join(root, entry.name), depth + 1, found);
		}
	}
	return found;
}

// glibc-only packages whose lockfile entries don't say so (and are large).
const GLIBC_ONLY = /^@cloudflare\/workerd-/;

function runsInGuest(name: string, meta: { os?: string[]; cpu?: string[]; libc?: string[] }): boolean {
	if (!meta.os?.includes("linux") || !meta.cpu?.includes(GUEST_CPU) || GLIBC_ONLY.test(name)) return false;
	if (meta.libc) return meta.libc.includes("musl");
	// Older lockfiles omit libc; fall back to the naming convention.
	return !/(^|[-_/])gnu($|[-_])|glibc/.test(name);
}

// "app/node_modules/a/node_modules/@scope/pkg" -> "@scope/pkg"
function packageName(key: string): string {
	return key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
}

/** Linux bindings the workspace needs that aren't installed on the host. */
export function findNativeBindings(workspace: string, cacheDir: string): NativeBinding[] {
	const bindings = new Map<string, NativeBinding>();
	for (const lockfile of findLockfiles(workspace)) {
		let lock: { packages?: Record<string, any> };
		try {
			lock = JSON.parse(readFileSync(lockfile, "utf8"));
		} catch {
			continue;
		}
		const base = path.dirname(lockfile);
		for (const [key, meta] of Object.entries(lock.packages ?? {})) {
			if (!key.includes("node_modules/") || !meta?.version || meta.link) continue;
			const name = packageName(key);
			if (!runsInGuest(name, meta)) continue;
			const hostPath = path.join(base, key);
			// Skip if already installed, or if the project's node_modules isn't
			// installed at all (mounting into it would fake a node_modules dir).
			const modulesDir = hostPath.slice(0, hostPath.lastIndexOf(`${path.sep}node_modules${path.sep}`) + "/node_modules".length);
			if (existsSync(hostPath) || !existsSync(modulesDir)) continue;
			const workspacePath = path.relative(workspace, hostPath).split(path.sep).join("/");
			bindings.set(workspacePath, {
				name,
				version: meta.version,
				integrity: meta.integrity,
				hostDir: path.join(cacheDir, `${name.replace("/", "+")}@${meta.version}`),
				workspacePath,
			});
		}
	}
	const list = [...bindings.values()];
	for (const binding of list) mkdirSync(binding.hostDir, { recursive: true });
	return list;
}

/**
 * Guest-side script that fills empty binding dirs. Runs with node inside the
 * VM; reports one line per failure and exits 0 so startup never breaks.
 */
export function guestInstallScript(bindings: { spec: string; dest: string; integrity?: string }[]): string {
	return `
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
for (const b of ${JSON.stringify(bindings)}) {
  if (fs.existsSync(path.join(b.dest, "package.json"))) continue;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "binding-"));
  try {
    const out = JSON.parse(execFileSync("npm", ["pack", "--json", "--prefer-offline", b.spec], { cwd: tmp, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
    const tgz = path.join(tmp, out[0].filename);
    if (b.integrity) {
      const [algo, expected] = b.integrity.split(" ")[0].split(/-(.*)/s);
      const actual = createHash(algo).update(fs.readFileSync(tgz)).digest("base64");
      if (actual !== expected) throw new Error("integrity mismatch");
    }
    execFileSync("tar", ["xzf", tgz, "-C", b.dest, "--strip-components=1", "--no-same-owner"]);
  } catch (e) {
    console.log(b.spec + ": " + String(e.message || e).split("\\n")[0]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
`;
}
