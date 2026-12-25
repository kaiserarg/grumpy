// Files in a worktree, for an agent: every path is checked to be inside it, and every error says what to do next.
import { execFile } from "node:child_process";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { token } from "../secrets.ts";

/** Something the agent did wrong or ran into. The message is for the model that reads it. */
export class Problem extends Error {}

/** The real path of something in the worktree, whether it exists or not. Throws when it leads out of it, or into .git. */
export function confine(root: string, path: string): string {
	const top = realpathSync(root);
	const wanted = resolve(top, path);
	const refuse = () => {
		throw new Problem(`${path} is outside the project folder. Use a path inside it, such as src/main.ts.`);
	};
	let there = wanted;
	const missing: string[] = [];
	while (!lstatSync(there, { throwIfNoEntry: false })) {
		if (there === dirname(there)) refuse();
		missing.unshift(basename(there));
		there = dirname(there);
	}
	let real = "";
	try {
		real = realpathSync(there);
	} catch {
		throw new Problem(`${path} is a link that leads nowhere.`);
	}
	const found = join(real, ...missing);
	if (found !== top && !found.startsWith(top + sep)) refuse();
	const parts = [...relative(top, found).split(sep), ...relative(top, wanted).split(sep)];
	if (parts.some((part) => part.toLowerCase() === ".git"))
		throw new Problem(".git is managed by the hub. To look at history, use run with git log or git show.");
	return found;
}

/** Git, for reading. Settings that would run a program from the worktree are turned off, because an agent wrote it. */
export function git(root: string, args: string[], signal?: AbortSignal): Promise<string> {
	const safe = [
		"core.hooksPath=/dev/null",
		"core.fsmonitor=false",
		"core.quotePath=false",
		// A submodule's folder holds settings of its own, which an agent can write.
		"submodule.recurse=false",
		"diff.ignoreSubmodules=all",
		"log.showSignature=false",
	].flatMap((setting) => ["-c", setting]);
	return new Promise((done, fail) => {
		execFile(
			"git",
			[...safe, ...args],
			{
				cwd: root,
				maxBuffer: 32 << 20,
				timeout: 30_000,
				signal,
				env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
			},
			(error, stdout, stderr) =>
				error ? fail(Object.assign(error, { stdout, stderr, status: error.code })) : done(stdout),
		);
	});
}

/** Every file that isn't ignored, tracked or new. */
export const allFiles = async (root: string, under = ".", signal?: AbortSignal) =>
	[
		...new Set(
			(await git(root, ["ls-files", "-z", "-co", "--exclude-standard", "--", under], signal)).split("\0"),
		),
	]
		.filter((path) => path && existsSync(join(root, path)))
		.sort();

export async function list(root: string, path: string, cap: number): Promise<string> {
	const full = confine(root, path);
	if (!existsSync(full)) throw new Problem(`There is no folder ${path}.${await nearest(root, path)}`);
	const base = relative(realpathSync(root), full);
	if (!statSync(full).isDirectory()) return `${base} is a file. Read it with read_file.`;
	const files = (await allFiles(root, base || ".")).map((file) =>
		base ? file.slice(base.length + 1) : file,
	);
	if (!files.length) return "This folder is empty, or everything in it is ignored by git.";
	const all = files.join("\n");
	if (all.length <= cap) return all;
	// Too many to name: folders with how much is in them, as deep as fits.
	let best = "";
	for (let depth = 1; depth < 8; depth++) {
		const seen = new Map<string, number>();
		for (const file of files) {
			const parts = file.split("/");
			const name = parts.length > depth ? `${parts.slice(0, depth).join("/")}/` : file;
			seen.set(name, (seen.get(name) ?? 0) + 1);
		}
		const text = [...seen].map(([name, count]) =>
			name.endsWith("/") ? `${name} (${count} ${count === 1 ? "file" : "files"})` : name,
		);
		if (best && text.join("\n").length > cap) break;
		best = text.join("\n");
	}
	const cut = best.length > cap ? `${best.slice(0, best.lastIndexOf("\n", cap))}\n...` : best;
	return `${cut}\n\n${files.length} files in all. Give a path to see inside one folder.`;
}

