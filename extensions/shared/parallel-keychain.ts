/** Host-only Parallel credentials. Never use Pi tools/logging for secret-bearing I/O. */
import { execFile } from "node:child_process";
import { homedir, userInfo } from "node:os";

export const KEYCHAIN_SERVICE = "pi-parallel";

/** Standard Additions only: no JXA/Objective-C/Security.framework bridge.
 * Secret-bearing stdout goes ONLY to our private subprocess capture, never Pi tools.
 * Cancellation and numeric error codes are separate from the key: a pasted key
 * named "cancelled" must not be mistaken for clicking Cancel.
 */
export const KEYCHAIN_SETUP_SCRIPT = `
try
  set answer to display dialog "Enter your Parallel API key from https://platform.parallel.ai. It will be saved in your macOS Keychain, not in chat or config files." with title "Pi - Parallel setup" default answer "" buttons {"Cancel", "Save"} default button "Save" cancel button "Cancel" giving up after 120 with hidden answer
  if gave up of answer then return "cancelled"
  return "key:" & (text returned of answer)
on error number errorNumber
  if errorNumber is -128 then return "cancelled"
  return "dialog-error:" & (errorNumber as text)
end try
`;

/** security -i accepts commands on stdin, not via a shell. Its documented -X
 * option accepts UTF-8 password bytes as hex, eliminating secret quoting/injection.
 * Keep the whole command below Apple's fixed 4096-byte interactive line buffer.
 * Source: apple-oss-distributions/Security, SecurityTool/macOS/security.c + keychain_add.c.
 */
