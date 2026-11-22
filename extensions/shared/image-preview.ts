import { Worker } from "node:worker_threads";
import * as fs from "node:fs";
import * as zlib from "node:zlib";
import { xterm256 } from "./ornament";

/**
 * PNG/JPEG half-block previews for the file explorer. Pure JS (node:zlib only), no native deps,
 * so it works on the host and inside Gondolin.
 *
 *   imagePreviewKind(name)            "png" | "jpeg" | undefined (by extension)
 *   IMAGE_PREVIEW                     size caps (bytes, pixels) and the decode box
 *   imagePreviewDecoder(zlib)         self-contained decoder factory: .decode(buffer, box, maxPixels).
 *                                     Shipped to a worker with Function#toString, so it must not use
 *                                     anything from module scope.
 *   createImagePreviewLoader(onReady) decode on request in one background worker (latest request wins),
 *                                     LRU cache of small RGBA thumbnails. .get(key, path) returns the
 *                                     result or undefined while decoding. .dispose() stops the worker.
 *   renderImagePreview(image, cols, rows)  centred "▀" half-block lines in stepped xterm-256 colour
 *                                     (no dithering: flat bands are the retro look); transparent pixels stay blank.
 *
 * Supported: PNG (all colour types and bit depths, tRNS, Adam7), baseline and progressive JPEG
 * (grey, YCbCr, RGB, Adobe CMYK/YCCK). Large JPEGs decode DC coefficients only (1/8 scale), which
 * is plenty for a terminal preview and skips progressive AC scans entirely.
 */

export const IMAGE_PREVIEW = { maxBytes: 24 * 1024 * 1024, maxPixels: 64_000_000, box: 200, cacheSize: 16 };

export interface ImagePreview {
	kind: "png" | "jpeg";
	width: number; // source size
	height: number;
	w: number; // thumbnail size (≤ box)
	h: number;
	data: Uint8Array; // RGBA, w*h*4
}
export type ImagePreviewResult = { ok: true; image: ImagePreview } | { ok: false; error: string };

export function imagePreviewKind(name: string): "png" | "jpeg" | undefined {
	return /\.png$/i.test(name) ? "png" : /\.(jpe?g|jfif)$/i.test(name) ? "jpeg" : undefined;
}

