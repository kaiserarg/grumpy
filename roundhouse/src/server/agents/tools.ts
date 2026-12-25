// What the hub's own agent can do. Written so that a small local model can use it too: few tools, short descriptions,
// flat arguments, common mistakes accepted, and answers that say what to do next.
import { normalize } from "node:path";
import type { By, Crosstie, Kind } from "crosstie";
import type { Step } from "../../shared/board.ts";
import type { Tool } from "../../shared/llm.ts";
import type { Assignment } from "../board/worker.ts";
import type { Hub } from "../hub.ts";
import { approve } from "./approve.ts";
import { definitions, doubled, lost } from "./definitions.ts";
import { type Change, edit, git, list, numbered, Problem, plainText, read, search, write } from "./files.ts";
import { cacheOf, run as inSandbox, sandbox } from "./sandbox.ts";

/** What a run's tools share. */
export type Desk = {
	hub: Hub;
	run: Assignment;
	signal: AbortSignal;
	/** Null when this project's memory can't be opened. */
	memory: Crosstie | null;
	by: () => By;
	/** Characters one answer may have. Follows the size of the model's context. */
	cap: number;
	/** Whole outputs of commands, read again as "output:1". */
	outputs: string[];
	/** Files it has read or written, so it doesn't replace one it never looked at. */
	seen: Set<string>;
	/** Show files without line numbers: small models copy those into their edits. */
	plain: () => boolean;
	/** What it was warned of. Doing it again is taken for meaning it. */
	warned: Set<string>;
	/** Counts changes, so finish knows whether the checks ran since the last one. */
	changes: number;
	checkedAt: number;
	refusedAt: number;
	/** Milliseconds spent waiting for a person. They don't count towards the run's time. */
	waited: number;
	/** Sends to other agents of the project. */
	say: (to: string | null, text: string) => string;
	/** Messages came in that the agent hasn't seen. */
	unread: () => boolean;
};
export type Result = {
	text: string;
	ok: boolean;
	code?: number;
	/** Ends the run. */
	ends?: { result: "done"; summary: string } | { result: "stuck"; why: string };
};

type Args = Record<string, unknown>;
type Known = {
	about: string;
	args: Record<string, { type: "string" | "integer" | "boolean"; about: string; one?: string[] }>;
	needs: string[];
	/** Changes nothing, so several can run at once. */
	reads?: boolean;
	kind: Extract<Step, { type: "tool" }>["kind"];
	title: (args: Args) => string;
	/** Other names a model may use for the same argument. */
	also?: Record<string, string[]>;
	do: (desk: Desk, args: Args, id: string) => Promise<Result | string>;
};

const text = (about: string, one?: string[]) => ({ type: "string" as const, about, one });
const str = (value: unknown) => (typeof value === "string" ? value : value == null ? "" : String(value));
const num = (value: unknown, fallback: number) => {
	const number = Number(value);
	return value == null || value === "" || !Number.isFinite(number) ? fallback : Math.trunc(number);
};
const yes = (value: unknown) => value === true || /^(true|yes|1)$/i.test(str(value));
const paths = ["file", "filename", "file_path", "filepath", "file_name", "dir", "directory", "folder"];
const kinds: Kind[] = ["fact", "decision", "rule", "failed", "question", "howto"];

const changed = (desk: Desk, id: string, { path, diff, said }: Change) => {
	desk.changes++;
	desk.seen.add(normalize(path));
	desk.run.emit({ type: "edit", id, path, diff });
	return said;
};

/** How many more braces open than close. Those in strings count too, so it only means something as a comparison. */
const open = (body: string) => (body.match(/\{/g)?.length ?? 0) - (body.match(/\}/g)?.length ?? 0);
/** Taken out as a whole, and not just its first line. */
const wholePart = (old: string, next: string) => !next.trim() && /\n|\}$/.test(old.trim()) && !open(old);

