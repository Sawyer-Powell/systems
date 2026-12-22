import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve, sep } from "node:path";

export const LOCAL_HOME = "/home/sawyer";
export const SANDBOX_BIN = process.env.PI_SANDBOX_BIN ?? "/etc/profiles/per-user/sawyer/bin/pi-sandbox";

export function isLocalFolder(folder: string): boolean {
	const normalized = resolve(folder);
	return normalized === LOCAL_HOME || normalized.startsWith(LOCAL_HOME + sep);
}

export function isInside(root: string, target: string): boolean {
	return target === root || target.startsWith(root + sep);
}

/** Resolve symlinks of the deepest existing ancestor so a new file under a symlinked folder cannot escape. */
export async function canonicalPath(path: string): Promise<string> {
	let current = resolve(path);
	const tail: string[] = [];
	for (;;) {
		try {
			const real = await realpath(current);
			return tail.length === 0 ? real : resolve(real, ...tail.reverse());
		} catch {
			const parent = dirname(current);
			if (parent === current) return resolve(path);
			tail.push(basename(current));
			current = parent;
		}
	}
}

export function shellQuote(value: string): string {
	return `'${value.replaceAll("'", "'\\''")}'`;
}

export function wrapBash(command: string, workspace: string): string {
	const encoded = Buffer.from(command, "utf8").toString("base64");
	return `${shellQuote(SANDBOX_BIN)} --workspace ${shellQuote(workspace)} --b64 ${shellQuote(encoded)}`;
}

/** Canonical target of a file tool path, relative to the session folder when not absolute. */
export async function resolveToolPath(folder: string, path: string): Promise<string> {
	const expanded = path === "~" ? LOCAL_HOME : path.startsWith("~/") ? resolve(LOCAL_HOME, path.slice(2)) : path;
	return canonicalPath(isAbsolute(expanded) ? expanded : resolve(folder, expanded));
}
