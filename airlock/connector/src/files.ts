import { randomBytes } from "node:crypto";
import {
	closeSync,
	constants,
	existsSync,
	fchmodSync,
	fchownSync,
	fstatSync,
	fsyncSync,
	linkSync,
	lstatSync,
	opendirSync,
	openSync,
	readSync,
	renameSync,
	type Stats,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { z } from "zod";
import type { Output, Plan } from "../../src/gate/messages.ts";
import { normalizePath } from "../../src/gate/paths.ts";
import { hashOf } from "../../src/gate/sign.ts";
import { type Change, type Context, type Draft, type Look, Refusal } from "./executor.ts";
import { hasMarker, hideInPart, secretParts } from "./secrets.ts";

/**
 * Files, without ever following a link. Every folder is opened from the one above it, starting at `/`,
 * and stays open while it is used: `/proc/self/fd/N/name` is Linux's openat for programs that can't call
 * it. So a folder swapped for a link after a check leads nowhere. docs/files.md says what this can't close.
 */

/** The largest file that can be changed, in bytes. People read all of it before approving. */
export const MAX_FILE = 200 * 1024;
const MAX_ENTRIES = 1000;
/** How much around a part is read too: to show whole lines, and to recognize a secret that is cut in half. */
const AROUND = 32 * 1024;
const WIDEN = 8 * 1024;
const NEW_FILE_MODE = 0o644;

const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK, O_NOCTTY } =
	constants;

/** Whose folders are safe. Only tests pass anything else than the default. */
export type Trust = {
	uids: number[];
	/** Folders above this one aren't checked for their owner. Links are refused everywhere. */
	from: string;
};
const ROOT_ONLY: Trust = { uids: [0], from: "/" };

/** Everything about a file that a change keeps and an undo puts back. */
const stateSchema = z.object({
	content: z.string(),
	mode: z.number().int(),
	uid: z.number().int(),
	gid: z.number().int(),
});
type State = z.output<typeof stateSchema>;

const savedSchema = z.object({
	v: z.literal(1),
	path: z.string(),
	before: stateSchema.nullable(),
	/** Hash of what we left there. Undo goes ahead only if it still is. */
	after: z.string().nullable(),
});

const hashState = (path: string, state: State | null) =>
	state === null ? Promise.resolve(null) : hashOf({ path, ...state });

const at = (folder: number, name: string) => `/proc/self/fd/${folder}/${name}`;
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

function lstatOrNull(path: string) {
	try {
		return lstatSync(path);
	} catch (error) {
		if (codeOf(error) === "ENOENT") return null;
		throw error;
	}
}

/** The one spelling that the rules use too, so that they, the person and the disk all mean the same file. */
function plainPath(path: string) {
	const plain = normalizePath(path);
	if (plain === null)
		throw new Refusal("Use the full path, without “.”, “..”, “//” or line breaks");
	return plain;
}

const isWithin = (path: string, folder: string) =>
	path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`);
const trimSlash = (folder: string) => folder.replace(/(?<=.)\/+$/, "");

/** The allowed folder this path is in. Decided on the text alone, so nothing outside is even looked at. */
function allowedFolder(path: string, { settings }: Context) {
	if (isWithin(path, trimSlash(settings.stateFolder))) {
		throw new Refusal("The connector's own files can't be used");
	}
	const folder = settings.folders.map(trimSlash).find((each) => isWithin(path, each));
	if (!folder) {
		throw new Refusal(
			settings.folders.length
				? `${path} is not in a folder that this server lets agents into. Those are: ${settings.folders.join(", ")}`
				: "This server lets agents into no folder at all. Its owner can add some in connector.json",
		);
	}
	return folder;
}

function checkOwner(stats: Stats, path: string, trust: Trust) {
	if (!isWithin(path, trust.from)) return;
	if (!trust.uids.includes(stats.uid)) {
		throw new Refusal(`${path} doesn't belong to root, so its owner could swap what is in it`);
	}
	if (stats.mode & 0o022) {
		throw new Refusal(`Others than root can write in ${path}, so they could swap what is in it`);
	}
}

/**
 * Opens a folder one name at a time from `/`. Folders down to `checkedTo` must belong to root and be
 * writable by nobody else.
 */
