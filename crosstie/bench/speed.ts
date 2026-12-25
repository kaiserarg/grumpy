#!/usr/bin/env node
// How long a recall takes: in a new process, again in the same one, and on commits it hasn't seen. See docs/bench.md.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Git } from "../src/git.ts";
import { open } from "../src/index.ts";
import { Ledger } from "../src/ledger.ts";
import { replay } from "./history.ts";
import { write } from "./run.ts";
import { pieces } from "./stores.ts";

const ask = { query: "What is the timeout of the server?", budget: 300 };
const round = (ms: number) => Math.round(ms);

/** Milliseconds of processor time, git's included: on a busy machine the clock says more about the others. Linux only. */
function busy(): number {
	const { user, system } = process.cpuUsage();
	let children = 0;
	try {
		// Fields 16 and 17: user and system time of children that ended, in hundredths of a second.
		const fields = readFileSync("/proc/self/stat", "utf8")
			.replace(/^.*\) /, "")
			.split(" ");
		children = (Number(fields[13]) + Number(fields[14])) * 10;
	} catch {}
	return (user + system) / 1000 + children;
}

/** In a process of its own: what someone waits for who types a command. */
async function first(root: string, at: string[]) {
	const timed = async (commit?: string) => {
		const [start, work] = [performance.now(), busy()];
		await memory.recall({ ...ask, ...(commit && { at: commit }) });
		return `${round(performance.now() - start)} (${round(busy() - work)})`;
	};
	const start = performance.now();
	const memory = await open(root);
	const opened = round(performance.now() - start);
	const [now, again] = [await timed(), await timed()];
	const others: string[] = [];
	for (const commit of at) others.push(await timed(commit));
	memory.close();
	console.log(`opened ${opened}, first ${now}, again ${again}, other commits ${others.join(", ")}`);
}

async function main(source: string, most: number, keep: boolean) {
	const work = mkdtempSync(join(tmpdir(), "crosstie-speed-"));
	process.env.CROSSTIE_HOME = join(work, "home");
	try {
		const root = join(work, "copy");
		execFileSync("git", ["clone", "-q", source, root], { stdio: ["ignore", "ignore", "inherit"] });
		const git = await Git.open(root);
		const { commits, changes } = await replay(git, "HEAD");
		const { notes } = write(changes, new Map(commits.map(({ sha }, i) => [sha, i])));
		// Spread over the whole history, as notes are.
		const some = notes
			.filter((_, i) => i % Math.max(1, Math.floor(notes.length / most)) === 0)
			.slice(0, most);
		const { events } = await pieces(git, some);
		const log = await Ledger.open(git);
		await log.append(events);
		log.close();
		// As it is after a clone: nothing worked out yet.
		rmSync(join(git.common, "crosstie"), { recursive: true, force: true });
		const older = [0.999, 0.99, 0.9, 0.5, 0.2].map((part) => commits[Math.floor(commits.length * part)]!.sha);
		console.log(`${commits.length} commits, ${events.length} pieces`);
		const run = (name: string, commits: string[]) => {
			const out = execFileSync(process.execPath, [import.meta.filename, "--first", root, ...commits]);
			console.log(name, out.toString().trim());
		};
		run("nothing kept yet  ", older);
		run("a new process     ", older);
		execFileSync(
			"git",
			["-c", "user.name=a", "-c", "user.email=a@b", "commit", "-q", "--allow-empty", "-m", "x"],
			{ cwd: root },
		);
		run("after a new commit", []);
		git.close();
	} finally {
		if (keep) console.log(work);
		else rmSync(work, { recursive: true, force: true });
	}
}
const [what = ".", ...rest] = process.argv.slice(2);
if (what === "--first") await first(rest[0]!, rest.slice(1));
else await main(resolve(what), Number(rest[0] ?? 300), rest[1] === "--keep");
