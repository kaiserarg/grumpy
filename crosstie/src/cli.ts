#!/usr/bin/env node
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { hostname } from "node:os";
import { join, posix, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseArgs, styleText } from "node:util";
import type { By, Crosstie, Exec, Kind, Piece, Standing, State } from "./types.ts";

// Node's SQLite works, but says on each start that it is new. Everything else it has to say goes through.
const warn = process.listeners("warning");
process.removeAllListeners("warning");
process.on("warning", (warning) => {
	if (warning.name !== "ExperimentalWarning") for (const listener of warn) listener(warning);
});

const HELP = `Crosstie: one place that says what is true for a project

  ask [SUBJECT or AREA or WORDS]
                          the current answer, why, and what is open; with nothing, all of it
  decide SUBJECT ANSWER [--why TEXT] [--value VALUE] [--against TEXT]... [--source LINK]...
         [--from ID]... [--replaces ID]
                          settle a subject, like pricing.free-tier. It has one answer at a time
  question SUBJECT TEXT [--why TEXT] [--from ID]...
                          ask for a decision, or object to one
  map [--port PORT]       see it all in a browser
  pages, page ID [--delete]
                          what was written up from it for people, and what changed since
  projects                every project on this machine
  join PROJECT            put this repository in a project, with what is known about it

  cloud ADDRESS           connect this computer to your memory in the cloud. Chats on the web and on your
                          phone need that: they can't reach this computer. --forget: disconnect it
  share [NAME]            keep this project there too, from now on in step. With a name: as the
                          project of that name there, also one that another computer shared
  unshare                 go on without it. What is there stays there

  init [claude] [codex] [cursor] [--write]
                          what your coding tools need to use it; --write adds it
  remember CLAIM --kind KIND [--why TEXT] [--tie PATH#NAME]... [--slot NAME --value VALUE]
           [--from ID]... [--replaces ID]... [--proof COMMAND] [--wide]
                          about the code here; --wide: about the whole project
                          kinds: fact decision rule failed question howto
  recall [WORDS] [--file PATH]... [--task ID] [--budget TOKENS] [--at COMMIT] [--all]
  since RUN               what changed since that run last looked (recall --run RUN)
  show ID                 one piece, with its history
  why ID                  why it holds or doesn't, down to what it rests on
  log [-n COUNT] [--state STATE] [--at COMMIT]
                          all pieces, newest first
  check [PATH]...         pieces to look at, tied to files changed since the last commit;
                          exits 1 when there are any, so it works as a pre-commit hook
  confirm ID              it is still true
  refute ID REASON        it is false on this commit
  withdraw ID REASON      take a piece back, everywhere; --run RUN for all that a run wrote
  landed BRANCH [--to COMMIT]
                          this branch came in with COMMIT (else the last one), as a squash that
                          was changed on the way, which git can't tell. A commit id works too
  prove [ID]... [--yes] [--trust-all]
                          run the proofs of pieces to check. Asks first
  graph [ID or PATH] [--depth N]
  export > FILE, import FILE
                          a copy of all of it, or the way to another machine
  mcp [FOLDER] [--as product|coding]
                          serve it to an agent. A product agent decides, a coding agent (the default) asks

Any command: --json for programs, --repo FOLDER for another repository, --project NAME without one.
Ids can be shortened. Exits 0 when fine, 1 when the answer is no, 2 when it couldn't be done.`;

const options = {
	help: { type: "boolean", short: "h" },
	json: { type: "boolean" },
	repo: { type: "string" },
	write: { type: "boolean" },
	kind: { type: "string" },
	why: { type: "string" },
	tie: { type: "string", multiple: true },
	slot: { type: "string" },
	value: { type: "string" },
	from: { type: "string", multiple: true },
	replaces: { type: "string", multiple: true },
	proof: { type: "string" },
	file: { type: "string", multiple: true },
	task: { type: "string" },
	budget: { type: "string" },
	at: { type: "string" },
	all: { type: "boolean" },
	run: { type: "string" },
	count: { type: "string", short: "n" },
	state: { type: "string" },
	yes: { type: "boolean" },
	"trust-all": { type: "boolean" },
	depth: { type: "string" },
	project: { type: "string" },
	as: { type: "string" },
	against: { type: "string", multiple: true },
	source: { type: "string", multiple: true },
	port: { type: "string" },
	wide: { type: "boolean" },
	to: { type: "string" },
	delete: { type: "boolean" },
	forget: { type: "boolean" },
} as const;
type Options = ReturnType<typeof parseArgs<{ options: typeof options; allowPositionals: true }>>["values"];

