// Lane B mock panels (file explorer): same shape as `fixtures` in visual-fixtures.mjs, so Wave 3 can
// `Object.assign(fixtures, laneBFixtures)` and scripts/visual-preview.mjs picks them up.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { jiti, keys } from './visual-fixtures.mjs';

// Minimal RGBA PNG writer (filter 0) for a deterministic picture.
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = buf => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8);
	out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
	return out;
};
export function sunsetPng(w = 96, h = 64) {
	const raw = Buffer.alloc(h * (1 + w * 4));
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const i = y * (1 + w * 4) + 1 + x * 4, t = y / (h - 1);
		const sun = (x - w * .62) ** 2 + (y - h * .55) ** 2 < (h * .22) ** 2;
		const sea = y > h * .68, wave = sea && (x + y * 3) % 11 < 2;
		const [r, g, b] = sun ? [255, 214, 96] : sea ? (wave ? [120, 170, 220] : [24, 60 + y, 120 + y]) : [40 + 200 * t, 30 + 90 * t, 110 - 40 * t];
		raw.set([r, g, b, x < 3 && y < 3 ? 0 : 255], i);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
	return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function demoProject() {
	const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-visual-')), 'demo-project');
	const files = {
		'README.md': '# Demo project\n\nA tiny tree for the explorer preview.\n',
		'docs/guide.md': '# Guide\n\nRetro **terminal** vibes.\n',
		'docs/images/sunset.png': sunsetPng(),
		'docs/images/notes.txt': 'not a picture',
		'src/app.ts': 'export const app = () => "hello";\n',
		'src/lib/util.ts': 'export const add = (a: number, b: number) => a + b;\n',
		'src/lib/deep/inner.ts': 'export {};\n',
		'src/main.ts': 'import { app } from "./app";\nconsole.log(app());\n',
		'package.json': '{ "name": "demo" }\n',
	};
	for (const [rel, body] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
		fs.writeFileSync(path.join(root, rel), body);
	}
	return root;
}

/** Open the real explorer on a demo tree, run `keys`, wait for any image decode, return the panel. */
async function openExplorer(host, theme, steps) {
	const { default: fileExplorer } = await jiti.import('../file-explorer.ts');
	const commands = new Map();
	fileExplorer({ registerShortcut() {}, registerCommand: (n, c) => commands.set(n, c), on() {}, events: { on() {}, emit() {} }, getSettings: () => ({}) });
	const root = demoProject();
	let component, focused = false;
	await commands.get('explorer').handler('', { mode: 'tui', cwd: root, ui: {
		notify() {}, getEditorText: () => '', pasteToEditor() {},
		custom(factory, options) {
			component = factory(host, theme, keys, () => {});
			options.onHandle({ isHidden: () => false, setHidden() {}, isFocused: () => focused, focus: () => { focused = true; }, unfocus: () => { focused = false; } });
			return new Promise(() => {});
		},
	} });
	for (const key of steps) component.handleInput(key);
	for (let i = 0; i < 400 && component.render(host.terminal.columns).join('\n').includes('Decoding image…'); i++) await new Promise(r => setTimeout(r, 5));
	return component;
}

const RIGHT = '\x1b[C', DOWN = '\x1b[B';
export const laneBFixtures = {
	// Tree guides + breadcrumb: docs/, docs/images/, src/, src/lib/, src/lib/deep/ open; cursor on src/lib/util.ts.
	explorer: (host, theme) => openExplorer(host, theme, [RIGHT, DOWN, RIGHT, DOWN, DOWN, DOWN, DOWN, RIGHT, DOWN, RIGHT, DOWN, RIGHT, DOWN, DOWN]),
	// Half-block picture: cursor on docs/images/sunset.png.
	'explorer-image': (host, theme) => openExplorer(host, theme, [RIGHT, DOWN, RIGHT, DOWN, DOWN]),
};