export async function search(
	root: string,
	ask: { pattern: string; path?: string; ignoreCase?: boolean },
	cap: number,
	signal?: AbortSignal,
): Promise<string> {
	if (!ask.pattern) throw new Problem("Say what to search for in `pattern`.");
	const under = ask.path ? relative(realpathSync(root), confine(root, ask.path)) || "." : ".";
	if (!existsSync(join(root, under)))
		throw new Problem(`There is no ${ask.path}.${await nearest(root, under)}`);
	const look = async (how: string) => {
		const flags = ["grep", "--untracked", "-nI", how, ...(ask.ignoreCase ? ["-i"] : [])];
		try {
			return await git(root, [...flags, "-e", ask.pattern, "--", under], signal);
		} catch (error) {
			const { status, stderr } = error as { status: unknown; stderr: string };
			if (status === 1) return "";
			// Not a regular expression, or a git without that kind: look for the text itself.
			if (how === "-F") throw new Problem(`Search failed: ${stderr || error}`);
			return null;
		}
	};
	const found = (await look("-P")) || (await look("-F")) || "";
	const lines = found.split("\n").filter(Boolean);
	if (!lines.length) return `Nothing matches ${ask.pattern}${under === "." ? "" : ` in ${under}`}.`;
	let text = "";
	let shown = 0;
	for (const line of lines) {
		const short = line.length > 300 ? `${line.slice(0, 300)}...` : line;
		if (text.length + short.length > cap) break;
		text += `${short}\n`;
		shown++;
	}
	return shown < lines.length
		? `${text}\n${shown} of ${lines.length} matches. Use a narrower pattern, or a path, to see the rest.`
		: text.trimEnd();
}

async function text(root: string, path: string): Promise<{ full: string; body: string }> {
	const full = confine(root, path);
	const info = statSync(full, { throwIfNoEntry: false });
	if (!info) throw new Problem(`There is no file ${path}.${await nearest(root, path)}`);
	if (info.isDirectory()) throw new Problem(`${path} is a folder. Use list_files to look inside.`);
	if (!info.isFile()) throw new Problem(`${path} is not a regular file.`);
	if (info.size > 10e6)
		throw new Problem(`${path} is ${Math.round(info.size / 1e6)} MB. Use search, or run with head.`);
	const bytes = readFileSync(full);
	if (bytes.subarray(0, 8000).includes(0)) throw new Problem(`${path} is not a text file.`);
	return { full, body: bytes.toString("utf8") };
}

/** Files with the same or a similar name: a wrong folder is the usual mistake. */
async function nearest(root: string, path: string): Promise<string> {
	const name = basename(path).toLowerCase();
	const stem = name.replace(/\..*$/, "");
	const files = await allFiles(root).catch(() => []);
	const same = files.filter((file) => basename(file).toLowerCase() === name);
	const like = files.filter((file) => stem.length > 2 && file.toLowerCase().includes(stem));
	const found = [...new Set([...same, ...like])].slice(0, 5);
	return found.length ? ` Did you mean ${found.join(", ")}?` : " Use list_files to see what there is.";
}

/** Lines `start` to `start + count`, each with its number and a tab in front, unless `plain`. */
export function numbered(
	body: string,
	start: number,
	count: number,
	cap: number,
	name: string,
	plain = false,
): string {
	const lines = body.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
	if (!body) return `${name} is empty.`;
	if (start > lines.length) return `${name} has only ${lines.length} lines.`;
	const first = Math.max(1, start);
	let out = "";
	let at = first;
	for (; at <= lines.length && at < first + count; at++) {
		const line = lines[at - 1]!;
		const row = `${plain ? "" : `${at}\t`}${line.length > 2000 ? `${line.slice(0, 2000)}... (${line.length} characters)` : line}\n`;
		if (out && out.length + row.length > cap) break;
		out += row;
	}
	if (at <= lines.length) out += `\nLines ${first} to ${at - 1} of ${lines.length}. Go on with start: ${at}.`;
	return out.trimEnd();
}

export const read = async (
	root: string,
	path: string,
	start: number,
	count: number,
	cap: number,
	plain = false,
) => numbered((await text(root, path)).body, start, count, cap, path, plain);

/**
 * What a small model meant when it sent a whole file on one line with \n written out, or with the line numbers that
 * read_file shows. Both are only undone when all of the text is like that.
 */