/** The options each command takes. Another one is a mistake, and a mistake in silence is worse. */
const takes: Record<string, (keyof Options)[]> = {
	init: ["write"],
	ask: [],
	decide: ["why", "value", "against", "source", "from", "replaces", "task", "run"],
	question: ["why", "from", "task", "run"],
	map: ["port"],
	pages: [],
	page: ["delete"],
	cloud: ["forget"],
	share: [],
	unshare: [],
	projects: [],
	join: [],
	export: [],
	import: [],
	remember: [
		"wide",
		"source",
		"kind",
		"why",
		"tie",
		"slot",
		"value",
		"from",
		"replaces",
		"proof",
		"task",
		"run",
	],
	recall: ["file", "task", "budget", "at", "all", "run"],
	since: [],
	show: ["at"],
	why: ["at"],
	log: ["count", "state", "at"],
	check: [],
	confirm: [],
	refute: [],
	withdraw: ["run"],
	landed: ["to"],
	prove: ["yes", "trust-all"],
	graph: ["depth", "at"],
	mcp: ["as"],
};

/** Something the person can put right. Shown without a stack. */
class Refused extends Error {}

const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

/**
 * Text from the memory may come from anyone who can push. Control characters could move the cursor and
 * hide what is there, and so could marks that turn the reading direction.
 */
