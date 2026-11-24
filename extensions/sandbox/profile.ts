/**
 * Policy → macOS Seatbelt profile for `sandbox-exec -p`. Pure string building.
 *
 * Seatbelt applies the last matching rule, so the order below mirrors decide():
 * default deny for writes, allowed places, protected paths inside them, then
 * grants and enabled /perms overrides on top. Reads are allowed except secrets
 * (contents only; stat/ls still work so existence checks don't trigger prompts).
 * Every deny carries `tag` so violations in the system log can be attributed to
 * one command.
 */

import type { Grants, Rule, Rules } from "./policy.ts";

function quote(text: string): string {
	if (/["\n\r\0]/.test(text)) throw new Error(`Unsupported character in sandbox path: ${JSON.stringify(text)}`);
	return `"${text.replace(/\\/g, "\\\\")}"`;
}

function filter(rule: Rule): string {
	switch (rule.kind) {
		case "subpath":
			return `(subpath ${quote(rule.path)})`;
		case "literal":
			return `(literal ${quote(rule.path)})`;
		case "regex":
			// #"..." is a raw string: backslashes pass through to the regex engine.
			if (/["\n\r\0]/.test(rule.re)) throw new Error(`Unsupported character in sandbox regex: ${rule.re}`);
			return `(regex #"${rule.re}")`;
	}
}

function rule(action: "allow" | "deny", op: string, rules: Rule[], tag?: string): string[] {
	if (rules.length === 0) return []; // a rule without filters would match every path
	const message = tag ? [`  (with message ${quote(tag)})`] : [];
	return [`(${action} ${op}`, ...rules.map((r) => `  ${filter(r)}`), ...message, ")"];
}

export function buildProfile(rules: Rules, grants: Grants, tag: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(tag)) throw new Error(`Invalid sandbox tag: ${tag}`);
	const subpaths = (paths: string[]) => paths.map((path): Rule => ({ kind: "subpath", path }));
	return [
		"(version 1)",
		"(allow default)",
		`(deny file-write* (with message ${quote(tag)}))`,
		...rule("allow", "file-write*", rules.writeAllow),
		...rule("deny", "file-write*", rules.writeProtect, tag),
		...rule("allow", "file-write*", [...rules.writeOverride, ...subpaths(grants.write)]),
		...rule("deny", "file-read-data", rules.readProtect, tag),
		...rule("allow", "file-read-data", [...rules.readExceptions, ...subpaths(grants.read)]),
		"",
	].join("\n");
}

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export function shellQuote(text: string): string {
	return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** Shell command line that replaces Pi's shell with the sandboxed one. */
export function wrapCommand(command: string, profile: string): string {
	return `exec ${SANDBOX_EXEC} -p ${shellQuote(profile)} /bin/bash -c ${shellQuote(command)}`;
}