export function imagePreviewDecoder(zlibModule: any) {
	// Box-filter accumulator: full-size pixels in, ≤ box thumbnail out (premultiplied alpha).
	const sampler = (sw: number, sh: number, box: number) => {
		const scale = Math.min(1, box / Math.max(sw, sh));
		const tw = Math.max(1, Math.round(sw * scale)), th = Math.max(1, Math.round(sh * scale));
		const acc = new Float64Array(tw * th * 5);
		const xs = new Int32Array(sw), ys = new Int32Array(sh);
		for (let x = 0; x < sw; x++) xs[x] = Math.min(tw - 1, Math.floor((x * tw) / sw));
		for (let y = 0; y < sh; y++) ys[y] = Math.min(th - 1, Math.floor((y * th) / sh));
		return {
			put(x: number, y: number, r: number, g: number, b: number, a: number) {
				const i = (ys[y]! * tw + xs[x]!) * 5;
				acc[i] += r * a; acc[i + 1] += g * a; acc[i + 2] += b * a; acc[i + 3] += a; acc[i + 4]++;
			},
			finish() {
				const data = new Uint8Array(tw * th * 4);
				for (let p = 0; p < tw * th; p++) {
					const i = p * 5, a = acc[i + 3]!, n = acc[i + 4]!;
					if (a > 0) {
						data[p * 4] = Math.round(acc[i]! / a);
						data[p * 4 + 1] = Math.round(acc[i + 1]! / a);
						data[p * 4 + 2] = Math.round(acc[i + 2]! / a);
					}
					data[p * 4 + 3] = n ? Math.round(a / n) : 0;
				}
				return { w: tw, h: th, data };
			},
		};
	};
	const u16 = (d: Uint8Array, p: number) => (d[p]! << 8) | d[p + 1]!;
	const u32 = (d: Uint8Array, p: number) => ((d[p]! << 24) | (d[p + 1]! << 16) | (d[p + 2]! << 8) | d[p + 3]!) >>> 0;

	// ---------- PNG ----------
	const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
	const decodePng = (buf: Uint8Array, box: number, maxPixels: number) => {
		let pos = 8, w = 0, h = 0, depth = 0, ctype = 0, interlace = 0;
		let palette: Uint8Array | undefined, trns: Uint8Array | undefined;
		const idat: Uint8Array[] = [];
		while (pos + 8 <= buf.length) {
			const len = u32(buf, pos), type = String.fromCharCode(buf[pos + 4]!, buf[pos + 5]!, buf[pos + 6]!, buf[pos + 7]!);
			const data = buf.subarray(pos + 8, Math.min(buf.length, pos + 8 + len));
			pos += 12 + len;
			if (type === "IHDR") { w = u32(data, 0); h = u32(data, 4); depth = data[8]!; ctype = data[9]!; interlace = data[12]!; }
			else if (type === "PLTE") palette = data;
			else if (type === "tRNS") trns = data;
			else if (type === "IDAT") idat.push(data);
			else if (type === "IEND") break;
		}
		const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[ctype];
		if (!w || !h || !channels || ![1, 2, 4, 8, 16].includes(depth)) throw new Error("unsupported PNG");
		if (w * h > maxPixels) throw new Error("image too large");
		if (ctype === 3 && !palette) throw new Error("PNG palette missing");
		const bitsPP = channels * depth, bpp = Math.max(1, bitsPP >> 3);
		const passes = interlace ? ADAM7 : [[0, 0, 1, 1]];
		let expected = 0;
		for (const [x0, y0, dx, dy] of passes) {
			const pw = Math.ceil((w - x0!) / dx!), ph = Math.ceil((h - y0!) / dy!);
			if (pw > 0 && ph > 0) expected += ph * (1 + Math.ceil((pw * bitsPP) / 8));
		}
		const joined = new Uint8Array(idat.reduce((n, d) => n + d.length, 0));
		let o = 0;
		for (const d of idat) { joined.set(d, o); o += d.length; }
		let raw: Uint8Array;
		try {
			raw = zlibModule.inflateSync(joined, { maxOutputLength: expected + 1024 });
		} catch (error: any) {
			// Truncated streams still give a partial image.
			if (error?.code === "ERR_BUFFER_TOO_LARGE") throw new Error("PNG data too large");
			raw = zlibModule.inflateSync(joined, { finishFlush: zlibModule.constants.Z_SYNC_FLUSH, maxOutputLength: expected + 1024 });
		}
		const s = sampler(w, h, box), maxv = (1 << depth) - 1;
		const tr = trns && ctype !== 3 ? Array.from({ length: trns.length >> 1 }, (_, i) => u16(trns!, i * 2)) : undefined;
		let off = 0;
		for (const [x0, y0, dx, dy] of passes) {
			const pw = Math.ceil((w - x0!) / dx!), ph = Math.ceil((h - y0!) / dy!);
			if (pw <= 0 || ph <= 0) continue;
			const stride = Math.ceil((pw * bitsPP) / 8);
			let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
			for (let r = 0; r < ph && off < raw.length; r++) {
				const ft = raw[off]!;
				cur.set(raw.subarray(off + 1, off + 1 + stride));
				if (off + 1 + stride > raw.length) cur.fill(0, raw.length - off - 1);
				off += 1 + stride;
				for (let i = 0; i < stride; i++) {
					const a = i >= bpp ? cur[i - bpp]! : 0, b = prev[i]!, c = i >= bpp ? prev[i - bpp]! : 0;
					if (ft === 1) cur[i] += a;
					else if (ft === 2) cur[i] += b;
					else if (ft === 3) cur[i] += (a + b) >> 1;
					else if (ft === 4) {
						const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
						cur[i] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
					}
				}
				const sample = (i: number, ch: number) => {
					if (depth === 8) return cur[i * channels + ch]!;
					if (depth === 16) return u16(cur, (i * channels + ch) * 2);
					const bit = i * depth;
					return (cur[bit >> 3]! >> (8 - depth - (bit & 7))) & maxv;
				};
				const to8 = (v: number) => (depth === 16 ? v >> 8 : depth === 8 ? v : Math.round((v * 255) / maxv));
				const y = y0! + r * dy!;
				for (let i = 0; i < pw; i++) {
					const x = x0! + i * dx!;
					if (ctype === 3) {
						const p = sample(i, 0);
						s.put(x, y, palette![p * 3] ?? 0, palette![p * 3 + 1] ?? 0, palette![p * 3 + 2] ?? 0, trns && p < trns.length ? trns[p]! : 255);
					} else if (ctype === 0 || ctype === 4) {
						const g = sample(i, 0), v = to8(g);
						s.put(x, y, v, v, v, ctype === 4 ? to8(sample(i, 1)) : tr && g === tr[0] ? 0 : 255);
					} else {
						const r0 = sample(i, 0), g0 = sample(i, 1), b0 = sample(i, 2);
						const a = ctype === 6 ? to8(sample(i, 3)) : tr && r0 === tr[0] && g0 === tr[1] && b0 === tr[2] ? 0 : 255;
						s.put(x, y, to8(r0), to8(g0), to8(b0), a);
					}
				}
				const t = prev; prev = cur; cur = t;
			}
		}
		return { kind: "png" as const, width: w, height: h, ...s.finish() };
	};

	// ---------- JPEG (baseline + progressive Huffman) ----------
	const ZZ = new Int32Array([0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
		35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63]);
	const COS = new Float64Array(64);
	for (let x = 0; x < 8; x++) for (let u = 0; u < 8; u++) COS[x * 8 + u] = ((u === 0 ? Math.SQRT1_2 : 1) * Math.cos(((2 * x + 1) * u * Math.PI) / 16)) / 2;

	interface Huff { lookup: Uint16Array; maxcode: Int32Array; mincode: Int32Array; valptr: Int32Array; values: Uint8Array }
	const buildHuffman = (lengths: Uint8Array, values: Uint8Array): Huff => {
		const maxcode = new Int32Array(18).fill(-1), mincode = new Int32Array(17), valptr = new Int32Array(17), lookup = new Uint16Array(512);
		let code = 0, k = 0;
		for (let l = 1; l <= 16; l++) {
			const n = lengths[l - 1]!;
			valptr[l] = k; mincode[l] = code;
			if (l <= 9) for (let i = 0; i < n; i++) {
				const span = 1 << (9 - l), start = (code + i) << (9 - l);
				for (let j = 0; j < span; j++) lookup[start + j] = (l << 8) | values[k + i]!;
			}
			code += n; k += n;
			maxcode[l] = n ? code - 1 : -1;
			code <<= 1;
		}
		return { lookup, maxcode, mincode, valptr, values };
	};

	interface Comp {
		id: number; h: number; v: number; tq: number; blocksPerLine: number; blocksPerColumn: number;
		stride: number; lineStride: number; coef: Int16Array; pred: number; dc?: Huff; ac?: Huff;
	}

	const decodeJpeg = (data: Uint8Array, box: number, maxPixels: number) => {
		const qt: Int32Array[] = [], dcTables: Huff[] = [], acTables: Huff[] = [];
		let frame: { progressive: boolean; width: number; height: number; comps: Comp[]; hmax: number; vmax: number; mpl: number; mpc: number } | undefined;
		let restart = 0, adobe: number | undefined, jfif = false, dcOnly = false;
		const scratch = new Int16Array(64);

		const decodeScan = (start: number, comps: Comp[], ss: number, se: number, ah: number, al: number): number => {
			let pos = start, bitBuf = 0, bitCnt = 0, marker = false, eobrun = 0;
			const fill = () => {
				while (bitCnt <= 24) {
					let b = 0;
					if (!marker && pos < data.length) {
						b = data[pos]!;
						if (b === 0xff) {
							const next = data[pos + 1];
							if (next === 0) pos += 2;
							else { marker = true; b = 0; }
						} else pos++;
					}
					bitBuf = (bitBuf << 8) | b; bitCnt += 8;
				}
			};
			const bits = (n: number) => {
				if (bitCnt < n) fill();
				bitCnt -= n;
				return (bitBuf >>> bitCnt) & ((1 << n) - 1);
			};
			const extend = (s: number) => {
				if (!s) return 0;
				const v = bits(s);
				return v < 1 << (s - 1) ? v - (1 << s) + 1 : v;
			};
			const huff = (t: Huff | undefined) => {
				if (!t) throw new Error("missing Huffman table");
				if (bitCnt < 16) fill();
				const e = t.lookup[(bitBuf >>> (bitCnt - 9)) & 511]!;
				if (e) { bitCnt -= e >> 8; return e & 255; }
				let code = 0;
				for (let l = 1; l <= 16; l++) {
					code = (code << 1) | ((bitBuf >>> (bitCnt - l)) & 1);
					if (code <= t.maxcode[l]!) { bitCnt -= l; return t.values[t.valptr[l]! + code - t.mincode[l]!]!; }
				}
				throw new Error("bad Huffman code");
			};
			const baseline = (c: Comp, bi: number) => {
				const t = huff(c.dc);
				c.pred += t ? extend(t) : 0;
				const coef = c.stride === 64 ? c.coef : scratch, base = c.stride === 64 ? bi * 64 : 0;
				c.coef[bi * c.stride] = c.pred;
				for (let k = 1; k < 64; ) {
					const rs = huff(c.ac), s = rs & 15, r = rs >> 4;
					if (!s) { if (r < 15) break; k += 16; continue; }
					k += r;
					if (k > 63) break;
					coef[base + ZZ[k]!] = extend(s);
					k++;
				}
			};
			const dcFirst = (c: Comp, bi: number) => {
				const t = huff(c.dc);
				c.pred += t ? extend(t) : 0;
				c.coef[bi * c.stride] = c.pred * (1 << al);
			};
			const dcRefine = (c: Comp, bi: number) => { if (bits(1)) c.coef[bi * c.stride] |= 1 << al; };
			const acFirst = (c: Comp, bi: number) => {
				if (eobrun > 0) { eobrun--; return; }
				const base = bi * 64;
				for (let k = ss; k <= se; ) {
					const rs = huff(c.ac), s = rs & 15, r = rs >> 4;
					if (!s) {
						if (r < 15) { eobrun = (1 << r) - 1 + (r ? bits(r) : 0); break; }
						k += 16; continue;
					}
					k += r;
					if (k > 63) break;
					c.coef[base + ZZ[k]!] = extend(s) * (1 << al);
					k++;
				}
			};
			const acRefine = (c: Comp, bi: number) => {
				const base = bi * 64, p1 = 1 << al, m1 = -1 << al, coef = c.coef;
				const refine = (z: number) => {
					if (bits(1) && (coef[z]! & p1) === 0) coef[z] += coef[z]! >= 0 ? p1 : m1;
				};
				let k = ss;
				if (eobrun <= 0) {
					while (k <= se) {
						const rs = huff(c.ac);
						let r = rs >> 4, s = rs & 15;
						if (s) s = bits(1) ? p1 : m1;
						else if (r !== 15) { eobrun = (1 << r) + (r ? bits(r) : 0); break; }
						while (k <= se) {
							const z = base + ZZ[k]!;
							if (coef[z] !== 0) refine(z);
							else if (--r < 0) break;
							k++;
						}
						if (s && k <= se) coef[base + ZZ[k]!] = s;
						k++;
					}
				}
				if (eobrun > 0) {
					for (; k <= se; k++) { const z = base + ZZ[k]!; if (coef[z] !== 0) refine(z); }
					eobrun--;
				}
			};
			const f = frame!;
			const fn = !f.progressive ? baseline : ss === 0 ? (ah === 0 ? dcFirst : dcRefine) : ah === 0 ? acFirst : acRefine;
			const single = comps.length === 1;
			const total = single ? comps[0]!.blocksPerLine * comps[0]!.blocksPerColumn : f.mpl * f.mpc;
			for (const c of comps) c.pred = 0;
			try {
				for (let m = 0; m < total; ) {
					const end = restart ? Math.min(total, m + restart) : total;
					for (; m < end; m++) {
						if (single) {
							const c = comps[0]!;
							fn(c, Math.floor(m / c.blocksPerLine) * c.lineStride + (m % c.blocksPerLine));
						} else {
							const mr = Math.floor(m / f.mpl), mc = m % f.mpl;
							for (const c of comps) for (let v = 0; v < c.v; v++) for (let h = 0; h < c.h; h++) fn(c, (mr * c.v + v) * c.lineStride + mc * c.h + h);
						}
					}
					if (m < total) {
						// RSTn: drop buffered bits, skip the marker, reset predictors.
						bitCnt = 0; marker = false; eobrun = 0;
						for (const c of comps) c.pred = 0;
						while (pos + 1 < data.length && !(data[pos] === 0xff && data[pos + 1]! >= 0xd0 && data[pos + 1]! <= 0xd7)) pos++;
						pos += 2;
					}
				}
			} catch {
				// Corrupt or truncated scan: keep what was decoded so far.
			}
			return pos;
		};

		const skipToMarker = (p: number) => {
			while (p + 1 < data.length && !(data[p] === 0xff && data[p + 1] !== 0 && !(data[p + 1]! >= 0xd0 && data[p + 1]! <= 0xd7))) p++;
			return p;
		};

		let pos = 2;
		while (pos + 3 < data.length) {
			if (data[pos] !== 0xff) { pos++; continue; }
			const marker = data[pos + 1]!;
			pos += 2;
			if (marker === 0xff) { pos--; continue; }
			if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
			if (marker === 0xd9) break;
			const len = u16(data, pos), seg = data.subarray(pos + 2, pos + len);
			if (marker === 0xdb) {
				for (let p = 0; p < seg.length; ) {
					const pq = seg[p]! >> 4, tq = seg[p]! & 15, t = new Int32Array(64);
					p++;
					for (let j = 0; j < 64; j++) { t[ZZ[j]!] = pq ? u16(seg, p) : seg[p]!; p += pq ? 2 : 1; }
					qt[tq] = t;
				}
			} else if (marker === 0xc4) {
				for (let p = 0; p < seg.length; ) {
					const tc = seg[p]! >> 4, th = seg[p]! & 15;
					const lengths = seg.subarray(p + 1, p + 17), total = lengths.reduce((n, x) => n + x, 0);
					const values = seg.subarray(p + 17, p + 17 + total);
					(tc ? acTables : dcTables)[th] = buildHuffman(lengths, values);
					p += 17 + total;
				}
			} else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
				if (seg[0] !== 8) throw new Error("unsupported JPEG precision");
				const height = u16(seg, 1), width = u16(seg, 3), n = seg[5]!;
				if (!width || !height) throw new Error("unsupported JPEG (no height)");
				if (width * height > maxPixels) throw new Error("image too large");
				const comps: Comp[] = [];
				for (let i = 0; i < n; i++) {
					const b = seg[6 + i * 3 + 1]!;
					comps.push({ id: seg[6 + i * 3]!, h: Math.max(1, b >> 4), v: Math.max(1, b & 15), tq: seg[6 + i * 3 + 2]!,
						blocksPerLine: 0, blocksPerColumn: 0, stride: 64, lineStride: 0, coef: new Int16Array(0), pred: 0 });
				}
				const hmax = Math.max(...comps.map((c) => c.h)), vmax = Math.max(...comps.map((c) => c.v));
				const mpl = Math.ceil(width / (8 * hmax)), mpc = Math.ceil(height / (8 * vmax));
				// A 1/8-scale image (one pixel per block) is still at least the preview box.
				dcOnly = Math.max(width, height) >= 8 * box;
				for (const c of comps) {
					c.blocksPerLine = Math.ceil(Math.ceil((width * c.h) / hmax) / 8);
					c.blocksPerColumn = Math.ceil(Math.ceil((height * c.v) / vmax) / 8);
					c.lineStride = mpl * c.h;
					c.stride = dcOnly ? 1 : 64;
					c.coef = new Int16Array(mpl * c.h * mpc * c.v * c.stride);
				}
				frame = { progressive: marker === 0xc2, width, height, comps, hmax, vmax, mpl, mpc };
			} else if ((marker >= 0xc3 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
				throw new Error("unsupported JPEG (lossless or arithmetic)");
			} else if (marker === 0xdd) restart = u16(seg, 0);
			else if (marker === 0xe0 && String.fromCharCode(...seg.subarray(0, 4)) === "JFIF") jfif = true;
			else if (marker === 0xee && String.fromCharCode(...seg.subarray(0, 5)) === "Adobe") adobe = seg[11] ?? 0;
			else if (marker === 0xda) {
				if (!frame) throw new Error("JPEG scan before frame");
				const ns = seg[0]!, comps: Comp[] = [];
				for (let i = 0; i < ns; i++) {
					const c = frame.comps.find((x) => x.id === seg[1 + i * 2]);
					if (!c) continue;
					const t = seg[2 + i * 2]!;
					c.dc = dcTables[t >> 4]; c.ac = acTables[t & 15];
					comps.push(c);
				}
				const ss = seg[1 + ns * 2]!, se = seg[2 + ns * 2]!, a = seg[3 + ns * 2]!;
				pos += len;
				pos = comps.length && !(dcOnly && ss > 0) ? decodeScan(pos, comps, ss, Math.min(63, se), a >> 4, a & 15) : pos;
				pos = skipToMarker(pos);
				continue;
			}
			pos += len;
		}
		if (!frame) throw new Error("no JPEG frame");
		const { width, height, comps, hmax, vmax } = frame;

		// Component planes: full resolution, or one pixel per block when dcOnly.
		const planes = comps.map((c) => {
			const q = qt[c.tq] ?? new Int32Array(64).fill(1);
			const pw = c.blocksPerLine * (dcOnly ? 1 : 8), ph = c.blocksPerColumn * (dcOnly ? 1 : 8);
			const plane = new Uint8ClampedArray(pw * ph), tmp = new Float64Array(64), deq = new Float64Array(64);
			for (let br = 0; br < c.blocksPerColumn; br++) for (let bc = 0; bc < c.blocksPerLine; bc++) {
				const bi = br * c.lineStride + bc;
				if (dcOnly) { plane[br * pw + bc] = (c.coef[bi]! * q[0]!) / 8 + 128; continue; }
				const off = bi * 64;
				let ac = false;
				for (let i = 1; i < 64 && !ac; i++) ac = c.coef[off + i] !== 0;
				if (!ac) {
					const v = (c.coef[off]! * q[0]!) / 8 + 128;
					for (let y = 0; y < 8; y++) plane.fill(v, (br * 8 + y) * pw + bc * 8, (br * 8 + y) * pw + bc * 8 + 8);
					continue;
				}
				for (let i = 0; i < 64; i++) deq[i] = c.coef[off + i]! * q[i]!;
				for (let v = 0; v < 8; v++) for (let x = 0; x < 8; x++) {
					let s = 0;
					for (let u = 0; u < 8; u++) s += COS[x * 8 + u]! * deq[v * 8 + u]!;
					tmp[v * 8 + x] = s;
				}
				for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) {
					let s = 0;
					for (let v = 0; v < 8; v++) s += COS[y * 8 + v]! * tmp[v * 8 + x]!;
					plane[(br * 8 + y) * pw + bc * 8 + x] = s + 128;
				}
			}
			return { plane, pw, ph };
		});
		const outW = dcOnly ? Math.ceil(width / 8) : width, outH = dcOnly ? Math.ceil(height / 8) : height;
		const index = (c: Comp, p: { pw: number; ph: number }, n: number, full: number, max: number, size: number) => {
			const out = new Int32Array(n);
			for (let i = 0; i < n; i++) {
				const at = Math.floor(((dcOnly ? i * 8 + 4 : i) * full) / max);
				out[i] = Math.min(size - 1, dcOnly ? at >> 3 : at);
			}
			return out;
		};
		const xIdx = comps.map((c, i) => index(c, planes[i]!, outW, c.h, hmax, planes[i]!.pw));
		const yIdx = comps.map((c, i) => index(c, planes[i]!, outH, c.v, vmax, planes[i]!.ph));
		const ids = comps.map((c) => c.id);
		const rgbIds = !jfif && ids[0] === 82 && ids[1] === 71 && ids[2] === 66;
		const transform = comps.length === 3 ? !(adobe === 0 || rgbIds) : comps.length === 4 ? adobe === 2 : false;
		const s = sampler(outW, outH, box);
		const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);
		for (let y = 0; y < outH; y++) for (let x = 0; x < outW; x++) {
			const at = (i: number) => planes[i]!.plane[yIdx[i]![y]! * planes[i]!.pw + xIdx[i]![x]!]!;
			if (comps.length < 3) { const g = at(0); s.put(x, y, g, g, g, 255); continue; }
			let r = at(0), g = at(1), b = at(2);
			if (transform) {
				const Y = r, cb = g - 128, cr = b - 128;
				r = clamp(Y + 1.402 * cr); g = clamp(Y - 0.344136 * cb - 0.714136 * cr); b = clamp(Y + 1.772 * cb);
				// YCCK decodes to inverted CMY (libjpeg: C = 255 - R).
				if (comps.length === 4) { r = 255 - r; g = 255 - g; b = 255 - b; }
			}
			if (comps.length === 4) {
				// Adobe CMYK is stored inverted; plain CMYK is not.
				const k = at(3);
				if (adobe !== undefined) { r = (r * k) / 255; g = (g * k) / 255; b = (b * k) / 255; }
				else { r = ((255 - r) * (255 - k)) / 255; g = ((255 - g) * (255 - k)) / 255; b = ((255 - b) * (255 - k)) / 255; }
			}
			s.put(x, y, r, g, b, 255);
		}
		return { kind: "jpeg" as const, width, height, ...s.finish() };
	};

	return {
		decode(buf: Uint8Array, box: number, maxPixels: number) {
			if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return decodePng(buf, box, maxPixels);
			if (buf[0] === 0xff && buf[1] === 0xd8) return decodeJpeg(buf, box, maxPixels);
			throw new Error("not a PNG or JPEG file");
		},
	};
}

