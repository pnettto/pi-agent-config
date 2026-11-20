/**
 * Start Guard — refuses to run Pi outside ~/folder/project (or deeper) in your real home.
 * Home itself, its immediate children, ancestors and anywhere outside home are blocked.
 * Symlinks are resolved; $HOME is ignored. Only an explicit --no-vm option bypasses it.
 * Runs when the extension loads, i.e. at startup and on pull + restart.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { relative, isAbsolute, sep } from "node:path";

// Pi options which consume the next token (that token may be "--no-vm").
// NOTE: keep in sync with the identical list in scripts/pi-launcher.py.
const VALUE_OPTIONS = new Set(
	`--provider --model --api-key --system-prompt --append-system-prompt --name -n --session --session-id
--fork --session-dir --models --tools -t --exclude-tools -xt --thinking --export --extension -e --skill
--prompt-template --theme --mode --use-theme`.split(/\s+/),
);

export function bypassRequested(args: string[]): boolean {
	let skip = false;
	for (const arg of args) {
		if (skip) { skip = false; continue; }
		if (arg === "--") break;
		if (arg === "--no-vm") return true;
		if (VALUE_OPTIONS.has(arg)) skip = true;
	}
	return false;
}

export function locationAllowed(cwd: string, home: string): boolean {
	try {
		const rel = relative(realpathSync(home), realpathSync(cwd));
		if (!rel || rel.startsWith("..") || isAbsolute(rel)) return false;
		return rel.split(sep).length >= 2;
	} catch {
		return false;
	}
}

export default function (_pi: ExtensionAPI) {
	if (bypassRequested(process.argv.slice(2))) return;
	if (locationAllowed(process.cwd(), userInfo().homedir)) return;
	console.error(
		"Start guard: location blocked. Start Pi inside your home at ~/folder/project or deeper, " +
			"or explicitly use --no-vm. Symlinks use their real location.",
	);
	process.exit(1);
}
