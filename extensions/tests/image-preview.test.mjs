// Lane B: pure-JS PNG/JPEG decoders, half-block renderer and background loader (shared/image-preview.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { jiti, strip, tui } from './visual-fixtures.mjs';

const images = await jiti.import('../shared/image-preview.ts');
const decoder = images.imagePreviewDecoder(zlib);

// 32×32 quadrants (#e03020 #20c040 / #2040e0 #f0f0f0) encoded by ImageMagick / libjpeg-turbo.
const JPEG = {
  'q-base': '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAAgACADASIAAhEBAxEB/8QAFwABAQEBAAAAAAAAAAAAAAAAAAcICf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAXAQADAQAAAAAAAAAAAAAAAAAHCAkC/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AmQANHtVIBpFdmcBUYbnb4Ajgmv/Z',
  'q-prog': '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wgARCAAgACADASIAAhEBAxEB/8QAFwABAQEBAAAAAAAAAAAAAAAAAAYHCP/EABcBAAMBAAAAAAAAAAAAAAAAAAYHCAH/2gAMAwEAAhADEAAAAZgBj2qRsV5mKjN+3wjif//EABQQAQAAAAAAAAAAAAAAAAAAAED/2gAIAQEAAQUCB//EABQRAQAAAAAAAAAAAAAAAAAAACD/2gAIAQMBAT8BH//EABQRAQAAAAAAAAAAAAAAAAAAACD/2gAIAQIBAT8BH//EABQQAQAAAAAAAAAAAAAAAAAAAED/2gAIAQEABj8CB//EABQQAQAAAAAAAAAAAAAAAAAAAED/2gAIAQEAAT8hB//aAAwDAQACAAMAAAAQ/wD/APz/xAAUEQEAAAAAAAAAAAAAAAAAAAAg/9oACAEDAQE/EB//xAAUEQEAAAAAAAAAAAAAAAAAAAAg/9oACAECAQE/EB//xAAUEAEAAAAAAAAAAAAAAAAAAABA/9oACAEBAAE/EAf/2Q==',
  'q-gray': '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAAgACABAREA/8QAFwABAQEBAAAAAAAAAAAAAAAAAAgJB//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8A4UKtEpCrRFQ3IGG43IH/2Q==',
  'q-rst': '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wgARCAAgACADAREAAhEBAxEB/8QAFwAAAwEAAAAAAAAAAAAAAAAAAgYHCP/EABYBAQEBAAAAAAAAAAAAAAAAAAYHAP/dAAQAAf/aAAwDAQACEAMQAAABWBl2/9BYGXb/0SGyH//SIbIf/9NYGXb/1FgZdv/VIbIf/9Yhsh//15rcTH//0JrcTH//0dK7f//S0rt//9Oa3Ex//9Sa3Ex//9XSu3//1tK7f//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAQUCf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//Xf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQMBAT8Bf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//Xf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIBAT8Bf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//Xf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEABj8Cf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//Xf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAT8hf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//Xf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//aAAwDAQACAAMAAAAQ/wD/0P8A/9H/AP/S/wD/0/8A/9T/AP/V/wD/1v8A/9f/AP/Q/wD/0Z//0p//0/8A/9T/AP/Vn//Wn//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQMBAT8Qf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//Xf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIBAT8Qf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//Xf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAT8Qf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//Xf//Qf//Rf//Sf//Tf//Uf//Vf//Wf//Z',
  'q-cmyk': '/9j/7gAOQWRvYmUAZAAAAAAC/9sAQwACAQEBAQECAQEBAgICAgIEAwICAgIFBAQDBAYFBgYGBQYGBgcJCAYHCQcGBggLCAkKCgoKCgYICwwLCgwJCgoK/9sAQwECAgICAgIFAwMFCgcGBwoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoK/8AAFAgAIAAgBAERAAIRAQMRAQQRAP/EABkAAQEAAwEAAAAAAAAAAAAAAAAIBwkKBv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAYAQEAAwEAAAAAAAAAAAAAAAAACAkKBf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAOBAEAAhEDEQQAAD8A9wlYpnbgABCbsNhCfwBdjjse6gABCbsNhCfwBtkZt0E1AADlPXCI9sgADqwU9pCMfgDlPXCI9sgAD//Z',
  'q-std': '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAAgACADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDzKiiivxo/u09Soooqj/Fc+Z6KKK/1GP24/b6iiiv4cP00/9k=',
  'q-arith': '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/yQARCAAgACADASIAAhEBAxEB/8wACgAQEAUBEBEF/9oADAMBAAIRAxEAPwD+UneDsjWBiL4nbY84Iajy8t0PEP/Z',
};
const QUADS = [[4, 4, [224, 48, 32]], [20, 4, [32, 192, 64]], [4, 20, [32, 64, 224]], [20, 20, [240, 240, 240]]];