/** One lazy worker; only the newest request is kept while another decode runs. */
export function createImagePreviewLoader(onReady: () => void) {
	const cache = new Map<string, ImagePreviewResult>();
	let worker: any, failed = false, busy: { key: string; path: string } | undefined, queued: { key: string; path: string } | undefined;
	const store = (key: string, result: ImagePreviewResult) => {
		cache.set(key, result);
		while (cache.size > IMAGE_PREVIEW.cacheSize) cache.delete(cache.keys().next().value as string);
	};
	const finish = (key: string, result: ImagePreviewResult) => {
		if (busy?.key !== key) return;
		busy = undefined;
		store(key, result);
		onReady();
		pump();
	};
	const decodeHere = (job: { key: string; path: string }) => {
		// Fallback when worker threads are unavailable: still async with respect to the caller.
		Promise.resolve().then(() => {
			try {
				const buf = fs.readFileSync(job.path);
				if (buf.length > IMAGE_PREVIEW.maxBytes) throw new Error("image too large");
				const image = imagePreviewDecoder(zlib).decode(buf, IMAGE_PREVIEW.box, IMAGE_PREVIEW.maxPixels);
				finish(job.key, { ok: true, image });
			} catch (error: any) {
				finish(job.key, { ok: false, error: String(error?.message ?? error) });
			}
		});
	};
	const spawn = () => {
		if (worker || failed) return worker;
		try {
			const source = `const { parentPort } = require("node:worker_threads");
const fs = require("node:fs"), zlib = require("node:zlib");
const decoder = (${imagePreviewDecoder.toString()})(zlib);
parentPort.on("message", ({ key, path, box, maxBytes, maxPixels }) => {
	try {
		const buf = fs.readFileSync(path);
		if (buf.length > maxBytes) throw new Error("image too large");
		const image = decoder.decode(buf, box, maxPixels);
		parentPort.postMessage({ key, image }, [image.data.buffer]);
	} catch (error) { parentPort.postMessage({ key, error: String(error && error.message || error) }); }
});`;
			worker = new Worker(source, { eval: true });
			worker.on("message", (m: any) => finish(m.key, m.error ? { ok: false, error: m.error } : { ok: true, image: m.image }));
			const crash = (error: unknown) => {
				worker = undefined; failed = true;
				const job = busy;
				if (job) { busy = undefined; queued ??= job; }
				void error;
				pump();
			};
			worker.on("error", crash);
			worker.on("exit", (code: number) => { if (code && worker) crash(code); });
			worker.unref?.(); // after the listeners: adding a "message" listener re-refs the port
		} catch {
			failed = true;
			worker = undefined;
		}
		return worker;
	};
	const pump = () => {
		if (busy || !queued) return;
		busy = queued; queued = undefined;
		const w = spawn();
		if (w) w.postMessage({ key: busy.key, path: busy.path, box: IMAGE_PREVIEW.box, maxBytes: IMAGE_PREVIEW.maxBytes, maxPixels: IMAGE_PREVIEW.maxPixels });
		else decodeHere(busy);
	};
	return {
		get(key: string, path: string): ImagePreviewResult | undefined {
			const hit = cache.get(key);
			if (hit) { cache.delete(key); cache.set(key, hit); return hit; }
			if (busy?.key !== key && queued?.key !== key) { queued = { key, path }; pump(); }
			return undefined;
		},
		get pending() { return !!busy || !!queued; },
		dispose() {
			queued = undefined; busy = undefined;
			const w = worker; worker = undefined;
			void w?.terminate?.();
		},
	};
}

