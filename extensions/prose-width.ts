import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";
import { aroundMarkdownRender } from "./shared/markdown-render";

// Experimental Pi 1.5.2 adapter: there is no public Markdown width hook.
// Patch only in memory; restore on shutdown/reload. Never rewrite messages.
export default function proseWidth(pi: ExtensionAPI) {
	const assistants = new WeakSet<object>();
	let rendering: object | undefined;
	let restore: (() => void) | undefined;

	pi.registerMarkdownTransformer((text) => {
		if (rendering) assistants.add(rendering);
		return text;
	}, { messageTypes: ["assistant", "assistant-thinking"] });

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui" || restore) return;
		const configured = (pi.getSettings() as any).extensionPreferences?.["prose-width"]?.columns;
		if (configured === "off") return;
		const maxColumns = typeof configured === "number" && Number.isInteger(configured) && configured >= 20 && configured <= 240
			? configured : 80;
		// renderBlock is intentionally private/version-specific; fail closed if absent.
		const proto = Markdown.prototype as any;
		const originalBlock = proto.renderBlock;
		if (typeof originalBlock !== "function") {
			ctx.ui.notify("Prose width disabled: Markdown renderer changed.", "warning");
			return;
		}
		const restoreRender = aroundMarkdownRender(originalRender => function (this: Markdown, width: number) {
			const previous = rendering;
			rendering = this;
			try {
				return originalRender.call(this, width);
			} finally {
				rendering = previous;
			}
		});
		function renderBlock(this: any, block: any, token: any, next: any, width: number, contentWidth: number) {
			const limited = assistants.has(this) && token.type !== "code" && token.type !== "table";
			const columns = limited ? Math.min(maxColumns, contentWidth) : contentWidth;
			originalBlock.call(this, block, token, next, width - contentWidth + columns, columns);
			// The outer cache is keyed by terminal width, not the capped block width.
			block.width = width;
		}
		proto.renderBlock = renderBlock;
		restore = () => {
			restoreRender();
			if (proto.renderBlock === renderBlock) proto.renderBlock = originalBlock;
		};
	});

	pi.on("session_shutdown", () => {
		restore?.();
		restore = undefined;
	});
}
