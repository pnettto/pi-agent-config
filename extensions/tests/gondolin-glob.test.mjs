import assert from "node:assert/strict";
import test from "node:test";
import { matchesToolGlob } from "../gondolin/glob.ts";

test("slash patterns are relative to the search directory", () => {
	assert.ok(matchesToolGlob("src/a.ts", "src/*.ts"));
	assert.ok(!matchesToolGlob("pkg/src/a.ts", "src/*.ts"));
	assert.ok(matchesToolGlob("src/deep/a.ts", "src/**/*.ts"));
	assert.ok(!matchesToolGlob("pkg/src/deep/a.ts", "src/**/*.ts"));
});

test("**/ prefix matches at any depth", () => {
	assert.ok(matchesToolGlob("src/a.ts", "**/src/*.ts"));
	assert.ok(matchesToolGlob("pkg/src/a.ts", "**/src/*.ts"));
});

test("leading ./ is ignored", () => {
	assert.ok(matchesToolGlob("src/a.ts", "./src/*.ts"));
	assert.ok(matchesToolGlob("src/a.ts", "././src/*.ts"));
	assert.ok(!matchesToolGlob("pkg/src/a.ts", "./src/*.ts"));
});

test("patterns without / match file names at any depth", () => {
	assert.ok(matchesToolGlob("a.ts", "*.ts"));
	assert.ok(matchesToolGlob("pkg/src/a.ts", "*.ts"));
	assert.ok(!matchesToolGlob("pkg/src/a.js", "*.ts"));
});
