import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, symlink, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createImageInputHandler, imagePaths } from "../gondolin/attachments.ts";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=", "base64");

function setup() {
 const writes = new Map();
 const notifications = [];
 let starts = 0;
 let editor;
 const vm = {
  exec: async (args) => {
   assert.deepEqual(args, ["mktemp", "-d", "/tmp/pi-attachments.XXXXXXXXXX"]);
   return { exitCode: 0, stdout: "/tmp/pi-attachments.abc123\n" };
  },
  fs: { writeFile: async (target, bytes) => writes.set(target, bytes) },
 };
 const handler = createImageInputHandler(async () => { starts++; return vm; });
 const ctx = { mode: "tui", isIdle: () => true, ui: {
  notify: (...args) => notifications.push(args), setEditorText: (text) => { editor = text; },
 } };
 return { handler, ctx, vm, writes, notifications, get starts() { return starts; }, get editor() { return editor; } };
}

async function fixture(t) {
 const root = await mkdtemp(path.join(os.tmpdir(), "pi-attachment-test-"));
 t.after(() => rm(root, { recursive: true, force: true }));
 const file = path.join(root, "Screenshot at 13.34.33.png");
 await writeFile(file, png);
 return { root, file };
}

for (const style of ["escaped", "quoted", "raw", "backticks", "at"]) {
 test(`imports ${style} image paths and preserves prompt and image blocks`, async (t) => {
  const { file } = await fixture(t);
  const s = setup();
  const formatted = style === "escaped" ? file.replaceAll(" ", "\\ ") : style === "quoted" ? `"${file}"` : style === "backticks" ? `\`${file}\`` : style === "at" ? `@${file}` : file;
  const text = `describe ${formatted} please`;
  const images = [{ type: "image", data: "existing", mimeType: "image/png" }];
  const result = await s.handler({ text, source: "interactive", images }, s.ctx);
  assert.equal(result.action, "transform");
  assert.equal(result.text, text.replace(style === "escaped" ? file.replaceAll(" ", "\\ ") : file, "/tmp/pi-attachments.abc123/1.png"));
  assert.equal(result.images, images);
  assert.deepEqual([...s.writes.values()], [png]);
 });
}

test("multiple paths, unicode, duplicate references and shell metacharacters are data", async (t) => {
 const { root, file } = await fixture(t);
 const other = path.join(root, "évil $(touch nope).png");
 await writeFile(other, png);
 const s = setup();
 const result = await s.handler({ text: `compare "${file}" "${other}" "${file}"`, source: "interactive" }, s.ctx);
 assert.equal(result.action, "transform");
 assert.equal(s.writes.size, 2);
 assert.equal(result.text.match(/1\.png/g).length, 2);
});

test("plain text, URLs, guest paths and non-human sources do not read host files", async () => {
 const s = setup();
 for (const text of ["hello", "https://example.com/image.png", "/workspace/a.png", "/tmp/pi-attachments.abc/1.png"]) {
  assert.equal((await s.handler({ text, source: "interactive" }, s.ctx)).action, "continue");
 }
 for (const source of ["extension", "rpc"]) {
  assert.equal((await s.handler({ text: "/host/private.png", source }, s.ctx)).action, "continue");
 }
 assert.equal(s.starts, 0);
});

test("refuses missing, fake, oversized, symlink and directory images before starting VM", async (t) => {
 const { root, file } = await fixture(t);
 const fake = path.join(root, "fake.png");
 const link = path.join(root, "link.png");
 const dir = path.join(root, "dir.png");
 const big = path.join(root, "big.png");
 await writeFile(fake, "not an image");
 await symlink(file, link);
 await mkdir(dir);
 await writeFile(big, Buffer.alloc(20 * 1024 * 1024 + 1));
 for (const target of [fake, link, dir, big, path.join(root, "missing.png")]) {
  const s = setup();
  assert.equal((await s.handler({ text: target, source: "interactive" }, s.ctx)).action, "handled");
  assert.equal(s.starts, 0);
  assert.equal(s.editor, target);
  assert.equal(s.notifications[0][1], "error");
 }
});

test("rejects too many images and VM copy failures without forwarding host paths", async (t) => {
 const s = setup();
 const text = Array.from({ length: 9 }, (_, i) => `/tmp/image${i}.png`).join(" ");
 assert.equal((await s.handler({ text, source: "interactive" }, s.ctx)).action, "handled");
 assert.equal(s.starts, 0);
 const { file } = await fixture(t);
 s.vm.fs.writeFile = async () => { throw new Error("VM unavailable"); };
 assert.equal((await s.handler({ text: file, source: "interactive" }, s.ctx)).action, "handled");
 assert.match(s.notifications.at(-1)[0], /VM unavailable/);
});

test("path extraction leaves punctuation outside replacement", () => {
 assert.equal(imagePaths('look at (/tmp/a.png), then /tmp/b.jpg.').length, 1);
 assert.deepEqual(imagePaths('"/tmp/a\\ b.png"')[0].path, "/tmp/a b.png");
});
