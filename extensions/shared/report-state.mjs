// Shared report-state helpers used by report/ and hawk-report/ extensions.
// Keeps the day-key formatting, date validation, lock claiming, and JSON
// persistence in one place so the two extensions agree on the on-disk layout.
import { readFile, mkdir, open, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// A report day is keyed by its local date as YYYY-MM-DD.
export const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function yesterday(now = new Date()) {
	const d = new Date(now);
	d.setDate(d.getDate() - 1);
	return dayKey(d);
}

// Parse "YYYY-MM-DD" into a local [start, end) half-open interval for that day.
// Rejects malformed or non-normalized dates (e.g. "2024-02-30").
export function bounds(day) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Use YYYY-MM-DD');
	const start = new Date(`${day}T00:00:00`);
	if (dayKey(start) !== day) throw new Error('Invalid date');
	const end = new Date(start);
	end.setDate(end.getDate() + 1);
	return [start, end];
}

// Claim an exclusive lock file for a day. Returns a release function on success,
// or null if another live process holds the lock. Stale locks (dead PID) are
// reclaimed; on any unexpected error the caller should treat the claim as failed.
export async function claim(dir, day) {
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const path = join(dir, `${day}.lock`);

	for (let i = 0; i < 2; i++) {
		try {
			// 'wx' fails with EEXIST if another process already created the file.
			const f = await open(path, 'wx', 0o600);
			await f.writeFile(String(process.pid));
			await f.close();
			return async () => {
				await unlink(path).catch(() => {});
			};
		} catch (e) {
			if (e.code !== 'EEXIST') throw e;

			// Lock exists: check whether its owner is still alive.
			let pid;
			try {
				pid = Number(await readFile(path, 'utf8'));
			} catch {
				return null; // unreadable -> treat as held
			}
			if (!Number.isInteger(pid) || pid <= 0) return null;

			try {
				process.kill(pid, 0); // signal 0 just probes existence
				return null; // owner alive -> held
			} catch (err) {
				if (err.code !== 'ESRCH') return null; // not "no such process"
			}

			// Owner is gone; remove the stale lock and retry the loop once.
			await unlink(path).catch(() => {});
		}
	}
	return null;
}

// Load / save the JSON state for a day. Missing files read as null; the file is
// written with owner-only permissions.
export async function readState(dir, day) {
	try {
		return JSON.parse(await readFile(join(dir, `${day}.json`), 'utf8'));
	} catch (e) {
		if (e.code === 'ENOENT') return null;
		throw e;
	}
}

export async function saveState(dir, day, state) {
	await writeFile(join(dir, `${day}.json`), JSON.stringify(state), { mode: 0o600 });
}