// ---------- tiny PNG encoder (all colour types, bit depths, filters 0–4, Adam7) ----------
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = buf => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); Buffer.from(data).copy(out, 8);
	out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
	return out;
};
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
function encodePng({ w, h, ctype, depth, interlace = 0, palette, trns, sample }) {
	const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype], bitsPP = channels * depth, bpp = Math.max(1, bitsPP >> 3);
	const raw = [];
	let filterType = 0;
	for (const [x0, y0, dx, dy] of interlace ? ADAM7 : [[0, 0, 1, 1]]) {
		const pw = Math.ceil((w - x0) / dx), ph = Math.ceil((h - y0) / dy);
		if (pw <= 0 || ph <= 0) continue;
		const stride = Math.ceil(pw * bitsPP / 8);
		let prev = new Uint8Array(stride);
		for (let r = 0; r < ph; r++) {
			const line = new Uint8Array(stride);
			for (let i = 0; i < pw; i++) {
				const s = sample(x0 + i * dx, y0 + r * dy);
				for (let c = 0; c < channels; c++) {
					if (depth === 16) { line[(i * channels + c) * 2] = s[c] >> 8; line[(i * channels + c) * 2 + 1] = s[c] & 255; }
					else if (depth === 8) line[i * channels + c] = s[c];
					else line[(i * depth) >> 3] |= s[0] << (8 - depth - ((i * depth) & 7));
				}
			}
			const ft = filterType++ % 5, out = new Uint8Array(stride);
			for (let i = 0; i < stride; i++) {
				const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
				const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
				const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][ft];
				out[i] = (line[i] - pred) & 255;
			}
			raw.push(ft, ...out);
			prev = line;
		}
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = depth; ihdr[9] = ctype; ihdr[12] = interlace;
	return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', ihdr),
		...(palette ? [chunk('PLTE', palette)] : []), ...(trns ? [chunk('tRNS', trns)] : []),
		chunk('IDAT', zlib.deflateSync(Buffer.from(raw))), chunk('IEND', Buffer.alloc(0))]);
}

test('PNG: every colour type and bit depth, all filters, Adam7 and tRNS decode exactly', () => {
	const w = 13, h = 7;
	const cases = [];
	for (const depth of [1, 2, 4, 8, 16]) cases.push({ ctype: 0, depth });
	for (const depth of [1, 2, 4, 8]) cases.push({ ctype: 3, depth });
	for (const depth of [8, 16]) cases.push({ ctype: 2, depth }, { ctype: 4, depth }, { ctype: 6, depth });
	for (const c of [...cases]) cases.push({ ...c, interlace: 1 });
	for (const { ctype, depth, interlace = 0 } of cases) {
		const max = (1 << depth) - 1, to8 = v => depth === 16 ? v >> 8 : Math.round(v * 255 / max);
		const level = (x, y, k = 0) => ((x * 7 + y * 13 + k * 5) * 2654435761 >>> 0) % (max + 1);
		const colours = Math.min(16, max + 1);
		const palette = Buffer.from(Array.from({ length: colours * 3 }, (_, i) => (i * 37) & 255));
		const trns = ctype === 3 ? Buffer.from(Array.from({ length: colours }, (_, i) => i === 1 ? 0 : 255)) : undefined;
		const sample = (x, y) => ctype === 3 ? [level(x, y) % colours] : Array.from({ length: { 0: 1, 2: 3, 4: 2, 6: 4 }[ctype] }, (_, k) => level(x, y, k));
		const png = encodePng({ w, h, ctype, depth, interlace, palette: ctype === 3 ? palette : undefined, trns, sample });
		const img = decoder.decode(png, 200, 1e6);
		assert.deepEqual([img.kind, img.width, img.height, img.w, img.h], ['png', w, h, w, h]);
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const s = sample(x, y), i = (y * w + x) * 4, got = [...img.data.slice(i, i + 4)];
			let want;
			if (ctype === 3) want = [palette[s[0] * 3], palette[s[0] * 3 + 1], palette[s[0] * 3 + 2], s[0] === 1 ? 0 : 255];
			else if (ctype === 0) want = [to8(s[0]), to8(s[0]), to8(s[0]), 255];
			else if (ctype === 4) want = [to8(s[0]), to8(s[0]), to8(s[0]), to8(s[1])];
			else want = [to8(s[0]), to8(s[1]), to8(s[2]), ctype === 6 ? to8(s[3]) : 255];
			if (want[3] === 0) { assert.equal(got[3], 0); continue; } // colour of transparent pixels is irrelevant
			assert.deepEqual(got, want, `ctype ${ctype} depth ${depth} interlace ${interlace} at ${x},${y}`);
		}
	}
	// Grey / RGB tRNS colour keys.
	const grey = decoder.decode(encodePng({ w: 2, h: 1, ctype: 0, depth: 8, trns: Buffer.from([0, 9]), sample: x => [x ? 9 : 10] }), 200, 1e6);
	assert.deepEqual([grey.data[3], grey.data[7]], [255, 0]);
	const rgb = decoder.decode(encodePng({ w: 2, h: 1, ctype: 2, depth: 8, trns: Buffer.from([0, 1, 0, 2, 0, 3]), sample: x => x ? [1, 2, 3] : [1, 2, 4] }), 200, 1e6);
	assert.deepEqual([rgb.data[3], rgb.data[7]], [255, 0]);
});