/** Fit `image` into cols × rows cells (two pixels per cell), centred, padded to exactly `cols`. */
export function renderImagePreview(image: ImagePreview, cols: number, rows: number): string[] {
	cols = Math.max(1, cols); rows = Math.max(1, rows);
	const aspect = image.width / Math.max(1, image.height);
	let fw = Math.min(cols, Math.round(rows * 2 * aspect));
	let fh = Math.round(fw / aspect);
	if (fh > rows * 2) { fh = rows * 2; fw = Math.max(1, Math.round(fh * aspect)); }
	fw = Math.max(1, Math.min(cols, fw)); fh = Math.max(1, Math.min(rows * 2, fh));
	// Resample thumbnail → fw×fh: box average when shrinking, nearest when growing (pixel-art friendly).
	const px = new Int16Array(fw * fh).fill(-1);
	for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) {
		const x0 = Math.floor((x * image.w) / fw), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * image.w) / fw));
		const y0 = Math.floor((y * image.h) / fh), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * image.h) / fh));
		let r = 0, g = 0, b = 0, a = 0, n = 0;
		for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) {
			const i = (sy * image.w + sx) * 4, al = image.data[i + 3]!;
			r += image.data[i]! * al; g += image.data[i + 1]! * al; b += image.data[i + 2]! * al; a += al; n++;
		}
		if (!n || a / n < 128) continue;
		const c = (v: number) => Math.max(0, Math.min(255, Math.round(v / a)));
		px[y * fw + x] = xterm256({ kind: "rgb", r: c(r), g: c(g), b: c(b) } as any);
	}
	const left = Math.floor((cols - fw) / 2), cellRows = Math.ceil(fh / 2), top = Math.floor((rows - cellRows) / 2);
	const blank = " ".repeat(cols);
	const out: string[] = Array.from({ length: top }, () => blank);
	for (let cy = 0; cy < cellRows; cy++) {
		let line = " ".repeat(left), fg = -1, bg = -1;
		const set = (f: number, b: number) => {
			if (f !== fg) line += f < 0 ? "\x1b[39m" : `\x1b[38;5;${f}m`;
			if (b !== bg) line += b < 0 ? "\x1b[49m" : `\x1b[48;5;${b}m`;
			fg = f; bg = b;
		};
		for (let x = 0; x < fw; x++) {
			const t = px[cy * 2 * fw + x]!, b = cy * 2 + 1 < fh ? px[(cy * 2 + 1) * fw + x]! : -1;
			if (t < 0 && b < 0) { set(fg, -1); line += " "; }
			else if (t < 0) { set(b, -1); line += "▄"; }
			else if (b < 0 || b === t) { set(t, -1); line += b === t ? "█" : "▀"; }
			else { set(t, b); line += "▀"; }
		}
		if (fg >= 0 || bg >= 0) line += "\x1b[39;49m";
		out.push(line + " ".repeat(Math.max(0, cols - left - fw)));
	}
	while (out.length < rows) out.push(blank);
	return out.slice(0, rows);
}
