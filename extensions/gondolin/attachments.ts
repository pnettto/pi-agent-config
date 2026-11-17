import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { ExtensionContext, InputEvent } from "@earendil-works/pi-coding-agent";
import type { VM } from "@earendil-works/gondolin";

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 40 * 1024 * 1024;
const MAX_IMAGES = 8;

// Match explicit absolute image paths, including macOS drag escapes and raw clipboard spaces.
// No shell evaluation, globbing, environment interpolation, or host directory traversal/listing.
export function imagePaths(text: string) {
	const pattern = /(^|[\s("'`@])((?:\/(?:\\[^\r\n]|[^\r\n"'`<>\\])*?)\.(?:png|jpe?g|gif|webp))(?=$|[\s"'`),;\]])/gim;
	return [...text.matchAll(pattern)].map((match) => ({
		start: match.index! + match[1].length,
		end: match.index! + match[0].length,
		path: match[2].replace(/\\([^\r\n])/g, "$1"),
	}));
}

function imageExtension(bytes: Buffer): string | undefined {
	if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
	if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpg";
	if (["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))) return "gif";
	if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "webp";
	return undefined;
}

async function readImage(filePath: string) {
	// Refuse final symlinks and special files; bound allocation even if a file grows after stat.
	const file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const stat = await file.stat();
		if (!stat.isFile() || stat.size === 0 || stat.size > MAX_IMAGE_BYTES) {
			throw new Error("Expected a regular image file between 1 byte and 20 MiB");
		}
		const bytes = Buffer.alloc(stat.size + 1);
		let length = 0;
		while (length < bytes.length) {
			const result = await file.read(bytes, length, bytes.length - length, null);
			if (!result.bytesRead) break;
			length += result.bytesRead;
		}
		if (length > stat.size) throw new Error("Image changed while being imported; try again");
		const data = bytes.subarray(0, length);
		const extension = imageExtension(data);
		if (!extension) throw new Error("Not a supported PNG, JPEG, GIF, or WebP image");
		return { data, extension };
	} finally {
		await file.close();
	}
}

export function createImageInputHandler(ensureVm: (ctx: ExtensionContext) => Promise<VM>) {
	return async (event: InputEvent, ctx: ExtensionContext) => {
		// Only human terminal input may cause host reads. Never import model/extension/RPC text.
		if (event.source !== "interactive" || ctx.mode !== "tui") return { action: "continue" as const };
		const matches = imagePaths(event.text).filter((match) =>
			!match.path.startsWith("/tmp/pi-attachments.") && !match.path.startsWith("/workspace/"),
		);
		if (!matches.length) return { action: "continue" as const };
		try {
			const unique = [...new Set(matches.map((match) => match.path))];
			if (unique.length > MAX_IMAGES) throw new Error("Import at most 8 images per prompt");
			const images = new Map<string, Awaited<ReturnType<typeof readImage>>>();
			let total = 0;
			for (const filePath of unique) {
				const image = await readImage(filePath);
				total += image.data.length;
				if (total > MAX_TOTAL_BYTES) throw new Error("Images exceed the 40 MiB per-prompt limit");
				images.set(filePath, image);
			}
			const vm = await ensureVm(ctx);
			const directory = await vm.exec(["mktemp", "-d", "/tmp/pi-attachments.XXXXXXXXXX"]);
			const root = directory.stdout.trim();
			if (directory.exitCode !== 0 || !/^\/tmp\/pi-attachments\.[A-Za-z0-9]+$/.test(root)) {
				throw new Error("Could not create a private attachment directory in Gondolin");
			}
			const paths = new Map<string, string>();
			for (const [filePath, image] of images) {
				const target = `${root}/${paths.size + 1}.${image.extension}`;
				await vm.fs.writeFile(target, image.data);
				paths.set(filePath, target);
			}
			let text = event.text;
			for (const match of matches.reverse()) {
				text = text.slice(0, match.start) + paths.get(match.path)! + text.slice(match.end);
			}
			ctx.ui.notify(`Imported ${images.size} image(s) into Gondolin`, "info");
			return { action: "transform" as const, text, images: event.images };
		} catch (error) {
			ctx.ui.notify(`Screenshot import failed: ${error instanceof Error ? error.message : error}`, "error");
			// Do not send an inaccessible host path to the model after a failed transfer.
			if (ctx.isIdle()) ctx.ui.setEditorText(event.text);
			return { action: "handled" as const };
		}
	};
}
