import { realpathSync } from "node:fs";
import path from "node:path";
import { SandboxVfsProvider, type VirtualProvider } from "@earendil-works/gondolin";

const mutations = new Set(["mkdir", "rmdir", "unlink", "rename", "link", "chmod", "truncate", "write", "writeFile"]);
const inModules = (file: string) => file.split(path.sep).some((part) => part.toLowerCase() === "node_modules");

// A guard against cross-platform installs in the shared checkout, not a new
// sandbox boundary. Match nested workspaces and ordinary symlink aliases, even
// when the file to be created doesn't yet exist. VM-local paths are unaffected.
export class WorkspaceDependenciesProvider extends SandboxVfsProvider {
	private readonly check: (file: string) => void;

	constructor(backend: VirtualProvider, workspace: string) {
		const root = realpathSync.native(workspace);
		const check = (file: string) => {
			const relative = path.posix.resolve("/", file).slice(1);
			const denied = () => Object.assign(new Error("Shared node_modules is read-only in Gondolin; use gondolin_host_package on the Mac."), { code: "EROFS", errno: -30 });
			if (inModules(relative)) throw denied();
			let current = path.join(root, relative);
			while (current !== root) {
				let resolved: string;
				try {
					resolved = realpathSync.native(current);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
					current = path.dirname(current);
					continue;
				}
				if (inModules(path.relative(root, resolved))) throw denied();
				break;
			}
		};
		super(backend, { before: ({ op, path: file, oldPath, newPath, flags }) => {
			if (!mutations.has(op) && !(op === "open" && flags !== "r" && flags !== "rs")) return;
			for (const value of [file, oldPath, newPath]) if (value !== undefined) check(value);
		} });
		this.check = check;
	}

	// Gondolin 0.14 doesn't run a VFS hook for symlink creation.
	override async symlink(target: string, file: string, type?: string) {
		this.check(file);
		return super.symlink(target, file, type);
	}

	override symlinkSync(target: string, file: string, type?: string) {
		this.check(file);
		return super.symlinkSync(target, file, type);
	}
}
