/**
 * Matching paths and names against the patterns in rules. No regular expressions, because a pattern such
 * as `*a*a*a*b` would let whoever writes it hang the server.
 */

/**
 * Characters nobody sees, or that turn text around: control and format characters, line separators and
 * the Hangul fillers. In a path they mean nothing good, and could make one look like another on a screen.
 */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

/**
 * The one way to write a path, or null when it has more than one reading: `..`, `.`, `//`, hidden
 * characters or half a character. A single slash at the end is dropped. It knows nothing of symlinks:
 * whoever opens the file must refuse those.
 */
export function normalizePath(path: string): string | null {
	if (!path.startsWith("/") || HIDDEN.test(path) || !path.isWellFormed()) return null;
	if (path === "/") return path;
	const clean = path.endsWith("/") ? path.slice(0, -1) : path;
	const parts = clean.split("/").slice(1);
	return parts.some((part) => part === "" || part === "." || part === "..") ? null : clean;
}

/** Whether `pattern` covers `items`, where a wild item stands for any number of them, also none. */
function covers<T>(
	pattern: T[],
	items: ArrayLike<T>,
	isWild: (part: T) => boolean,
	same: (part: T, item: T) => boolean,
) {
	let p = 0;
	let wild = -1;
	let from = 0;
	let i = 0;
	while (i < items.length) {
		if (p < pattern.length && isWild(pattern[p] as T)) {
			wild = p++;
			from = i;
		} else if (p < pattern.length && same(pattern[p] as T, items[i] as T)) {
			p++;
			i++;
		} else if (wild >= 0) {
			// Let the last wild part take one more, and try again from there.
			p = wild + 1;
			i = ++from;
		} else return false;
	}
	while (p < pattern.length && isWild(pattern[p] as T)) p++;
	return p === pattern.length;
}

/** One name against a pattern where `*` stands for any characters, also none. */
export const matchesName = (pattern: string, name: string) =>
	covers(
		[...pattern],
		[...name],
		(part) => part === "*",
		(part, item) => part === item,
	);

/** A path pattern is a path itself, and `**` is only ever a whole folder name in it. */
export const isPathPattern = (pattern: string) =>
	normalizePath(pattern) !== null &&
	pattern.split("/").every((part) => part === "**" || !part.includes("**"));

const folders = (path: string) => (path === "/" ? [] : path.slice(1).split("/"));

/**
 * `*` stays within one folder name, `**` is any number of folders. So `/srv/**` is `/srv` and all in it.
 * Both must be normalized or valid already: check with `normalizePath` and `isPathPattern`.
 */
export const matchesPath = (pattern: string, path: string) =>
	covers(
		folders(normalizePath(pattern) ?? pattern),
		folders(path),
		(part) => part === "**",
		matchesName,
	);