test('PNG: large images box-average into the thumbnail; truncated data still previews; caps hold', () => {
	const png = encodePng({ w: 40, h: 20, ctype: 2, depth: 8, sample: x => x < 20 ? [255, 0, 0] : [0, 0, 255] });
	const img = decoder.decode(png, 10, 1e6);
	assert.deepEqual([img.width, img.height, img.w, img.h], [40, 20, 10, 5]);
	assert.deepEqual([...img.data.slice(0, 4)], [255, 0, 0, 255]);
	assert.deepEqual([...img.data.slice(36, 40)], [0, 0, 255, 255]);
	const truncated = decoder.decode(png.subarray(0, png.length - 40), 10, 1e6);
	assert.equal(truncated.w, 10);
	assert.throws(() => decoder.decode(png, 10, 100), /too large/);
	assert.throws(() => decoder.decode(Buffer.from('not an image'), 10, 1e6), /not a PNG or JPEG/);
});

test('JPEG: baseline, progressive, restart intervals, greyscale, standard tables and Adobe YCCK decode', () => {
	for (const [name, b64] of Object.entries(JPEG)) {
		const buf = Buffer.from(b64, 'base64');
		if (name === 'q-arith') { assert.throws(() => decoder.decode(buf, 200, 1e6), /arithmetic/); continue; }
		const img = decoder.decode(buf, 200, 1e6);
		assert.deepEqual([img.kind, img.width, img.height, img.w, img.h], ['jpeg', 32, 32, 32, 32], name);
		for (const [x, y, rgb] of QUADS) {
			const i = (y * 32 + x) * 4, got = [...img.data.slice(i, i + 3)];
			const want = name === 'q-gray' ? Array(3).fill(Math.round(0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2])) : rgb;
			for (let c = 0; c < 3; c++) assert.ok(Math.abs(got[c] - want[c]) <= 8, `${name} @${x},${y}: ${got} vs ${want}`);
			assert.equal(img.data[i + 3], 255);
		}
	}
	// A truncated stream keeps the decoded part instead of failing.
	const base = Buffer.from(JPEG['q-prog'], 'base64');
	assert.equal(decoder.decode(base.subarray(0, Math.floor(base.length * .6)), 200, 1e6).w, 32);
	assert.throws(() => decoder.decode(base, 200, 100), /too large/);
});

test('JPEG: big images decode DC only (1/8 scale) and skip progressive AC scans', () => {
	// Small box forces the DC-only path on the 32×32 fixtures: 4×4 blocks → quadrant colours survive.
	for (const name of ['q-base', 'q-prog', 'q-rst', 'q-cmyk']) {
		const img = decoder.decode(Buffer.from(JPEG[name], 'base64'), 4, 1e6);
		assert.deepEqual([img.width, img.w, img.h], [32, 4, 4], name);
		for (const [x, y, rgb] of QUADS) {
			const i = ((y >> 3) * 4 + (x >> 3)) * 4;
			for (let c = 0; c < 3; c++) assert.ok(Math.abs(img.data[i + c] - rgb[c]) <= 10, `${name} DC @${x},${y}`);
		}
	}
});

