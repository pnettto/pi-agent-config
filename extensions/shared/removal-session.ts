import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

// Session approvals themselves live in shared/perms.ts. This object records the
// backend (sandboxed or not) and acts as a token: lifecycle resets replace it,
// so dialogs that were pending across a reset cannot grant anything.
type RemovalSession = { sandboxed: boolean };
// Pi loads extensions with jiti moduleCache:false. A process-local registry is
// needed so both gates see the same token even when this module is loaded twice.
const key = Symbol.for("pi.extensions.removal-session.v2");
const registry = globalThis as typeof globalThis & { [key]?: Map<string, RemovalSession> };
const sessions = registry[key] ??= new Map<string, RemovalSession>();

export function removalSession(ctx: Pick<ExtensionContext, "sessionManager">): RemovalSession {
	const id = ctx.sessionManager.getSessionId();
	let state = sessions.get(id);
	if (!state) sessions.set(id, state = { sandboxed: false });
	return state;
}

// Keep backend identity across other extensions' lifecycle resets, regardless
// of handler order. Only Gondolin opts in after VM startup and clears on shutdown.
export function resetRemovalSession(ctx: Pick<ExtensionContext, "sessionManager">, sandboxed = removalSession(ctx).sandboxed): void {
	sessions.set(ctx.sessionManager.getSessionId(), { sandboxed });
}