function openFolder(path: string, checkedTo: string, trust: Trust) {
	if (!existsSync("/proc/self/fd")) throw new Refusal("Files need Linux with /proc");
	let folder = openSync("/", O_RDONLY | O_DIRECTORY);
	try {
		let here = "/";
		checkOwner(fstatSync(folder), here, trust);
		for (const name of path.split("/").filter(Boolean)) {
			here = here === "/" ? `/${name}` : `${here}/${name}`;
			let next: number;
			try {
				next = openSync(at(folder, name), O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
			} catch (error) {
				// The refused open is what counts. This only finds the words for it.
				const code = codeOf(error);
				if (code === "ENOENT") throw new Refusal(`There is no folder ${here}`);
				if (code === "ELOOP" || code === "ENOTDIR") {
					throw new Refusal(
						lstatOrNull(at(folder, name))?.isSymbolicLink()
							? `${here} is a link, and links are refused`
							: `${here} is not a folder`,
					);
				}
				throw error;
			}
			closeSync(folder);
			folder = next;
			if (isWithin(checkedTo, here)) checkOwner(fstatSync(folder), here, trust);
		}
		return folder;
	} catch (error) {
		closeSync(folder);
		throw error;
	}
}

/** Opens the folder a file is in, for as long as `use` takes. */
function withParent<T>(
	path: string,
	checkedTo: "all" | string,
	trust: Trust,
	use: (folder: number, name: string) => T,
): T {
	const cut = path.lastIndexOf("/");
	const parent = path.slice(0, cut) || "/";
	const folder = openFolder(parent, checkedTo === "all" ? parent : checkedTo, trust);
	try {
		return use(folder, path.slice(cut + 1));
	} finally {
		closeSync(folder);
	}
}

/** Opens a plain file, or returns null if nothing is there. What counts is checked on the open file. */
function openPlain(folder: number, name: string, path: string) {
	// Looked at first, because merely opening some devices does something.
	const seen = lstatOrNull(at(folder, name));
	if (!seen) return null;
	if (seen.isSymbolicLink()) throw new Refusal(`${path} is a link, and links are refused`);
	if (!seen.isFile()) throw new Refusal(`${path} is not a plain file`);
	let file: number;
	try {
		file = openSync(at(folder, name), O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_NOCTTY);
	} catch (error) {
		const code = codeOf(error);
		if (code === "ENOENT" || code === "ELOOP") throw changed(path);
		throw error;
	}
	const stats = fstatSync(file);
	if (stats.isFile() && stats.nlink === 1) return { file, stats };
	closeSync(file);
	throw new Refusal(
		stats.nlink > 1
			? `${path} has a second name elsewhere (a hard link), and those are refused`
			: `${path} is not a plain file, or was just removed`,
	);
}

function readBytes(file: number, from: number, length: number) {
	const bytes = Buffer.alloc(length);
	let filled = 0;
	while (filled < length) {
		const count = readSync(file, bytes, filled, length - filled, from + filled);
		if (count === 0) break;
		filled += count;
	}
	return bytes.subarray(0, filled);
}

const textDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** All of a file that may be changed, or null if there is none. */
function readState(folder: number, name: string, path: string): State | null {
	const open = openPlain(folder, name, path);
	if (!open) return null;
	try {
		const { mode, uid, gid } = open.stats;
		if (mode & 0o6000) {
			throw new Refusal(`${path} runs with its owner's rights (setuid or setgid)`);
		}
		const bytes = readBytes(open.file, 0, MAX_FILE + 1);
		if (bytes.length > MAX_FILE) throw new Refusal(`${path} is larger than 200 KB`);
		let content: string;
		try {
			content = textDecoder.decode(bytes);
		} catch {
			throw new Refusal(`${path} is not text, so nobody could read the change`);
		}
		if (content.includes("\0")) {
			throw new Refusal(`${path} is not text, so nobody could read the change`);
		}
		return { content, mode: mode & 0o7777, uid, gid };
	} finally {
		closeSync(open.file);
	}
}

const octal = (mode: number) => mode.toString(8).padStart(4, "0");

/**
 * Puts `next` where `path` is, or removes it when `next` is null, if `expected` is still what is there.
 * Nothing in here waits, so within this program nothing can come between the last look and the change.
 */
function replace(path: string, expected: State | null, next: State | null, trust: Trust) {
	withParent(path, "all", trust, (folder, name) => {
		const check = () => {
			if (!sameState(readState(folder, name, path), expected)) throw changed(path);
		};
		check();
		if (next === null) {
			unlinkSync(at(folder, name));
		} else {
			const temporary = `.airlock-${randomBytes(8).toString("hex")}.tmp`;
			const file = openSync(at(folder, temporary), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
			let left = true;
			try {
				try {
					writeFileSync(file, next.content);
					// In this order: changing the owner can clear parts of the mode.
					fchownSync(file, next.uid, next.gid);
					fchmodSync(file, next.mode);
					fsyncSync(file);
				} finally {
					closeSync(file);
				}
				check();
				if (expected === null) {
					// Unlike a rename, this fails if somebody just made a file with this name.
					try {
						linkSync(at(folder, temporary), at(folder, name));
					} catch (error) {
						throw codeOf(error) === "EEXIST" ? changed(path) : error;
					}
				} else {
					renameSync(at(folder, temporary), at(folder, name));
					left = false;
				}
			} finally {
				if (left) unlinkSync(at(folder, temporary));
			}
		}
		fsyncSync(folder);
	});
}

const changed = (path: string) =>
	new Refusal(`${path} changed since this was planned, so nothing was done. Ask again`);

const sameState = (a: State | null, b: State | null) =>
	a === null || b === null
		? a === b
		: a.content === b.content && a.mode === b.mode && a.uid === b.uid && a.gid === b.gid;

export function fileExecutors(trust: Trust = ROOT_ONLY): {
	"file.list": Look<"file.list">;
	"file.read": Look<"file.read">;
	"file.write": Change<"file.write">;
	"file.edit": Change<"file.edit">;
	"file.delete": Change<"file.delete">;
} {
	const readNow = (path: string, context: Context) => {
		allowedFolder(path, context);
		return withParent(path, "all", trust, (folder, name) => {
			const parent = fstatSync(folder);
			return { current: readState(folder, name, path), parent };
		});
	};

	async function draft(
		path: string,
		summary: string,
		before: State | null,
		after: State | null,
		undoable: boolean,
	): Promise<Draft> {
		return {
			summary,
			preview: {
				type: "file",
				path,
				before: before?.content ?? null,
				after: after?.content ?? null,
				mode: octal((after ?? before)?.mode ?? NEW_FILE_MODE),
			},
			before: await hashState(path, before),
			after: await hashState(path, after),
			rows: null,
			undoable,
		};
	}

	/** Checks that the plan still holds, saves what is there, and only then changes it. */
	async function run(
		kind: "file.write" | "file.edit" | "file.delete",
		path: string,
		next: (current: State | null, parent: Stats) => State | null,
		plan: Plan,
		context: Context,
	) {
		const { current, parent } = readNow(path, context);
		const after = next(current, parent);
		const afterHash = await hashState(path, after);
		if ((await hashState(path, current)) !== plan.before || afterHash !== plan.after) {
			throw changed(path);
		}
		context.signal.throwIfAborted();
		await context.restorePoints.save(context.operationId, kind, {
			v: 1,
			path,
			before: current,
			after: afterHash,
		} satisfies z.output<typeof savedSchema>);
		context.signal.throwIfAborted();
		replace(path, current, after, trust);
	}

	const written = (content: string, path: string) => (current: State | null, parent: Stats) => {
		if (content.includes("\0") || !content.isWellFormed()) {
			throw new Refusal("Only text can be written");
		}
		if (hasMarker(content)) {
			throw new Refusal(
				"The new content has “[hidden: ...]” where a secret was, and would replace the secret with it",
			);
		}
		if (Buffer.byteLength(content) > MAX_FILE) {
			throw new Refusal("The new content is larger than 200 KB");
		}
		// Not when it holds a secret: the answer would tell an agent that it guessed right.
		if (current?.content === content && !secretParts(content).length) {
			throw new Refusal(`${path} already says exactly this`);
		}
		return current
			? { ...current, content }
			: { content, mode: NEW_FILE_MODE, uid: parent.uid, gid: parent.gid };
	};
	const edited =
		(find: string, replace: string, path: string) => (current: State | null, parent: Stats) => {
			if (!current) throw new Refusal(`There is no file ${path}`);
			return written(edit(current.content, find, replace, path), path)(current, parent);
		};
	const removed = (path: string) => (current: State | null) => {
		if (!current) throw new Refusal(`There is no file ${path}`);
		return null;
	};

	/** What is there must be exactly what our own change left. */
	async function readForUndo(data: unknown, context: Context) {
		const saved = savedSchema.parse(data);
		const { current } = readNow(saved.path, context);
		if ((await hashState(saved.path, current)) !== saved.after) {
			throw new Refusal(`${saved.path} was changed after this operation, so it was left alone`);
		}
		return { ...saved, current };
	}
	const undo: Pick<Change<"file.write">, "planUndo" | "runUndo"> = {
		async planUndo(data, context) {
			const { path, before, current } = await readForUndo(data, context);
			const summary = before
				? `Put ${path} back as it was`
				: `Delete ${path}, which didn't exist before`;
			return draft(path, summary, current, before, false);
		},
		async runUndo(data, plan, context) {
			const { path, before, current, after } = await readForUndo(data, context);
			if (plan.before !== after || plan.after !== (await hashState(path, before))) {
				throw changed(path);
			}
			context.signal.throwIfAborted();
			replace(path, current, before, trust);
		},
	};

	return {
		"file.list": async (operation, context) => {
			const path = plainPath(operation.path);
			const allowed = allowedFolder(path, context);
			const folder = openFolder(path, allowed, trust);
			try {
				return list(folder);
			} finally {
				closeSync(folder);
			}
		},
		"file.read": async ({ offset, length, ...operation }, context) => {
			const path = plainPath(operation.path);
			const allowed = allowedFolder(path, context);
			return withParent(path, allowed, trust, (folder, name) => {
				const open = openPlain(folder, name, path);
				if (!open) throw new Refusal(`There is no file ${path}`);
				try {
					return read(open.file, open.stats.size, path, offset, length);
				} finally {
					closeSync(open.file);
				}
			});
		},
		"file.write": {
			async plan({ content, ...operation }, context) {
				const path = plainPath(operation.path);
				const { current, parent } = readNow(path, context);
				const after = written(content, path)(current, parent);
				return draft(path, `${current ? "Change" : "Create"} ${path}`, current, after, true);
			},
			run: async ({ content, ...operation }, plan, context) => {
				const path = plainPath(operation.path);
				await run("file.write", path, written(content, path), plan, context);
			},
			...undo,
		},
		"file.edit": {
			async plan({ find, replace, ...operation }, context) {
				const path = plainPath(operation.path);
				const { current, parent } = readNow(path, context);
				const after = edited(find, replace, path)(current, parent);
				return draft(path, `Change part of ${path}`, current, after, true);
			},
			run: async ({ find, replace, ...operation }, plan, context) => {
				const path = plainPath(operation.path);
				await run("file.edit", path, edited(find, replace, path), plan, context);
			},
			...undo,
		},
		"file.delete": {
			async plan(operation, context) {
				const path = plainPath(operation.path);
				const { current } = readNow(path, context);
				return draft(path, `Delete ${path}`, current, removed(path)(current), true);
			},
			run: async (operation, plan, context) => {
				const path = plainPath(operation.path);
				await run("file.delete", path, removed(path), plan, context);
			},
			...undo,
		},
	};
}

/**
 * Replaces the one place where `find` is. Secrets are left out of the search, and nothing may change what
 * counts as one: otherwise an agent could find out a password by guessing at it, or get it shown by taking
 * away the name in front of it.
 */
function edit(content: string, find: string, replace: string, path: string) {
	if (hasMarker(find) || hasMarker(replace)) {
		throw new Refusal(
			"Leave out the “[hidden: ...]” parts. Give only text around them, and they stay",
		);
	}
	const secrets = secretParts(content);
	const places: number[] = [];
	let next = 0;
	for (let at = content.indexOf(find); at >= 0; at = content.indexOf(find, at + 1)) {
		// They are in order, so the ones that are passed never matter again.
		while ((secrets[next]?.end ?? Number.POSITIVE_INFINITY) <= at) next++;
		if ((secrets[next]?.start ?? Number.POSITIVE_INFINITY) < at + find.length) continue;
		places.push(at);
		if (places.length > 1) {
			throw new Refusal(`That text is in ${path} more than once. Give more of what is around it`);
		}
	}
	const [at] = places;
	if (at === undefined) {
		throw new Refusal(`That text isn't in ${path}, exactly as given, outside its hidden parts`);
	}
	const result = content.slice(0, at) + replace + content.slice(at + find.length);
	const moved = replace.length - find.length;
	const expected = secrets.map(({ start, end }) =>
		start < at ? [start, end] : [start + moved, end + moved],
	);
	if (String(secretParts(result).map(({ start, end }) => [start, end])) !== String(expected)) {
		throw new Refusal(
			"This would add something that looks like a secret, or change how one is recognized. A person has to do that on the server",
		);
	}
	return result;
}

/** A name can hold line breaks and codes that move the cursor. Shown as text, so it can't pose as output. */
const showName = (name: string) =>
	name.replace(
		/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
		(character) => `\\u{${character.codePointAt(0)?.toString(16)}}`,
	);

function list(folder: number): Output {
	const names: string[] = [];
	const entries = opendirSync(`/proc/self/fd/${folder}`);
	try {
		// One more than is shown, to know whether there are more.
		while (names.length <= MAX_ENTRIES) {
			const entry = entries.readSync();
			if (!entry) break;
			names.push(entry.name);
		}
	} finally {
		entries.closeSync();
	}
	const truncated = names.length > MAX_ENTRIES;
	const rows = names
		.slice(0, MAX_ENTRIES)
		.sort()
		.flatMap((name) => {
			const stats = lstatOrNull(at(folder, name));
			if (!stats) return [];
			const type = stats.isFile()
				? "file"
				: stats.isDirectory()
					? "folder"
					: stats.isSymbolicLink()
						? "link"
						: "other";
			return [
				[
					showName(name),
					type,
					String(stats.size),
					octal(stats.mode & 0o7777),
					`${stats.uid}:${stats.gid}`,
					stats.mtime.toISOString(),
				],
			];
		});
	const columns = ["name", "type", "bytes", "mode", "owner", "changed"];
	return { type: "rows", columns, rows, truncated, hidden: 0 };
}

/**
 * Part of a file, widened to whole lines. Secrets are looked for in more than the part, because an agent
 * that starts reading in the middle of a key would otherwise get the half that doesn't look like one.
 */
function read(file: number, size: number, path: string, offset: number, length: number): Output {
	const wanted = Math.min(offset < 0 ? Math.max(0, size + offset) : offset, size);
	const from = Math.max(0, wanted - AROUND);
	const until = wanted - from + length;
	const bytes = readBytes(file, from, until + AROUND);

	// Without a line break nearby, the part stays as it was asked for.
	let start = wanted - from;
	if (start > 0) {
		const line = bytes.lastIndexOf(10, start - 1) + 1;
		if ((line > 0 || from === 0) && start - line <= WIDEN) start = line;
	}
	let end = Math.min(until, bytes.length);
	if (end < bytes.length && bytes[end - 1] !== 10) {
		const line = bytes.indexOf(10, end);
		const lineEnd = line < 0 ? bytes.length : line + 1;
		if (lineEnd - end <= WIDEN) end = lineEnd;
	}
	// Never begin or end within one character's bytes.
	const isInside = (index: number) => ((bytes[index] ?? 0) & 0xc0) === 0x80;
	while (from + start > 0 && start < end && isInside(start)) start++;
	while (end > start && end < bytes.length && isInside(end)) end--;

	const part = bytes.subarray(start, end);
	if (part.includes(0)) throw new Refusal(`${path} is not text`);
	const before = bytes.subarray(0, start).toString("utf8");
	const shown = part.toString("utf8");
	const all = before + shown + bytes.subarray(end).toString("utf8");
	return {
		type: "text",
		...hideInPart(all, before.length, before.length + shown.length),
		truncated: from + start > 0 || from + end < size,
	};
}