/** Refuses once what is hardly ever meant: a function that goes missing or is there twice, a brace too few. */
const careful =
	(desk: Desk, path: string, whole: boolean, deletes = false) =>
	(before: string, after: string) => {
		const once = (what: string, names: string[], problem: string, always = false) => {
			const key = `${what} ${normalize(path)} ${names.join(" ")}`;
			if (!names.length || (desk.warned.has(key) && !always)) return;
			desk.warned.add(key);
			throw new Problem(problem);
		};
		const list = (names: string[]) =>
			names.length > 6 ? `${names.slice(0, 6).join(", ")} and ${names.length - 6} more` : names.join(", ");
		if (
			whole &&
			definitions(before).length > 1 &&
			before.trim().includes("\n") &&
			!after.trim().includes("\n")
		)
			throw new Problem(
				`Not written: your text is all on one line. Send ${path} again with its line breaks.`,
			);
		// A small model sends the same again without meaning it. It can still take a function out by itself.
		const small = desk.plain();
		const meant = small
			? "use edit_file with all of that function in `old` and an empty `new`"
			: `send the same ${whole ? "" : "edit "}again`;
		const gone = deletes ? [] : lost(before, after);
		once(
			"lost",
			gone,
			whole
				? `Not written: ${path} has ${list(gone)} now, and your text doesn't. Send everything the file should contain, or change a part of it with edit_file. If the task is to remove that, ${meant}.`
				: `Not changed: this would remove ${list(gone)} from ${path}, which is in \`old\` and not in \`new\`. To keep it, put it in \`new\` too, beside what you add. If the task is to remove it, ${meant}.`,
			small,
		);
		const twice = doubled(before, after);
		once(
			"twice",
			twice.map((one) => one.name),
			`Not changed: ${path} has ${twice.map(({ name, line }) => `${name} at line ${line}`).join(", ")} already, and this would add it a second time. Read the file. If something is wrong with it, change it there. If it is right, go on.`,
		);
		if (before.trim() && !open(before) && open(after))
			once(
				"braces",
				[String(open(after))],
				`Not ${whole ? "written" : "changed"}: ${path} would have ${Math.abs(open(after))} more \`${open(after) > 0 ? "{" : "}"}\` than \`${open(after) > 0 ? "}" : "{"}\`. Look at the last lines of ${whole ? "your text" : "`old` and `new`"} and send it again.`,
			);
	};