export function buildKeychainInput(key: string, account: string): string {
	if (!key || key.length > 4096 || /[\x00-\x20\x7f-\x9f]/.test(key))
		throw new Error("No valid Parallel key was entered. Run /web-search setup to try again.");
	if (!account || /[\x00-\x1f\x7f-\x9f]/.test(account))
		throw new Error("Could not identify a valid macOS Keychain account.");
	const quotedAccount = '"' + account.replace(/[\\"]/g, "\\$&") + '"';
	const input = `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${quotedAccount} -X ${Buffer.from(key, "utf8").toString("hex")}\n`;
	if (Buffer.byteLength(input, "utf8") > 4000)
		throw new Error("Parallel key is too long for the secure Keychain writer. No Keychain write was attempted.");
	return input;
}

type PrivateRun = (command: string, args: string[], signal?: AbortSignal, timeout?: number, input?: string) => Promise<{ code: number | undefined; stdout: string }>;

/** Captures private stdout; discards stderr/raw errors. Input never enters argv,
 * environment, a shell, a temp file, or Pi's tool-execution/session logging.
 */
export const runPrivate: PrivateRun = (command, args, signal, timeout = 30_000, input) => new Promise((resolve) => {
	const child = execFile(command, args, {
		encoding: "utf8", signal, timeout, maxBuffer: 16_384,
		env: { PATH: "/usr/bin:/bin", HOME: homedir(), LANG: "en_US.UTF-8" },
	}, (error, stdout) => resolve({ code: error ? (typeof error.code === "number" ? error.code : undefined) : 0, stdout: error ? "" : stdout }));
	// The child may fail or be cancelled before it consumes stdin (EPIPE).
	child.stdin?.on("error", () => {});
	child.stdin?.end(input);
});

function exitCode(code: number | undefined): string {
	return Number.isSafeInteger(code) ? String(code) : "unavailable";
}

export function createParallelCredentials(options: {
	platform?: string; account?: string; envKey?: () => string | undefined; run?: PrivateRun;
} = {}) {
	const platform = options.platform ?? process.platform;
	const account = options.account ?? userInfo().username;
	const envKey = options.envKey ?? (() => process.env.PARALLEL_API_KEY);
	const run = options.run ?? runPrivate;
	let loaded = false;
	let stored: string | undefined;
	let pending: Promise<boolean> | undefined;
	let lookup: Promise<void> | undefined;
	let source = "missing";

	async function load(signal?: AbortSignal): Promise<void> {
		let result;
		try { result = await run("/usr/bin/security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"], signal); }
		catch { throw new Error("Could not read the Parallel Keychain item. Unlock Keychain or run /web-search setup."); }
		signal?.throwIfAborted();
		// security exits 44 for errSecItemNotFound (-25300). Don't mistake denied
		// access/locked Keychain/command failure for a missing key and overwrite it.
		if (result.code !== 0 && result.code !== 44)
			throw new Error(`Could not read the Parallel Keychain item (security exit ${exitCode(result.code)}). Unlock Keychain or run /web-search setup.`);
		stored = result.code === 0 ? result.stdout.trim() : undefined;
		if (result.code === 0 && (!stored || stored.length > 4096 || /[\x00-\x20\x7f-\x9f]/.test(stored)))
			throw new Error("The Parallel Keychain item is empty or invalid. Run /web-search setup.");
		loaded = true;
	}

	async function get(signal?: AbortSignal): Promise<string | undefined> {
		signal?.throwIfAborted();
		if (platform === "darwin" && !loaded) {
			if (!lookup) lookup = load(signal).finally(() => { lookup = undefined; });
			await lookup;
			signal?.throwIfAborted();
		}
		const key = stored || envKey()?.trim() || undefined;
		source = stored ? "Keychain" : key ? "environment" : "missing";
		return key;
	}

	async function performSetup(signal?: AbortSignal): Promise<boolean> {
		if (platform !== "darwin") throw new Error("Native /web-search setup requires macOS. Set PARALLEL_API_KEY before starting Pi on this platform.");
		signal?.throwIfAborted();
		let result;
		try { result = await run("/usr/bin/osascript", ["-e", KEYCHAIN_SETUP_SCRIPT], signal, 150_000); }
		catch { throw new Error("Parallel setup failed at the native password dialog. Check macOS dialog permissions, then run /web-search setup."); }
		signal?.throwIfAborted();
		const response = result.stdout.replace(/\r?\n$/, "");
		if (result.code !== 0)
			throw new Error(`Parallel setup failed at the native password dialog (osascript exit ${exitCode(result.code)}). Check macOS dialog permissions, then run /web-search setup.`);
		if (response === "cancelled") return false;
		const dialogError = response.match(/^dialog-error:(-?\d{1,8})$/);
		if (dialogError) throw new Error(`Parallel native password dialog failed (AppleScript error ${dialogError[1]}). Check macOS dialog permissions, then run /web-search setup.`);
		if (!response.startsWith("key:")) throw new Error("Parallel password dialog returned an unexpected response. No key was saved.");
		const key = response.slice(4).trim();
		const input = buildKeychainInput(key, account);
		signal?.throwIfAborted();
		let written;
		try { written = await run("/usr/bin/security", ["-i"], signal, 30_000, input); }
		catch { throw new Error("Parallel setup failed at the Keychain write. Unlock your login Keychain, then run /web-search setup."); }
		signal?.throwIfAborted();
		if (written.code !== 0)
			throw new Error(`Parallel setup failed at the Keychain write (security exit ${exitCode(written.code)}). Unlock your login Keychain, then run /web-search setup.`);
		// Finish any older lookup before invalidating it, so it cannot overwrite
		// the newly saved key after our read-back completes.
		await lookup?.catch(() => {});
		signal?.throwIfAborted();
		loaded = false;
		stored = undefined;
		try { await get(signal); }
		catch {
			signal?.throwIfAborted();
			throw new Error("Parallel Keychain write could not be verified: read-back failed. Check Keychain access before retrying /web-search setup.");
		}
		if (stored !== key) throw new Error("Parallel Keychain write could not be verified: saved key did not match read-back. Check Keychain access before retrying /web-search setup.");
		return true;
	}

	return {
		supported: platform === "darwin",
		get source() { return source; },
		get,
		setup(signal?: AbortSignal): Promise<boolean> {
			// Concurrent missing-key/401 failures and manual setup share one dialog.
			if (!pending) pending = performSetup(signal).finally(() => { pending = undefined; });
			return pending;
		},
	};
}