export function plainText(body: string): string {
	let text = lineBreaks(body, 3);
	const lines = text.trimEnd().split("\n");
	if (lines.length > 2 && lines.every((line, i) => new RegExp(`^\\s*${i + 1}(\\s|$)`).test(line)))
		text = `${lines.map((line) => line.replace(/^\s*\d+[\t ]?/, "")).join("\n")}\n`;
	return text;
}

/** Line breaks written out as \n, at least so many of them, made real. */
export function lineBreaks(text: string, least: number): string {
	// In quotes they belong to the code.
	const bare = text.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, "");
	if (text.trimEnd().includes("\n") || (bare.match(/\\n/g)?.length ?? 0) < least) return text;
	return text.replace(/\\(n|t|"|\\)/g, (_, sign) => ({ n: "\n", t: "\t" })[sign as string] ?? sign);
}

export type Change = { path: string; diff: string; said: string };
/** Looks at a change before it is made. Throws a Problem to refuse it. */
export type Look = (before: string, after: string) => void;

/** Puts `replace` where `find` is. It must be there exactly once, unless `all`. */
export async function edit(
	root: string,
	path: string,
	find: string,
	replace: string,
	all: boolean,
	look?: Look,
): Promise<Change> {
	if (!find) {
		if (existsSync(confine(root, path)))
			throw new Problem("`old` is empty. Copy the lines to change into it, exactly as they are in the file.");
		return write(root, path, replace, look);
	}
	const { full, body } = await text(root, path);
	const windows = body.includes("\r\n");
	const now = windows ? body.replace(/\r\n/g, "\n") : body;
	let old = find.replace(/\r\n/g, "\n");
	let next = lineBreaks(replace.replace(/\r\n/g, "\n"), 2);
	if (!now.includes(old)) old = lineBreaks(old, 1);
	if (
		!now.includes(old) &&
		old.trim() &&
		old.split("\n").every((line) => !line || /^\s*\d+[\t ]/.test(line))
	) {
		// Copied from read_file with the line numbers, sometimes with a space for the tab.
		const first = Number(/\d+/.exec(old)![0]);
		if (next.includes(` ${first + 1} `) && next.includes(` ${first + 2} `))
			throw new Problem(
				"`new` has line numbers in the middle of its lines. Send it again without any numbers, each line of code on a line of its own.",
			);
		old = old.replace(/^\s*\d+[\t ]/gm, "");
		next = next.replace(/^\s*\d+[\t ]/gm, "");
	}
	let fitted = "";
	if (!now.includes(old)) {
		const same = reindent(now, old, next);
		if (same) {
			[old, next] = same;
			fitted = " The spaces or tabs differed from yours, and were kept as they are in the file.";
		}
	}
	// What goes away can be found by its text alone, however its lines were broken.
	if (!now.includes(old) && !next.trim()) old = looseLines(now, old) ?? old;
	const places = now.split(old).length - 1;
	if (!places) {
		const number = /^\s*(\d+)(?=\D)/.exec(old);
		const hint =
			number && now.includes(old.slice(number[0].length))
				? `\`old\` starts with the line number ${number[1]}, which isn't part of the file. Leave numbers out of \`old\` and \`new\`.\n`
				: "";
		throw new Problem(hint + notThere(now, old, next, path));
	}
	if (old === next)
		throw new Problem(
			"`old` and `new` are the same, so nothing would change. Put the text as it should become in `new`.",
		);
	if (places > 1 && !all) {
		const at: number[] = [];
		for (let i = now.indexOf(old); i >= 0; i = now.indexOf(old, i + old.length))
			at.push(now.slice(0, i).split("\n").length);
		throw new Problem(
			`\`old\` is in ${path} ${places} times, at lines ${at.slice(0, 10).join(", ")}. Add the lines around the one you mean, or set all to true.`,
		);
	}
	// Small models send an edit again that worked. When `new` has `old` in it, that would add it a second time.
	if (places === 1 && next.includes(old) && now.includes(next))
		throw new Problem(
			`Nothing to change: ${path} has \`new\` already, from line ${now.slice(0, now.indexOf(next)).split("\n").length}. This part is done. Next, run the checks, or call finish if they passed.`,
		);
	const after = now.split(old).join(next);
	look?.(now, after);
	save(full, windows ? after.replace(/\n/g, "\r\n") : after);
	return {
		path,
		diff: diff(now, after),
		said: `Changed ${path}${places > 1 ? ` in ${places} places` : ""}.${fitted}`,
	};
}

/** The whole lines that say the same as `text` when no space, tab or line break counts, if they are there once. */
function looseLines(body: string, text: string): string | null {
	const bare = text.replace(/\s/g, "");
	const lines = body.split("\n").map((line) => line.replace(/\s/g, ""));
	const all = lines.join("");
	const at = all.indexOf(bare);
	if (bare.length < 10 || at < 0 || all.indexOf(bare, at + 1) >= 0) return null;
	let [from, seen] = [0, 0];
	while (seen < at || !lines[from]) seen += lines[from++]!.length;
	if (seen !== at) return null;
	let to = from;
	while (seen < at + bare.length) seen += lines[to++]!.length;
	if (seen !== at + bare.length) return null;
	const found = body.split("\n").slice(from, to).join("\n");
	return to < lines.length ? `${found}\n` : found;
}

/**
 * Small models write spaces where the file has tabs. When the lines are there once apart from that, and each kind of
 * indent stands for one other, this gives both texts with the file's own. Otherwise null.
 */
function reindent(body: string, old: string, next: string): [string, string] | null {
	const lines = body.split("\n");
	const wanted = old.replace(/\n+$/, "").split("\n");
	const at = lines.flatMap((_, i) =>
		wanted.every((line, j) => lines[i + j] !== undefined && lines[i + j]!.trim() === line.trim()) ? [i] : [],
	);
	if (at.length !== 1) return null;
	const there = lines.slice(at[0], at[0]! + wanted.length);
	const indent = (line: string) => /^[ \t]*/.exec(line)![0];
	const means = new Map<string, string>();
	for (const [i, line] of wanted.entries()) {
		if (!line.trim()) continue;
		const [mine, real] = [indent(line), indent(there[i]!)];
		if ((means.get(mine) ?? real) !== real) return null;
		means.set(mine, real);
	}
	const [step, real] = [...means].filter(([mine]) => mine).sort(([a], [b]) => a.length - b.length)[0] ?? [];
	const fit = (line: string) => {
		const mine = indent(line);
		const known = means.get(mine);
		if (known !== undefined) return known + line.slice(mine.length);
		// Deeper than anything in `old`: as many steps as it has there.
		const steps = step ? mine.length / step.length : 0;
		return step && real !== undefined && step.repeat(steps) === mine
			? real.repeat(steps) + line.slice(mine.length)
			: line;
	};
	// `old` may end after its last line's newline, which the file has too unless that is its very last line.
	const end = old.endsWith("\n") && at[0]! + wanted.length < lines.length ? "\n" : "";
	const text = end || !old.endsWith("\n") ? next : next.replace(/\n$/, "");
	return [there.join("\n") + end, text.split("\n").map(fit).join("\n")];
}

/** Where these lines are, whatever their indent. Blank ones around them don't count. -1 when they aren't there. */
function placeOf(body: string, text: string): number {
	const lines = body.split("\n").map((line) => line.trim());
	const wanted = text.trim().split("\n");
	return lines.findIndex((_, i) => wanted.every((line, j) => lines[i + j] === line.trim()));
}

function notThere(body: string, old: string, next: string, path: string): string {
	const lines = body.split("\n");
	const bare = lines.map((line) => line.trim());
	const wanted = old
		.replace(/^\n+|\n+$/g, "")
		.split("\n")
		.map((line) => line.trim());
	const done = next.trim().length > 5 ? placeOf(body, next) : -1;
	if (done >= 0)
		return `Nothing to change: ${path} has \`new\` already, from line ${done + 1}, and \`old\` is gone. This part is done. Next, run the checks, or call finish if they passed.`;
	const at = lines.findIndex((_, i) => wanted.every((line, j) => bare[i + j] === line));
	if (at >= 0)
		return `\`old\` is not in ${path} exactly: the spaces or tabs differ. The lines there are:\n${lines.slice(at, at + wanted.length).join("\n")}\nCopy them as they are.`;
	// The place where most lines are the same. Short ones, such as a brace, are the same everywhere.
	const telling = wanted.slice(0, 100).flatMap((line, j) => (line.length > 5 ? [[line, j] as const] : []));
	let [near, most] = [-1, 0];
	for (let i = 1 - wanted.length; i < lines.length; i++) {
		const same = telling.filter(([line, j]) => bare[i + j] === line).length;
		if (same > most) [near, most] = [i, same];
	}
	if (near >= 0 || most > 0) {
		const from = Math.max(0, near - 2);
		const part = lines.slice(from, near + wanted.length + 2);
		const other = wanted.findIndex((line, j) => line && bare[near + j] !== line);
		const differs =
			other >= 0 && near + other >= 0 && near + other < lines.length
				? `Line ${near + other + 1} is not what you wrote, which was: ${wanted[other]!.slice(0, 200)}\n`
				: "";
		return `\`old\` is not in ${path}. This part is closest, from line ${from + 1}:\n${part.join("\n")}\n\n${differs}Copy the text exactly as it is there.`;
	}
	const start = numbered(body, 1, 40, 1500, path, true);
	const last = lines.findLast((line) => line.trim())?.slice(0, 200);
	const how = last
		? `To add something at the end, send this last line as \`old\`, and the same line followed by yours as \`new\`:\n${last}`
		: "Use write_file.";
	return `Nothing in \`old\` is in ${path}. \`old\` has to be text that is in the file now, not text you want to add. ${how}\n\nThe file starts like this:\n${start}`;
}

export async function write(root: string, path: string, body: string, look?: Look): Promise<Change> {
	const full = confine(root, path);
	const there = statSync(full, { throwIfNoEntry: false });
	if (there && !there.isFile()) throw new Problem(`${path} is a folder. Give the path of a file.`);
	const before = there ? readFileSync(full, "utf8") : "";
	if (there && before === body) throw new Problem(`${path} has exactly this content already.`);
	look?.(before, body);
	try {
		mkdirSync(dirname(full), { recursive: true });
	} catch {
		throw new Problem(`${dirname(path)} is a file, so nothing can be put inside it.`);
	}
	save(full, body);
	const count = (text: string) => (text ? text.replace(/\n$/, "").split("\n").length : 0);
	return {
		path,
		diff: diff(before, body),
		said: there
			? `Replaced the whole of ${path}: it had ${count(before)} lines and now has ${count(body)}.`
			: `Made ${path} with ${count(body)} lines.`,
	};
}

/** Through a new file, because the old one may be a hard link into a package manager's store. */
function save(full: string, body: string) {
	const mode = statSync(full, { throwIfNoEntry: false })?.mode;
	const next = join(dirname(full), `.${basename(full).slice(0, 100)}.${token().slice(0, 8)}`);
	try {
		writeFileSync(next, body, { flag: "wx" });
		if (mode !== undefined) chmodSync(next, mode & 0o777);
		renameSync(next, full);
	} catch (error) {
		rmSync(next, { force: true });
		throw error;
	}
}

/** One hunk from the first changed line to the last. The board makes the exact diff later; this is for watching. */
export function diff(before: string, after: string): string {
	const split = (text: string) => (text ? text.replace(/\n$/, "").split("\n") : []);
	const [a, b] = [split(before), split(after)];
	let top = 0;
	while (top < a.length && top < b.length && a[top] === b[top]) top++;
	let end = 0;
	while (end < a.length - top && end < b.length - top && a[a.length - 1 - end] === b[b.length - 1 - end])
		end++;
	const from = Math.max(0, top - 3);
	const tail = Math.min(3, end);
	const [oldPart, newPart] = [a.slice(top, a.length - end), b.slice(top, b.length - end)];
	const rows = [
		...a.slice(from, top).map((line) => ` ${line}`),
		...oldPart.map((line) => `-${line}`),
		...newPart.map((line) => `+${line}`),
		...a.slice(a.length - end, a.length - end + tail).map((line) => ` ${line}`),
	];
	const size = (part: string[]) => top - from + part.length + tail;
	const at = (part: string[]) => `${size(part) ? from + 1 : from},${size(part)}`;
	return `@@ -${at(oldPart)} +${at(newPart)} @@\n${rows.join("\n")}\n`;
}