const known: Record<string, Known> = {
	list_files: {
		about: "List the files in a folder and below it.",
		args: { path: text("Folder. Leave out for the whole project.") },
		needs: [],
		reads: true,
		kind: "read",
		title: (args) => `List ${str(args.path) || "the project"}`,
		also: { path: paths },
		do: (desk, args) => list(desk.run.worktree, inRoot(desk, args.path) || ".", desk.cap),
	},
	search: {
		about: "Search the text of all files. Gives file:line:text.",
		args: {
			pattern: text("Text or regular expression."),
			path: text("File or folder to search in. Leave out for everything."),
			ignore_case: { type: "boolean", about: "Ignore upper and lower case." },
		},
		needs: ["pattern"],
		reads: true,
		kind: "read",
		title: (args) => `Search for ${str(args.pattern)}`,
		also: { pattern: ["query", "regex", "text", "q"], path: [...paths, "glob"] },
		do: (desk, args) =>
			search(
				desk.run.worktree,
				{
					pattern: str(args.pattern),
					path: inRoot(desk, args.path) || undefined,
					ignoreCase: yes(args.ignore_case),
				},
				desk.cap,
				desk.signal,
			),
	},
	read_file: {
		about: "Read a file. Where lines start with a number and a tab, those are not part of the file.",
		args: {
			path: text("File to read."),
			start: { type: "integer", about: "First line. Default 1." },
			count: { type: "integer", about: "How many lines. Default 500." },
		},
		needs: ["path"],
		reads: true,
		kind: "read",
		title: (args) =>
			`Read ${str(args.path)}${num(args.start, 1) > 1 ? ` from line ${num(args.start, 1)}` : ""}`,
		also: { path: paths, start: ["offset", "start_line", "line", "from"], count: ["limit", "lines"] },
		async do(desk, args) {
			const [path, start, count] = [str(args.path), num(args.start, 1), Math.max(1, num(args.count, 500))];
			const output = /^output:(\d+)$/.exec(path);
			if (!output) {
				const found = await read(desk.run.worktree, inRoot(desk, path), start, count, desk.cap, desk.plain());
				// One line of it isn't enough to replace the rest.
				if (start <= 1 && !found.includes("Go on with start:")) desk.seen.add(normalize(inRoot(desk, path)));
				return found;
			}
			const whole = desk.outputs[Number(output[1]) - 1];
			if (whole === undefined) throw new Problem(`${path} is gone. Run the command again.`);
			return numbered(whole, start, count, desk.cap, path, true);
		},
	},
	edit_file: {
		about: "Change part of a file: puts `new` in the place of `old`. Read the file first.",
		args: {
			path: text("File to change."),
			old: text("The text to replace, copied exactly, with enough lines around it to be the only match."),
			new: text("The text to put there. Empty to delete."),
			all: { type: "boolean", about: "Replace every match." },
		},
		needs: ["path", "old", "new"],
		kind: "edit",
		title: (args) => `Edit ${str(args.path)}`,
		also: {
			path: paths,
			old: ["old_string", "old_str", "old_text", "search", "find"],
			new: ["new_string", "new_str", "new_text", "replace", "replacement"],
			all: ["replace_all"],
		},
		do: async (desk, args, id) =>
			changed(
				desk,
				id,
				await edit(
					desk.run.worktree,
					inRoot(desk, args.path),
					str(args.old),
					str(args.new),
					yes(args.all),
					careful(desk, inRoot(desk, args.path), false, wholePart(str(args.old), str(args.new))),
				),
			),
	},
	write_file: {
		about: "Make a new file, or replace a whole file. To change part of a file use edit_file.",
		args: { path: text("File to write."), content: text("Everything the file should contain.") },
		needs: ["path", "content"],
		kind: "edit",
		title: (args) => `Write ${str(args.path)}`,
		also: { path: paths, content: ["contents", "text", "body", "data", "code"] },
		async do(desk, args, id) {
			const path = inRoot(desk, args.path);
			const body =
				typeof args.content === "object" && args.content
					? `${JSON.stringify(args.content, null, 2)}\n`
					: plainText(str(args.content));
			if (!desk.seen.has(normalize(path))) {
				const there = await read(desk.run.worktree, path, 1, 10_000, desk.cap, true).catch(() => null);
				desk.seen.add(normalize(path));
				if (there && !there.endsWith(" is empty."))
					throw new Problem(
						`Not written: ${path} exists and has this in it. To change or add something use edit_file. To replace all of it, call write_file again.\n${there}`,
					);
			}
			return changed(desk, id, await write(desk.run.worktree, path, body, careful(desk, path, true)));
		},
	},
	run: {
		about:
			"Run a shell command in the project folder, such as a test. Each one starts fresh and must end by itself.",
		args: {
			command: text("The command."),
			minutes: { type: "integer", about: "Time limit. Default 2, at most 20." },
		},
		needs: ["command"],
		kind: "command",
		title: (args) => str(args.command),
		also: { command: ["cmd", "script", "bash", "shell"], minutes: ["timeout_minutes"] },
		do: (desk, args, id) => command(desk, str(args.command), num(args.minutes, 2), id),
	},
	note: {
		about: "Save one thing you learned that whoever works here next should know. Not progress, not a plan.",
		args: {
			claim: text("One sentence that makes sense on its own."),
			kind: text("What it is. `failed` is something that was tried and doesn't work.", kinds),
			why: text("The reason or the detail."),
			files: text('What code it is about, separated by commas: "src/a.ts, src/b.ts#name".'),
		},
		needs: ["claim"],
		kind: "memory",
		title: (args) => `Note: ${str(args.claim)}`,
		also: {
			claim: ["text", "note", "content", "sentence"],
			kind: ["type"],
			files: [...paths, "path", "paths"],
		},
		async do(desk, args) {
			if (!desk.memory) throw new Problem("This project's memory is not available. Go on without it.");
			const kind = kinds.find((one) => one === str(args.kind).toLowerCase()) ?? "fact";
			const kept = await desk.memory.remember({
				kind,
				claim: str(args.claim),
				why: str(args.why) || undefined,
				ties: names(args.files).map((file) => inRoot(desk, file)),
				by: desk.by(),
			});
			if (kept.status === "known") return `That is known already: ${kept.piece.claim}`;
			if (!kept.conflicts.length) return "Saved.";
			const against = kept.conflicts.map(({ piece }) => `- ${piece.claim}`).join("\n");
			return `Saved. It may contradict this. Check which is right:\n${against}`;
		},
	},
	recall: {
		about: "Ask what earlier work learned about this project.",
		args: { query: text("What you want to know."), files: text("Files it is about, separated by commas.") },
		needs: [],
		reads: true,
		kind: "memory",
		title: (args) => `Recall ${str(args.query) || names(args.files).join(", ") || "what is known"}`,
		also: { query: ["question", "text", "q"], files: [...paths, "path", "paths"] },
		async do(desk, args) {
			if (!desk.memory) throw new Problem("This project's memory is not available. Go on without it.");
			const found = await desk.memory.recall({
				query: str(args.query) || undefined,
				files: names(args.files).map((file) => inRoot(desk, file)),
				run: desk.run.id,
				budget: Math.min(1500, Math.floor(desk.cap / 4)),
			});
			return found.pieces.length ? found.text : "Nothing is known about that yet.";
		},
	},
	check_note: {
		about: "Say whether a saved note marked check or shaken is still true, after looking at the code.",
		args: {
			id: text("The note's id, as in [r4muoil5]."),
			still_true: { type: "boolean", about: "True if it holds, false if not." },
			reason: text("When it is false: what is true instead."),
		},
		needs: ["id", "still_true"],
		kind: "memory",
		title: (args) => `${yes(args.still_true) ? "Confirm" : "Refute"} note ${str(args.id)}`,
		also: { id: ["note", "piece"], still_true: ["true", "holds"], reason: ["why"] },
		async do(desk, args) {
			if (!desk.memory) throw new Problem("This project's memory is not available. Go on without it.");
			const id = str(args.id).replace(/[[\]\s]/g, "");
			if (yes(args.still_true)) {
				await desk.memory.confirm(id, desk.by());
				return "Confirmed.";
			}
			const reason = str(args.reason).trim();
			if (!reason) throw new Problem("Give the reason: what is true instead?");
			await desk.memory.refute(id, reason, desk.by());
			return "Marked as no longer true.";
		},
	},
	message: {
		about: "Send a short message to the other agents on this project.",
		args: {
			text: text("What they need to know."),
			to: text('One agent, such as "Agent 2". Leave out for all.'),
		},
		needs: ["text"],
		kind: "other",
		title: (args) => `To ${str(args.to) || "everyone"}: ${str(args.text)}`,
		also: { text: ["message", "content", "body"], to: ["agent", "recipient"] },
		do: async (desk, args) => desk.say(str(args.to) || null, str(args.text).slice(0, 2000)),
	},
	ask_person: {
		about: "Stop and ask the person who owns the project. Only when you can't decide it yourself.",
		args: { question: text("The question, with what they need to know to answer it.") },
		needs: ["question"],
		kind: "other",
		title: (args) => `Ask: ${str(args.question)}`,
		also: { question: ["text", "message", "query"] },
		do: async (_, args) => ({
			text: "Asked. The answer comes as the next message.",
			ok: true,
			ends: { result: "stuck", why: str(args.question) },
		}),
	},
	finish: {
		about: "Say that the task is done. Call it when what done means is true and the checks pass.",
		args: { summary: text("What you changed and how you checked it, for the person who reviews it.") },
		needs: ["summary"],
		kind: "other",
		title: () => "Finish",
		also: { summary: ["text", "message", "result", "content"] },
		do: finish,
	},
};
const otherNames: Record<string, string> = {
	...{ ls: "list_files", list: "list_files", list_dir: "list_files", glob: "list_files", grep: "search" },
	...{
		search_files: "search",
		read: "read_file",
		cat: "read_file",
		open_file: "read_file",
		view: "read_file",
	},
	...{ edit: "edit_file", replace: "edit_file", str_replace: "edit_file", write: "write_file" },
	...{
		create_file: "write_file",
		bash: "run",
		shell: "run",
		exec: "run",
		run_command: "run",
		execute: "run",
	},
	...{ remember: "note", ask: "ask_person", ask_user: "ask_person", done: "finish", submit: "finish" },
};