const visible = (text: string) =>
	text.replace(
		// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what we look for
		/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
const paint = (style: Parameters<typeof styleText>[0], text: string) =>
	styleText(style, visible(text), { stream: process.stdout });
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function whole(text: string | undefined, name: string): number | undefined {
	if (text === undefined) return undefined;
	if (!/^[1-9]\d{0,8}$/.test(text))
		throw new Refused(`--${name} takes a whole number above 0, not "${text}".`);
	return Number(text);
}

const colors: Record<State, Parameters<typeof styleText>[0]> = {
	holds: "green",
	check: "yellow",
	shaken: "yellow",
	replaced: "dim",
	refuted: "red",
	undone: "dim",
	elsewhere: "dim",
	withdrawn: "dim",
};

async function main(): Promise<number> {
	let parsed: { values: Options; positionals: string[] };
	try {
		parsed = parseArgs({ options, allowPositionals: true });
	} catch (error) {
		throw new Refused((error as Error).message);
	}
	const { values, positionals } = parsed;
	const [name = "", ...rest] = positionals;
	if (values.help || !name || name === "help") {
		console.log(HELP);
		return name || values.help ? 0 : 2;
	}
	const allowed = takes[name];
	if (!Object.hasOwn(takes, name) || !allowed)
		throw new Refused(`There is no command "${name}". See crosstie --help.`);
	for (const option of Object.keys(values) as (keyof Options)[]) {
		if (!["json", "repo", "project", ...allowed].includes(option)) {
			throw new Refused(`"${name}" doesn't take --${option}. See crosstie --help.`);
		}
	}
	const most = {
		since: 1,
		show: 1,
		why: 1,
		log: 0,
		confirm: 1,
		landed: 1,
		graph: 1,
		map: 0,
		pages: 0,
		page: 1,
		cloud: 1,
		share: 1,
		unshare: 0,
		projects: 0,
		join: 1,
		export: 0,
		import: 1,
		mcp: 1,
	};
	const limit = (most as Record<string, number>)[name];
	if (limit !== undefined && rest.length > limit) {
		throw new Refused(`"${rest[limit]}" is one word too many. Put quotes around text with spaces.`);
	}
	const need = (at: number, what: string) => {
		const word = rest[at];
		if (!word?.trim()) throw new Refused(`"${name}" needs ${what}. See crosstie --help.`);
		return word;
	};

	const { open } = await import("./index.ts");
	const { Git } = await import("./git.ts");
	const { details, lineOf, short, changeOf, pageLine, pageText } = await import("./tools.ts");
	const folder = values.repo ?? (name === "mcp" ? rest[0] : undefined) ?? process.cwd();
	const { home, Ledger, projectOf, projects } = await import("./ledger.ts");
	if (name === "projects") {
		const all = projects();
		if (values.json) console.log(JSON.stringify(all, null, 2));
		else if (!all.length) console.log("There is no project yet.");
		for (const { name, pieces, repos, shared } of values.json ? [] : all) {
			const where = shared && `, shared${shared === name ? "" : ` as ${shared}`}`;
			console.log(`${paint("bold", name)}  ${plural(pieces, "piece")}${where ?? ""}`);
			for (const repo of repos) console.log(paint("dim", `  ${repo.name}  ${repo.path}`));
		}
		return 0;
	}
	if (name === "cloud") return await connectCloud(home(), rest[0], values);
	let here = await Git.open(folder).catch((error: Error) => {
		if (values.project || name === "map") return null;
		if (!/not a git repository/.test(error.message)) throw error;
		throw new Refused(`${folder} is not in a git repository. Say which project: --project NAME.`);
	});
	if (
		here &&
		values.project &&
		(await projectOf(here))?.toLowerCase() !== values.project.trim().toLowerCase()
	) {
		here.close();
		here = null;
	}
	if (name === "map") return await showMap(values.project ?? (here && (await projectOf(here))), values);
	const needsCode = ["init", "check", "landed", "prove", "join"].includes(name);
	if (!here && (needsCode || values.tie || values.file || values.at))
		throw new Refused("That is about code, so it needs a repository of this project. Go to its folder.");
	const git = here;
	let crosstie: Crosstie | null = null;
	const memory = async () => {
		crosstie ??= await open(git ? folder : null, values.project ? { project: values.project } : {});
		return crosstie;
	};
	const json = (value: unknown) => console.log(JSON.stringify(value, null, 2));
	const proofs = new Proofs(git ? join(git.common, "crosstie") : home());

	/** Who writes. A person sits at a terminal; anything else is a program, most likely an agent. */
	const signature = async (): Promise<By> => {
		const {
			CROSSTIE_AGENT: agent,
			CROSSTIE_MODEL: model,
			CROSSTIE_RUN: run,
			CROSSTIE_TASK: task,
		} = process.env;
		const user = await (git?.run(["config", "--get", "user.name"]) ?? Promise.resolve("")).then(
			(text) => text.trim(),
			() => "",
		);
		const person = interactive && !agent && !process.env.CLAUDECODE;
		return {
			agent: agent || (person ? user || "someone" : "cli"),
			trust: person ? "person" : "agent",
			...(model && { model }),
			...((values.run ?? run) && { run: values.run ?? run }),
			...((values.task ?? task) && { task: values.task ?? task }),
		};
	};
	const list = (standings: Standing[]) => {
		for (const standing of standings) {
			const { piece, state, because } = standing;
			const outside = piece.by.trust === "outside" ? `${paint("magenta", "from outside")} ` : "";
			console.log(
				`${paint("cyan", short(piece.id))} ${paint(colors[state], state.padEnd(9))} ${paint("dim", piece.kind.padEnd(8))} ${outside}${visible(piece.claim)}`,
			);
			if (because && state !== "holds") console.log(`${" ".repeat(28)}${paint("dim", because)}`);
		}
	};

	try {
		switch (name) {
			case "ask": {
				const found = await (await memory()).ask(rest.join(" "));
				if (values.json) json(found);
				else console.log(visible(found.text));
				return found.found.length || found.questions.length ? 0 : 1;
			}
			case "decide": {
				const subject = need(0, "a subject, like pricing.free-tier");
				const answer = need(1, "the answer") && rest.slice(1).join(" ");
				const { why, value, against, source, from, replaces } = values;
				const result = await (await memory()).decide({
					subject,
					answer,
					by: await signature(),
					...(why && { why }),
					...(value !== undefined && { value }),
					...(against && { against }),
					...(source && { sources: source }),
					...(from && { from }),
					...(replaces && { replaces }),
				});
				if (values.json) json(result);
				else if (result.status === "known")
					console.log(`That is the answer already: ${paint("cyan", short(result.piece.id))}`);
				else if (result.status === "answered") {
					console.log(
						`${visible(subject)} has an answer. To change it, add --replaces ${short(result.current.piece.id)}`,
					);
					list([result.current]);
				} else {
					console.log(`Decided, as ${paint("cyan", short(result.piece.id))}.`);
					if (result.falls.length) console.log("These rested on the old answer:");
					list(result.falls);
					if (result.conflicts.length) console.log("It may contradict:");
					list(result.conflicts);
				}
				return result.status === "answered" ? 1 : 0;
			}
			case "question": {
				const slot = need(0, "a subject, like pricing.free-tier");
				const claim = need(1, "the question") && rest.slice(1).join(" ");
				const { why, from } = values;
				const result = await (await memory()).remember({
					kind: "question",
					scope: "project",
					claim,
					slot,
					by: await signature(),
					...(why && { why }),
					...(from && { from }),
				});
				if (values.json) json(result);
				else
					console.log(
						`${result.status === "known" ? "Asked already" : "Asked"}: ${paint("cyan", short(result.piece.id))}`,
					);
				return 0;
			}
			case "join":
			case "export":
			case "import": {
				const ledger = await Ledger.open(git, values.project);
				try {
					if (name === "export") for (const line of await ledger.lines()) console.log(line);
					else if (name === "join") {
						ledger.join(need(0, "the name of a project"));
						console.log(`This repository is part of ${ledger.project} now.`);
					} else {
						const { got, damaged } = ledger.import(readFileSync(need(0, "a file"), "utf8").split("\n"));
						if (values.json) json({ got, damaged });
						else console.log(`Got ${plural(got, "event")}.`);
						for (const { reason } of damaged) console.error(`Left out a line: ${reason}.`);
						return damaged.length ? 1 : 0;
					}
					return 0;
				} finally {
					ledger.close();
				}
			}
			case "share":
			case "unshare": {
				const { Cloud, cloudOf } = await import("./cloud.ts");
				const ledger = await Ledger.open(git, values.project);
				try {
					if (name === "unshare") {
						const was = ledger.shared;
						ledger.unshare();
						console.log(
							was
								? `${ledger.project} is only on this computer from now on. It has all of it. What is in the cloud stays there until you delete it.`
								: `${ledger.project} isn't shared.`,
						);
						return was ? 0 : 1;
					}
					const kept = cloudOf(home());
					if (!kept)
						throw new Refused(
							"This computer isn't connected to the cloud yet. First: crosstie cloud ADDRESS",
						);
					const wanted = rest[0]?.trim() || ledger.project;
					const there = (await new Cloud(kept).projects()).find(
						({ name }) => name.toLowerCase() === wanted.toLowerCase(),
					);
					// Two projects that happen to have one name mustn't run together, and can't be taken apart again.
					if (there && !rest[0] && !ledger.shared)
						throw new Refused(
							`The cloud has a project ${there.name} already, with ${plural(there.pieces, "piece")}. If it is the same one: crosstie share ${JSON.stringify(there.name)}. If not, give this one another name.`,
						);
					await ledger.share(there?.name ?? wanted);
					console.log(
						`${ledger.project} is shared${there ? `, together with what was there` : ""}. Chats and computers that are connected to ${kept.url} see it.`,
					);
					return 0;
				} finally {
					ledger.close();
				}
			}
			case "pages": {
				const all = await (await memory()).pages();
				if (values.json) json(all);
				else console.log(visible(all.map(pageLine).join("\n")) || "There are no pages yet.");
				return 0;
			}
			case "page": {
				const id = need(0, "the id of a page. crosstie pages lists them");
				const open = await memory();
				const found = await open.page(id);
				if (!found) throw new Refused(`There is no page "${id}". crosstie pages lists them.`);
				if (values.delete) {
					await open.dropPage(id, await signature());
					console.log(`Deleted ${visible(found.title)}. Its facts stay.`);
				} else if (values.json) json(found);
				else console.log(visible(pageText(found)));
				return 0;
			}
			case "init": {
				const { command, hosts, setups, write } = await import("./init.ts");
				const unknown = rest.find((host) => !(hosts as readonly string[]).includes(host));
				if (unknown) throw new Refused(`"${unknown}" isn't one of ${hosts.join(", ")}.`);
				const start = command(join(import.meta.dirname, "cli.ts"));
				const wanted = rest.length ? hosts.filter((host) => rest.includes(host)) : hosts;
				const all = setups(git!.root, start, wanted);
				if (values.write) for (const setup of all) write(git!.root, setup);
				if (values.json) {
					json(all.map(({ path, add, next, problem }) => ({ path, add, there: !next && !problem, problem })));
					return 0;
				}
				for (const { path, add, next, problem } of all) {
					const state =
						problem ?? (next === null ? "has it already" : values.write ? "written" : "add this:");
					console.log(`${paint("bold", path)}  ${paint(problem ? "yellow" : "dim", state)}`);
					if (problem || (next !== null && !values.write))
						console.log(`${add.trimEnd().replace(/^/gm, "    ")}\n`);
				}
				if (all.every(({ next, problem }) => next === null && !problem)) console.log("Nothing to add.");
				else if (!values.write) console.log("Nothing was changed. crosstie init --write adds it for you.");
				if (start.length > 1) {
					console.log(
						`These entries point to this copy of Crosstie, on this machine. To share them with others, put it on the PATH first:\n    ln -s ${start[1]} ~/.local/bin/crosstie\nThen they only say "crosstie".`,
					);
				}
				return 0;
			}
			case "mcp": {
				const { serve } = await import("./mcp.ts");
				const {
					CROSSTIE_AGENT: agent,
					CROSSTIE_MODEL: model,
					CROSSTIE_RUN: run,
					CROSSTIE_TASK: task,
				} = process.env;
				const signed = Object.fromEntries(
					Object.entries({ agent, model, run, task, role: values.as }).filter(([, value]) => value),
				);
				if (values.as && !["product", "coding"].includes(values.as))
					throw new Refused(`--as is product or coding, not "${values.as}".`);
				// Its proofs don't count as this person's: a model wrote them, maybe after reading something it shouldn't have.
				await serve(await memory(), signed);
				return 0;
			}
			case "remember": {
				const { kind, why, tie, slot, value, from, replaces, proof, wide, source } = values;
				const kinds: Kind[] = ["fact", "decision", "rule", "failed", "question", "howto"];
				const claim = rest.join(" ");
				if (!claim.trim()) need(0, "a claim");
				if (!kinds.includes(kind as Kind)) throw new Refused(`--kind is one of ${kinds.join(", ")}.`);
				const result = await (await memory()).remember({
					kind: kind as Kind,
					claim,
					by: await signature(),
					...(wide && { scope: "project" as const }),
					...(source && { sources: source }),
					...(why && { why }),
					...(tie && { ties: tie.map((name) => fromTop(git!.root, name)) }),
					...(slot && { slot }),
					...(value !== undefined && { value }),
					...(from && { from }),
					...(replaces && { replaces }),
					...(proof && { proof }),
				});
				if (result.status === "kept") proofs.trust(result.piece);
				if (values.json) json(result);
				else if (result.status === "known") {
					console.log(
						`Known already: ${paint("cyan", short(result.piece.id))} ${visible(result.piece.claim)}`,
					);
				} else {
					console.log(`Kept as ${paint("cyan", short(result.piece.id))}.`);
					if (result.conflicts.length) {
						console.log("It may contradict:");
						list(result.conflicts);
					}
				}
				return 0;
			}
			case "recall": {
				const budget = whole(values.budget, "budget");
				const files = values.file?.map((name) => fromTop(git!.root, name));
				for (const [i, file] of (files ?? []).entries()) {
					if (!existsSync(resolve(git!.root, fileIn(git!.root, file))))
						console.error(
							visible(`There is no ${values.file![i]} here now. Looking for what is known of it.`),
						);
				}
				const found = await (await memory()).recall({
					...(rest.length && { query: rest.join(" ") }),
					...(files && { files }),
					...(values.task && { task: values.task }),
					...(budget && { budget }),
					...(values.at && { at: values.at }),
					...(values.all && { all: true }),
					...(values.run && { run: values.run }),
				});
				if (values.json) json(found);
				else console.log(visible(found.text));
				return 0;
			}
			case "since": {
				const found = await (await memory()).since(need(0, "the id of a run"));
				if (values.json) json(found);
				else if (!found.changes.length) console.log(visible(found.text) || "Nothing changed.");
				else for (const change of found.changes) console.log(visible(changeOf(change)));
				return 0;
			}
			case "show": {
				const found = await (await memory()).show(need(0, "an id"), values.at);
				if (!found) throw new Refused(`There is no piece ${rest[0]}.`);
				if (values.json) json(found);
				else console.log(visible(details(found)));
				return 0;
			}
			case "why": {
				const open = await memory();
				const first = await open.show(need(0, "an id"), values.at);
				if (!first) throw new Refused(`There is no piece ${rest[0]}.`);
				const byId = new Map(
					(await open.standing(values.at)).map((standing) => [standing.piece.id, standing]),
				);
				const seen = new Set<string>();
				const chain: (Standing & { depth: number })[] = [];
				const walk = (id: string, depth: number) => {
					const standing = byId.get(id);
					if (!standing || seen.has(id)) return;
					seen.add(id);
					chain.push({ ...standing, depth });
					for (const next of [...(standing.cause?.pieces ?? []), ...standing.piece.from])
						walk(next, depth + 1);
				};
				walk(first.piece.id, 0);
				if (values.json) json(chain);
				else {
					for (const standing of chain) {
						console.log(`${"  ".repeat(standing.depth)}${visible(lineOf(standing))}`);
						if (standing.state === "holds" && standing.confirmed) {
							const { how, on, at } = standing.confirmed;
							const where = at ? ` at ${at.slice(0, 7)}` : "";
							console.log(
								paint(
									"dim",
									`${"  ".repeat(standing.depth + 1)}confirmed (${how}) ${on.slice(0, 10)}${where}`,
								),
							);
						}
					}
				}
				return 0;
			}
			case "log": {
				if (values.state && !Object.hasOwn(colors, values.state)) {
					throw new Refused(`--state is one of ${Object.keys(colors).join(", ")}.`);
				}
				const count = whole(values.count, "count") ?? 50;
				const all = (await (await memory()).standing(values.at))
					.filter(({ state }) => !values.state || state === values.state)
					.sort((a, b) => (a.piece.on < b.piece.on ? 1 : a.piece.on > b.piece.on ? -1 : 0));
				if (values.json) json(all.slice(0, count));
				else if (!all.length)
					console.log(values.state ? `No piece is ${values.state}.` : "Nothing is remembered yet.");
				else {
					list(all.slice(0, count));
					if (all.length > count)
						console.log(paint("dim", `${all.length - count} older. -n ${all.length} shows all.`));
				}
				return 0;
			}
			case "check": {
				const files = rest.length ? await paths(git!, rest) : await changed(git!);
				const all = (await (await memory()).standing()).filter(({ state }) => state === "check");
				const hit = all.filter(({ cause, piece }) =>
					(cause?.ties ?? piece.ties).some((tie) =>
						files.some((file) => file === "" || tie.path === file || tie.path.startsWith(`${file}/`)),
					),
				);
				if (values.json) json(hit);
				else if (hit.length) {
					console.log(`${plural(hit.length, "piece")} of memory to check against what you changed:\n`);
					list(hit);
					console.log("\nLook at each, then: crosstie confirm ID, or crosstie refute ID REASON.");
				} else if (interactive) {
					const more = all.length
						? ` ${plural(all.length, "piece")} from before: crosstie log --state check.`
						: "";
					console.log(`Nothing to check in what you changed.${more}`);
				}
				return hit.length ? 1 : 0;
			}
			case "confirm": {
				const by = await signature();
				const how = by.trust === "person" ? "person" : "read";
				const standing = await (await memory()).confirm(need(0, "an id"), by, how);
				if (values.json) json(standing);
				else list([standing]);
				return 0;
			}
			case "refute": {
				const id = need(0, "an id");
				const standing = await (await memory()).refute(
					id,
					need(1, "a reason") && rest.slice(1).join(" "),
					await signature(),
				);
				if (values.json) json(standing);
				else list([standing]);
				return 0;
			}
			case "withdraw": {
				const what = values.run ? { run: values.run } : { piece: need(0, "an id, or --run RUN") };
				if (values.run && rest.length > 1) throw new Refused("Give an id or --run, not both.");
				const reason = need(values.run ? 0 : 1, "a reason") && rest.slice(values.run ? 0 : 1).join(" ");
				const { run: _, ...by } = await signature();
				const ids = await (await memory()).withdraw(what, reason, by);
				if (values.json) json(ids);
				else
					console.log(
						ids.length ? `Withdrew ${ids.map(short).join(", ")}.` : "There was nothing to withdraw.",
					);
				return ids.length ? 0 : 1;
			}
			case "landed": {
				const find = async (name: string) => {
					const found = await git!.info(`${name}^{commit}`);
					if (!found) throw new Refused(`There is no branch or commit "${name}" in this repository.`);
					return found.oid;
				};
				const branch = need(0, "a branch, or the id of its last commit");
				const [last, to] = [await find(branch), await find(values.to ?? "HEAD")];
				const from = (await git!.run(["rev-list", last, `^${to}`, "--"])).split("\n").filter(Boolean);
				if (!from.length)
					throw new Refused(`${branch} is part of ${short(to)} already. There is nothing to say.`);
				const { run: _, ...by } = await signature();
				const open = await memory();
				const before = new Set(
					(await open.standing(to)).flatMap((s) => (s.state === "elsewhere" ? s.piece.id : [])),
				);
				await open.landed(from, to, by);
				const back = (await open.standing(to)).filter(
					(s) => before.has(s.piece.id) && s.state !== "elsewhere",
				);
				if (values.json) json({ from, to, pieces: back.map(({ piece }) => piece.id) });
				else {
					const what = `${plural(from.length, "commit")} of ${visible(branch)} came in with ${short(to)}.`;
					console.log(`${what} ${back.length ? "Known here now:" : "That brings nothing new here."}`);
					list(back);
				}
				return 0;
			}
			case "prove":
				return await prove(await memory(), git!.root, proofs, rest, values, json);
			case "graph": {
				const depth = whole(values.depth, "depth");
				const { nodes, edges } = await (await memory()).graph({
					...(rest[0] && { around: rest[0] }),
					...(depth && { depth }),
					...(values.at && { at: values.at }),
				});
				if (values.json) {
					json({ nodes, edges });
					return 0;
				}
				if (!nodes.length) console.log("Nothing is connected yet.");
				const byId = new Map(nodes.map((node) => [node.id, node]));
				const label = (id: string) => {
					const node = byId.get(id);
					if (node?.type === "piece") return `${short(id)} ${node.label}`;
					return node?.type === "symbol" ? id.replace(/^symbol:/, "") : (node?.label ?? id);
				};
				for (const node of nodes) {
					const out = edges.filter((edge) => edge.from === node.id);
					if (!out.length) continue;
					const state = node.state ? ` ${paint(colors[node.state], node.state)}` : "";
					console.log(`${paint("bold", label(node.id))}${state}`);
					for (const edge of out) {
						console.log(
							`  ${paint("dim", edge.type.replaceAll("_", " ").padEnd(13))} ${visible(label(edge.to))}`,
						);
					}
				}
				return 0;
			}
		}
		return 2;
	} finally {
		const open = crosstie as Crosstie | null;
		if (open?.notice) console.error(paint("yellow", open.notice));
		open?.close();
		git?.close();
	}
}

/** Connects this computer. The code works once: what is kept is a token that can be taken back. */
async function connectCloud(home: string, address: string | undefined, values: Options): Promise<number> {
	const { addressOf, Away, connectTo, cloudOf, disconnect } = await import("./cloud.ts");
	if (values.forget) {
		disconnect(home);
		console.log(
			"This computer isn't connected any more. Its copies stay. On the page of your memory, disconnect it too.",
		);
		return 0;
	}
	if (!address) {
		const kept = cloudOf(home);
		console.log(
			kept
				? `Connected to ${kept.url}`
				: "Everything is on this computer only. That is enough for the coding tools here. Chats on the web and on your phone can't reach it: for them, connect the cloud with crosstie cloud ADDRESS.",
		);
		return kept ? 0 : 1;
	}
	let url: string;
	try {
		url = addressOf(address);
	} catch (error) {
		throw new Refused((error as Error).message);
	}
	const code =
		process.env.CROSSTIE_CODE ??
		(interactive ? await hidden(`The code from ${url}/connected, under Computers: `) : "");
	if (!code.trim())
		throw new Refused(`It needs a code from ${url}/connected: type it here, or put it in CROSSTIE_CODE.`);
	try {
		await connectTo(home, url, code.trim(), hostname());
	} catch (error) {
		if (error instanceof Away) throw new Refused(`${url} wasn't connected. ${error.message}`);
		throw error;
	}
	console.log(`This computer is connected to ${url}. To share a project, go to its folder: crosstie share`);
	return 0;
}
/** Asks for something that shouldn't stay on the screen. */
async function hidden(question: string): Promise<string> {
	const quiet = new Writable({ write: (_text, _encoding, done) => done() });
	const reader = createInterface({ input: process.stdin, output: quiet, terminal: true });
	process.stdout.write(question);
	try {
		return await reader.question("");
	} finally {
		reader.close();
		process.stdout.write("\n");
	}
}

/** Runs until someone stops it. */
async function showMap(project: string | null, values: Options): Promise<number> {
	const { serveMap } = await import("./map/server.ts");
	const { url } = await serveMap(values.port === undefined ? 0 : whole(values.port, "port"));
	const address = `${url}/${project ? `?${new URLSearchParams({ project })}` : ""}`;
	if (values.json) console.log(JSON.stringify({ url: address }));
	else console.log(`The map is at ${address}\nCtrl+C stops it.`);
	return new Promise(() => {});
}

/** The file in "src/a.ts#name" or "src/a.ts:10-20". A name can have those signs in it too. */
function fileIn(folder: string, text: string): string {
	return existsSync(resolve(folder, text)) ? text : text.replace(/#.*$|:\d+(?:[-–]\d+)?$/su, "");
}
/** What someone in a folder further down types, seen from the top. A path from the top is fine too. */
function fromTop(root: string, text: string): string {
	const here = realpathSync(process.cwd());
	const down = relative(root, here).replaceAll("\\", "/");
	if (!down || down === ".." || down.startsWith("../") || !existsSync(resolve(here, fileIn(here, text))))
		return text;
	return text.startsWith("/") ? text : posix.join(down, text);
}

/** Files that differ from the last commit, staged or not. */
async function changed(git: import("./git.ts").Git): Promise<string[]> {
	const args = (await git.info("HEAD"))
		? ["diff", "--name-only", "--no-renames", "--no-ext-diff", "--ignore-submodules=all", "-z", "HEAD", "--"]
		: ["ls-files", "-z"];
	return (await git.run(args)).split("\0").filter(Boolean);
}
/** Paths as someone in this folder types them, from the top of the repository. */
async function paths(git: import("./git.ts").Git, typed: string[]): Promise<string[]> {
	const here = realpathSync(process.cwd());
	return typed.map((path) => {
		const from = relative(git.root, resolve(here, path)).replaceAll("\\", "/");
		if (from.startsWith("../") || from === "..") throw new Refused(`${path} is outside this repository.`);
		return from;
	});
}

/**
 * The commands that were written in this machine's terminal, or agreed to. A proof that came with a sync, or
 * from a model, is someone else's shell command. This list never leaves the machine, so nobody can put themselves on it.
 */
class Proofs {
	#folder: string;
	#path: string;
	#known: Set<string>;
	constructor(folder: string) {
		this.#folder = folder;
		this.#path = join(folder, "proofs");
		this.#known = new Set(existsSync(this.#path) ? readFileSync(this.#path, "utf8").split("\n") : []);
	}
	#mark(proof: string) {
		return createHash("sha256").update(proof).digest("hex");
	}
	has(proof: string) {
		return this.#known.has(this.#mark(proof));
	}
	trust({ proof }: Pick<Piece, "proof">) {
		if (!proof || this.has(proof)) return;
		this.#known.add(this.#mark(proof));
		mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
		appendFileSync(this.#path, `${this.#mark(proof)}\n`, { mode: 0o600 });
	}
}

const running = new Set<ChildProcess>();
/** Shorter than the library waits, so that nothing is left running when it gives up. */
const PROOF_TIME = 110_000;

/** Runs a proof with the rights of whoever started us, which is why they are asked first. */
const exec: Exec = (command, cwd) =>
	new Promise((resolve) => {
		// A group of its own, so that stopping it stops what it started.
		const child = spawn("sh", ["-c", command], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
		running.add(child);
		let output = "";
		const take = (data: Buffer) => {
			output = (output + data).slice(-20_000);
		};
		child.stdout.on("data", take);
		child.stderr.on("data", take);
		let late = false;
		const timer = setTimeout(() => {
			late = true;
			stop(child);
		}, PROOF_TIME);
		const done = (code: number, more = "") => {
			clearTimeout(timer);
			running.delete(child);
			resolve({ code, output: output + more });
		};
		child.on("error", (error) => done(127, error.message));
		// 126 and up: it couldn't run or was stopped, which says nothing about the claim.
		child.on("close", (code) =>
			done(late ? 137 : (code ?? 128), late ? `\nStopped after ${PROOF_TIME / 1000} seconds.` : ""),
		);
	});
function stop(child: ChildProcess) {
	try {
		if (child.pid) process.kill(-child.pid, "SIGKILL");
	} catch {
		// It ended by itself.
	}
}

async function prove(
	crosstie: Crosstie,
	root: string,
	proofs: Proofs,
	ids: string[],
	values: Options,
	json: (value: unknown) => void,
): Promise<number> {
	const { short } = await import("./tools.ts");
	let pieces: Piece[];
	if (ids.length) {
		pieces = [];
		for (const id of ids) {
			const found = await crosstie.show(id);
			if (!found) throw new Refused(`There is no piece ${id}.`);
			if (!found.piece.proof) throw new Refused(`${id} has no proof to run.`);
			if (!pieces.some((piece) => piece.id === found.piece.id)) pieces.push(found.piece);
		}
	} else {
		pieces = (await crosstie.standing())
			.filter(({ piece, state }) => state === "check" && piece.proof)
			.map(({ piece }) => piece);
	}
	if (!pieces.length) {
		if (values.json) json([]);
		else console.log("No piece that needs checking has a proof.");
		return 0;
	}

	// What is asked goes to stderr, so that --json stays clean.
	const tell = (text: string) => console.error(text);
	const known = pieces.filter((piece) => proofs.has(piece.proof!));
	const foreign = pieces.filter((piece) => !proofs.has(piece.proof!));
	const show = (some: Piece[]) => {
		for (const piece of some) {
			tell(`  ${short(piece.id)} ${visible(piece.claim)}`);
			tell(`${visible(piece.proof!).replace(/^/gm, "      $ ")}`);
		}
	};
	const ask = async (question: string) => {
		if (!interactive) return false;
		const terminal = createInterface({ input: process.stdin, output: process.stderr });
		try {
			return /^y(es)?$/i.test((await terminal.question(`${question} [y/N] `)).trim());
		} finally {
			terminal.close();
		}
	};
	const chosen: Piece[] = [];
	const skipped: Piece[] = [];
	const decide = async (some: Piece[], title: string, sure: boolean | undefined) => {
		if (!some.length) return;
		tell(title);
		show(some);
		const yes = sure || (await ask(`Run ${some.length === 1 ? "it" : `these ${some.length}`} in ${root}?`));
		(yes ? chosen : skipped).push(...some);
	};
	await decide(known, "Written or agreed to on this machine:", values.yes || values["trust-all"]);
	await decide(
		foreign,
		"Written elsewhere, or by a model. Read them before you agree, they run as you:",
		values["trust-all"],
	);
	for (const piece of chosen) proofs.trust(piece);

	const results = chosen.length
		? await crosstie.prove(
				exec,
				chosen.map((piece) => piece.id),
			)
		: [];
	if (values.json) json(results);
	else {
		for (const { piece, result, output } of results) {
			const color = { confirmed: "green", refuted: "red", error: "yellow" } as const;
			const claim = pieces.find(({ id }) => id === piece)?.claim ?? "";
			console.log(
				`${paint("cyan", short(piece))} ${paint(color[result], result.padEnd(9))} ${visible(claim)}`,
			);
			if (result !== "confirmed" && output.trim()) {
				console.log(visible(output.trim().split("\n").slice(-10).join("\n")).replace(/^/gm, "    "));
			}
		}
	}
	if (skipped.length) {
		const how = skipped.every((piece) => proofs.has(piece.proof!)) ? "--yes" : "--trust-all";
		tell(
			`${plural(skipped.length, "proof")} not run.${interactive ? "" : ` Nobody is here to ask. ${how} runs ${skipped.length === 1 ? "it" : "them"}.`}`,
		);
	}
	if (results.some(({ result }) => result === "refuted")) return 1;
	return results.some(({ result }) => result === "error") || skipped.length ? 2 : 0;
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
	process.on(signal, () => {
		for (const child of running) stop(child);
		process.exit(130);
	});
}
// `crosstie log | head` closes the pipe early, and that is fine.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
	if (error.code === "EPIPE") process.exit(0);
	throw error;
});

main().then(
	(code) => {
		process.exitCode = code;
	},
	(error: Error) => {
		console.error(`crosstie: ${visible(error.message)}`);
		if (process.env.DEBUG && !(error instanceof Refused)) console.error(error.stack);
		process.exitCode = 2;
	},
);