test('half-block renderer: fitted, centred, stepped xterm-256 colour, transparency stays blank', () => {
	const solid = (w, h, f) => ({ kind: 'png', width: w, height: h, w, h, data: Uint8Array.from({ length: w * h * 4 }, (_, i) => f(Math.floor(i / 4) % w, Math.floor(i / 4 / w))[i % 4]) });
	const img = solid(8, 4, (x, y) => y < 2 ? [255, 0, 0, 255] : [0, 0, 255, 255]);
	const lines = images.renderImagePreview(img, 20, 6);
	assert.equal(lines.length, 6);
	for (const line of lines) assert.equal(tui.visibleWidth(line), 20);
	const art = lines.map(strip).filter(l => l.trim());
	assert.equal(art.length, 5, '8×4 grows to fill 20 columns → 20×10 pixels → 5 cell rows');
	assert.equal(strip(lines[5]), ' '.repeat(20), 'spare row below (centred, rounded up)');
	assert.ok(lines.join('').includes('\x1b[38;5;196m'), 'red as xterm-256 196');
	assert.ok(!/38;2;|48;2;/.test(lines.join('')), 'never truecolor');
	assert.match(art[0], /^█{20}$/);
	assert.match(art[2], /^▀{20}$/, 'red over blue shares a cell');
	// Fit by height: a tall image is limited by rows and centred horizontally.
	const tall = images.renderImagePreview(solid(2, 40, () => [0, 255, 0, 255]), 30, 5).map(strip);
	assert.equal(tall.filter(l => l.trim()).length, 5);
	assert.ok(tall[0].indexOf('█') > 10);
	// Alpha: top half opaque, bottom transparent → ▀ over the terminal background; fully clear → spaces.
	const half = images.renderImagePreview(solid(4, 2, (x, y) => y === 0 && x < 2 ? [255, 255, 255, 255] : [0, 0, 0, 0]), 4, 1);
	assert.equal(strip(half[0]), '▀▀  ');
	assert.ok(!half[0].includes('48;5;'), 'transparent bottom keeps the default background');
});

test('loader decodes in a worker, keeps only the newest pending request, caches, and stops on dispose', async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-image-'));
	const file = name => path.join(dir, name);
	for (const n of ['a', 'b', 'c']) fs.writeFileSync(file(`${n}.png`), encodePng({ w: 4, h: 4, ctype: 2, depth: 8, sample: () => [n.charCodeAt(0), 0, 0] }));
	fs.writeFileSync(file('bad.jpg'), 'nope');
	let ready = 0;
	const wait = () => new Promise((resolve, reject) => {
		const started = Date.now();
		const tick = () => loader.pending ? (Date.now() - started > 5000 ? reject(new Error('timeout')) : setTimeout(tick, 5)) : resolve();
		tick();
	});
	const loader = images.createImagePreviewLoader(() => ready++);
	try {
		assert.equal(loader.get('a', file('a.png')), undefined);
		assert.equal(loader.get('b', file('b.png')), undefined); // queued
		assert.equal(loader.get('c', file('c.png')), undefined); // replaces b
		await wait();
		assert.equal(ready, 2);
		assert.equal(loader.get('a', file('a.png')).image.data[0], 97);
		assert.equal(loader.get('c', file('c.png')).image.data[0], 99);
		assert.equal(loader.get('b', file('b.png')), undefined, 'skipped request is decoded only when asked again');
		await wait();
		loader.get('bad', file('bad.jpg'));
		await wait();
		assert.match(loader.get('bad', file('bad.jpg')).error, /not a PNG or JPEG/);
	} finally {
		loader.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('decoder source is self-contained, so the worker can rebuild it from Function#toString', () => {
	const rebuilt = new Function('zlib', `return (${images.imagePreviewDecoder.toString()})(zlib);`)(zlib);
	const img = rebuilt.decode(Buffer.from(JPEG['q-std'], 'base64'), 200, 1e6);
	assert.equal(img.w, 32);
	assert.equal(images.imagePreviewKind('Photo.JPEG'), 'jpeg');
	assert.equal(images.imagePreviewKind('x.png'), 'png');
	assert.equal(images.imagePreviewKind('x.svg'), undefined);
});