export const tools: Tool[] = Object.entries(known).map(([name, tool]) => ({
	name,
	description: tool.about,
	schema: {
		type: "object",
		properties: Object.fromEntries(
			Object.entries(tool.args).map(([key, { type, about, one }]) => [
				key,
				{ type, description: about, ...(one && { enum: one }) },
			]),
		),
		required: tool.needs,
	},
}));

const names = (value: unknown): string[] =>
	(Array.isArray(value) ? value.map(str) : str(value).split(","))
		.map((name) => name.trim().replace(/^[["']+|[\]"']+$/g, ""))
		.filter(Boolean);

/** Models write absolute paths of the worktree, and "/src/a.ts" for "src/a.ts". */
function inRoot(desk: Desk, path: unknown): string {
	const given = str(path).trim();
	const { worktree } = desk.run;
	if (given === worktree) return ".";
	return given.startsWith(`${worktree}/`)
		? given.slice(worktree.length + 1)
		: given.replace(/^\/(?=workspace\/)/, "");
}

export type ToolCall = { id: string; name: string; args: unknown };
type Ready = { name: string; tool: Known; args: Args } | { problem: string };

/** Finds the tool that was meant and puts its arguments right, or says what is wrong with the call. */
export function understand(call: ToolCall): Ready {
	const asked = call.name.trim();
	const name = known[asked] ? asked : (otherNames[asked.toLowerCase()] ?? asked.toLowerCase());
	const tool = Object.hasOwn(known, name) ? known[name] : undefined;
	if (!tool) return { problem: `There is no tool ${asked}. The tools are ${Object.keys(known).join(", ")}.` };
	let given: unknown = call.args ?? {};
	if (typeof given === "string") {
		try {
			given = JSON.parse(given);
		} catch {
			return {
				problem: `The arguments of ${name} were not readable JSON. Send them again, shorter if they were long.`,
			};
		}
	}
	if (typeof given !== "object" || given === null || Array.isArray(given))
		return { problem: `The arguments of ${name} must be an object: ${example(tool)}` };
	const args: Args = {};
	for (const [key, value] of Object.entries(given as Args)) {
		const plain = key.toLowerCase();
		const meant = Object.hasOwn(tool.args, plain)
			? plain
			: Object.entries(tool.also ?? {}).find(([, others]) => others.includes(plain))?.[0];
		if (meant && (args[meant] === undefined || meant === key)) args[meant] = value;
	}
	const missing = tool.needs.filter((key) => args[key] === undefined || args[key] === null);
	if (missing.length)
		return { problem: `${name} needs ${missing.map((key) => `\`${key}\``).join(" and ")}: ${example(tool)}` };
	return { name, tool, args };
}
const example = (tool: Known) =>
	JSON.stringify(Object.fromEntries(tool.needs.map((key) => [key, tool.args[key]!.about])));

/** Calls that only read run side by side; the rest one after another, in the order they were asked for. */
export async function use(desk: Desk, calls: ToolCall[], step: (index: number) => string): Promise<Result[]> {
	const results: Result[] = [];
	const ready = calls.map(understand);
	const one = async (index: number): Promise<Result> => {
		const id = step(index);
		const it = ready[index]!;
		const title = "problem" in it ? calls[index]!.name : it.tool.title(it.args).split("\n")[0]!.slice(0, 200);
		desk.run.emit({
			type: "tool",
			id,
			kind: "problem" in it ? "other" : it.tool.kind,
			title,
			input: "problem" in it ? calls[index]!.args : it.args,
		});
		const result = "problem" in it ? { text: it.problem, ok: false } : await attempt(desk, it, id);
		desk.run.emit({ type: "tool_done", id, ok: result.ok, output: result.text, code: result.code });
		return result;
	};
	for (let at = 0; at < calls.length; ) {
		let end = at;
		while (end < calls.length && reads(ready[end]!)) end++;
		if (end === at) end++;
		results.push(...(await Promise.all(Array.from({ length: end - at }, (_, i) => one(at + i)))));
		at = end;
		if (results.at(-1)?.ends) break;
	}
	return results;
}
const reads = (ready: Ready) => "problem" in ready || !!ready.tool.reads;

async function attempt(desk: Desk, it: Exclude<Ready, { problem: string }>, id: string): Promise<Result> {
	if (desk.signal.aborted) return { text: "Stopped.", ok: false };
	try {
		const result = await it.tool.do(desk, it.args, id);
		return typeof result === "string" ? { text: result, ok: true } : result;
	} catch (error) {
		return { text: error instanceof Error ? error.message : String(error), ok: false };
	}
}

const noNetwork = /could not resolve|ENOTFOUND|EAI_AGAIN|getaddrinfo|network is unreachable|name resolution/i;

async function command(desk: Desk, line: string, minutes: number, id: string): Promise<Result> {
	if (!line.trim()) throw new Problem("Give the command to run.");
	const { hub, run, signal } = desk;
	const { project } = run;
	const isCheck = !!project.checks.trim() && line.trim() === project.checks.trim();
	const { kind, why } = await sandbox(hub);
	if (kind === "none" && !isCheck) {
		const asked = performance.now();
		const allowed = await approve(hub, {
			run: run.id,
			command: line,
			why,
			signal,
			asked: (approval) => run.emit({ type: "approval", id: approval, command: line, why }),
		});
		desk.waited += performance.now() - asked;
		if (signal.aborted) return { text: "Stopped before it ran.", ok: false };
		if (!allowed)
			return { text: "The person said no to this command. Find another way, or ask_person.", ok: false };
	}
	const ran = await inSandbox(hub, {
		command: line,
		root: run.worktree,
		cache: cacheOf(hub, project.id),
		network: project.network,
		timeoutMs: Math.min(isCheck ? project.checkMinutes : 20, Math.max(1, minutes)) * 60_000,
		signal,
		onOutput: (part) => run.emit({ type: "delta", of: id, text: part }),
		unsandboxed: true,
	});
	desk.changes++; // It may have written files.
	if (isCheck && ran.code === 0) desk.checkedAt = desk.changes;
	const how =
		ran.ended === "timeout"
			? `Killed after ${minutes} minutes. It has to end by itself: no servers, no watch mode.`
			: ran.ended === "stopped"
				? "Stopped."
				: `Exit code ${ran.code}.${isCheck && ran.code === 0 ? " The checks pass. If what done means is true, call finish." : ""}`;
	const hint =
		ran.code !== 0 && !project.network && noNetwork.test(ran.output)
			? " Commands have no network here. Work with what is installed, or ask_person."
			: "";
	return {
		text: `${how}${hint}\n${shorten(desk, ran.output)}`.trimEnd(),
		ok: ran.code === 0,
		code: ran.code ?? undefined,
	};
}

/** The end matters most: that is where a test says what failed. */
function shorten(desk: Desk, output: string): string {
	if (output.length <= desk.cap) return output;
	desk.outputs.push(output);
	const [head, tail] = [Math.floor(desk.cap * 0.25), Math.floor(desk.cap * 0.75)];
	const lines = output.split("\n").length;
	return `${output.slice(0, head)}\n\n[... cut. All ${lines} lines: read_file with path "output:${desk.outputs.length}" ...]\n\n${output.slice(-tail)}`;
}

async function finish(desk: Desk, args: Args): Promise<Result> {
	const { run } = desk;
	const summary = str(args.summary).trim() || "Done.";
	// Being told to look again is no failure, and shouldn't look like one on the page.
	if (desk.unread())
		return { text: "Not finished yet: a message came in. Read it below, then finish again.", ok: true };
	// Said once for the same state of the work. The second time the agent knows better, or never will.
	const again = desk.refusedAt === desk.changes;
	desk.refusedAt = desk.changes;
	const changed =
		(await git(run.worktree, ["status", "--porcelain", "--ignore-submodules=all"])) ||
		(await git(run.worktree, ["diff", "--stat", "--no-ext-diff", "--ignore-submodules=all", run.base]));
	if (!changed.trim()) {
		// Small models say they did what they didn't. A person finds that out faster than a landing of nothing.
		if (again)
			return {
				text: "Your answer goes to the person.",
				ok: true,
				ends: { result: "stuck", why: `It changed nothing. It says: ${summary}` },
			};
		return {
			text: "Nothing in the project has changed. Do the task first. If it needs no change, call finish again and say why.",
			ok: true,
		};
	}
	const checks = run.project.checks.trim();
	if (!again && checks && desk.checkedAt !== desk.changes)
		return {
			text: `The checks haven't passed since your last change. Run them: ${checks}\nIf they can't pass here, call finish again and say why.`,
			ok: true,
		};
	return { text: "Finished.", ok: true, ends: { result: "done", summary } };
}
