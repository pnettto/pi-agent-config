/**
 * Secret masking. After the user approves reading a secret file, its values are
 * known here and replaced by «secret:NAME» in every tool result, so the agent can
 * use the file (e.g. a command that loads .env) without the keys entering the
 * model context. Best effort: verbatim values only, not encoded/transformed ones.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

export interface Secret {
	value: string;
	label: string;
}

export type SecretCache = Map<string, { mtimeMs: number; secrets: Secret[] }>;

const MAX_FILE_BYTES = 256 * 1024;
const KEY_VALUE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*[=:]\s*(.*?)\s*$/;

/** Plain words like "localhost" or "development" are config, not secrets; masking them is noise. */
function looksSecret(value: string): boolean {
	return value.length >= 8 && !/^[a-z]+$/.test(value) && !/^(true|false|null)$/i.test(value);
}

function unquote(value: string): string {
	const quoted = /^(["'`])(.*)\1(\s+#.*)?$/.exec(value);
	return quoted ? quoted[2] : value.replace(/\s+#.*$/, "");
}

/** Values worth masking in one file: KEY=VALUE values, otherwise long lines (keys, tokens). */
export function secretsIn(text: string, name: string): Secret[] {
	if (text.includes("\0")) return []; // binary (e.g. .p12): no meaningful text to match
	const secrets: Secret[] = [];
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("-----") || /^\[.*\]$/.test(trimmed)) continue;
		const pair = KEY_VALUE.exec(line);
		if (pair) {
			const value = unquote(pair[2]);
			if (looksSecret(value)) secrets.push({ value, label: pair[1] });
		} else if (trimmed.length >= 16) {
			secrets.push({ value: trimmed, label: name });
		}
	}
	return secrets;
}

/** Secrets from approved files; a directory contributes its direct regular files. */
export function loadSecrets(paths: string[], cache: SecretCache = new Map()): Secret[] {
	const files = paths.flatMap((path) => {
		try {
			return statSync(path).isDirectory() ? readdirSync(path).map((name) => join(path, name)) : [path];
		} catch {
			return [];
		}
	});
	const all: Secret[] = [];
	for (const file of files) {
		try {
			const stat = statSync(file);
			if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
			let entry = cache.get(file);
			if (!entry || entry.mtimeMs !== stat.mtimeMs) {
				entry = { mtimeMs: stat.mtimeMs, secrets: secretsIn(readFileSync(file, "utf8"), basename(file)) };
				cache.set(file, entry);
			}
			all.push(...entry.secrets);
		} catch {}
	}
	return all;
}

/** Replace every occurrence, longest values first so overlapping secrets mask fully. */
export function maskText(text: string, secrets: Secret[]): string {
	let masked = text;
	for (const { value, label } of [...secrets].sort((a, b) => b.value.length - a.value.length)) {
		if (masked.includes(value)) masked = masked.split(value).join(`«secret:${label}»`);
	}
	return masked;
}

/** Mask all strings inside a JSON-like value (structured tool output). */
export function maskDeep<T>(value: T, secrets: Secret[]): T {
	if (typeof value === "string") return maskText(value, secrets) as T;
	if (Array.isArray(value)) return value.map((item) => maskDeep(item, secrets)) as T;
	if (value && typeof value === "object") {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, maskDeep(item, secrets)])) as T;
	}
	return value;
}
