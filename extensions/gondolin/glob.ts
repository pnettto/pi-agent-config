import path from "node:path";

/**
 * Glob matching for the VM find tool and grep's `glob`, matching Pi 1.6.0's built-in tools:
 * patterns containing `/` are relative to the search directory (`src/*.ts` matches `src/a.ts`,
 * not `pkg/src/a.ts`; use `**\/src/*.ts` for any depth); a leading `./` is ignored; patterns
 * without `/` match file names at any depth.
 */
export function matchesToolGlob(relativePath: string, pattern: string): boolean {
	const normalizedPattern = pattern.split(path.sep).join(path.posix.sep).replace(/^(\.\/)+/, "");
	if (normalizedPattern.includes("/")) return path.posix.matchesGlob(relativePath, normalizedPattern);
	return path.posix.matchesGlob(path.posix.basename(relativePath), normalizedPattern);
}
