// The one worker that makes builds and tries them: one thing at a time, at low priority, stopped cleanly.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statfsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Trial } from "../../shared/engine.ts";
import type { Hub } from "../hub.ts";
import { token } from "../secrets.ts";
import {
	type BuildRow,
	buildFolder,
	buildRow,
	EngineProblem,
	type EngineRow,
	engineFolder,
	engineRow,
	logPath,
	memory,
	promote,
	runnable,
	tidy,
} from "./builds.ts";
import { recipes } from "./catalogue.ts";
import { facts } from "./facts.ts";
import { BuildLog, progressOf, whatWentWrong } from "./log.ts";
import { cleanEnv, endLeftover, Failed, run } from "./process.ts";
import { jobs, type Recipe, type Step } from "./recipe.ts";
import { findRelease, releaseCommit, unpackRelease } from "./release.ts";
import { tryBuild } from "./trial.ts";
import { check, fetchSource } from "./upstream.ts";

type Work = {
	/** Builds to try again, before the queued ones in the database. */
	again: string[];
	active: { build: string; stop: AbortController } | null;
	running: Promise<void> | null;
};
const works = new WeakMap<Hub, Work>();
function workOf(hub: Hub): Work {
	let work = works.get(hub);
	if (!work) {
		const started: Work = { again: [], active: null, running: null };
		work = started;
		works.set(hub, started);
		hub.onClose(() => started.running);
	}
	return work;
}

const recipeOf = (engine: EngineRow): Recipe => {
	const recipe = recipes.get(engine.recipe);
	if (!recipe) throw new EngineProblem("This version of the hub doesn't know how to build this engine.");
	return recipe;
};

function setState(hub: Hub, id: string, state: BuildRow["state"], error: string | null = null) {
	hub.db.run("UPDATE builds SET state = ?, error = ? WHERE id = ?", state, error, id);
	hub.bus.tell("builds", id);
	hub.bus.tell("engines", buildRow(hub, id).engine);
}

/** Puts a commit in the queue. The same commit is never built twice; one that failed or was removed starts over. */
function enqueue(hub: Hub, engine: EngineRow, sha: string, label: string, origin: BuildRow["origin"]) {
	const old = hub.db.get<BuildRow>(
		"SELECT * FROM builds WHERE engine = ? AND sha = ? AND origin = ?",
		engine.id,
		sha,
		origin,
	);
	const now = hub.now().toISOString();
	let id = old?.id;
	if (!old) {
		id = token();
		hub.db.run(
			"INSERT INTO builds (id, engine, sha, label, origin, state, created_at) VALUES (?, ?, ?, ?, ?, 'queued', ?)",
			id,
			engine.id,
			sha,
			label,
			origin,
			now,
		);
	} else if (old.state === "failed" || old.state === "removed") {
		hub.db.run(
			`UPDATE builds SET state = 'queued', label = ?, path = NULL, bytes = 0, trial = NULL, error = NULL,
			started_at = NULL, finished_at = NULL, created_at = ? WHERE id = ?`,
			label,
			now,
			old.id,
		);
	} else if (old.state === "ready" || old.state === "trying") {
		throw new EngineProblem(`${label} is already here. There is nothing newer to build.`);
	}
	hub.bus.tell("builds", id);
	hub.bus.tell("engines", engine.id);
	pump(hub);
	return id!;
}

/** Builds the newest upstream commit, from its source. */
export async function requestBuild(hub: Hub, engineId: string): Promise<string> {
	const recipe = recipeOf(engineRow(hub, engineId));
	// Nothing to compile: what the project publishes is the build.
	if (!recipe.steps) return requestRelease(hub, engineId);
	const machine = await recipe.machine();
	if (!machine.canBuild) {
		const missing = machine.tools.filter((tool) => !tool.found);
		if (!missing.length) throw new EngineProblem("The hub can't build engines on this kind of machine yet.");
		throw new EngineProblem(
			`This machine can't build yet. Missing: ${missing.map((tool) => `${tool.name} (${tool.get})`).join(", ")}.${
				machine.canRelease ? " Or use the project's own release." : ""
			}`,
		);
	}
	if (!engineRow(hub, engineId).upstream_sha) await check(hub, engineId);
	const engine = engineRow(hub, engineId);
	if (!engine.upstream_sha)
		throw new EngineProblem(engine.check_error ?? "The repository hasn't been read yet. Check it first.");
	return enqueue(
		hub,
		engine,
		engine.upstream_sha,
		engine.upstream_label ?? engine.upstream_sha.slice(0, 9),
		"source",
	);
}

/** Uses the project's own release instead of building. */
export async function requestRelease(hub: Hub, engineId: string): Promise<string> {
	const engine = engineRow(hub, engineId);
	const recipe = recipeOf(engine);
	const { ok, note } = recipe.suits(await facts());
	if (!ok) throw new EngineProblem(`${recipe.name} doesn't run on this machine. ${note}.`);
	if (recipe.finish) {
		const missing = (await recipe.machine()).tools.filter((tool) => !tool.found);
		if (missing.length)
			throw new EngineProblem(
				`${recipe.name} needs more on this machine first: ${missing.map((tool) => `${tool.name} (${tool.get})`).join(", ")}.`,
			);
	}
	const release = await findRelease(engine, recipe, hub.closing);
	let sha: string;
	try {
		sha = await releaseCommit(engine, release.tag, hub.closing);
	} catch {
		throw new EngineProblem(
			`Couldn't find out which commit release ${release.tag} is. Try again in a minute.`,
		);
	}
	return enqueue(hub, engine, sha, release.tag, "release");
}

/** Tries a finished build against the current one once more. */
export function requestTrial(hub: Hub, id: string) {
	const build = buildRow(hub, id);
	if (build.state !== "ready") throw new EngineProblem("Only a finished build can be tried.");
	const untried = build.trial && (JSON.parse(build.trial) as Trial).verdict === "untried";
	if (engineRow(hub, build.engine).current_build === id && !untried)
		throw new EngineProblem("This build is the one in use, so there is nothing to compare it with.");
	setState(hub, id, "trying");
	workOf(hub).again.push(id);
	pump(hub);
}

/** Stops a build or a trial, or takes it out of the queue. A build that was finished before its trial stays. */
export function cancel(hub: Hub, id: string) {
	const work = workOf(hub);
	const build = buildRow(hub, id);
	if (work.active?.build === id) work.active.stop.abort();
	else if (build.state === "queued") setState(hub, id, "failed", "Cancelled.");
	else if (work.again.includes(id)) {
		work.again = work.again.filter((one) => one !== id);
		setState(hub, id, "ready");
	} else throw new EngineProblem("This build isn't being worked on.");
}

/** Does what is waiting, one after another. */
function pump(hub: Hub) {
	const work = workOf(hub);
	if (work.running || hub.closing.aborted) return;
	work.running = (async () => {
		while (!hub.closing.aborted) {
			// A trial takes a minute or two and a build up to an hour, so trials go first.
			const again = work.again.shift();
			const queued = again
				? undefined
				: hub.db.get<BuildRow>(
						"SELECT * FROM builds WHERE state = 'queued' ORDER BY created_at, rowid LIMIT 1",
					);
			const id = queued?.id ?? again;
			if (!id) return;
			const stop = new AbortController();
			work.active = { build: id, stop };
			const signal = AbortSignal.any([stop.signal, hub.closing]);
			try {
				if (queued) await make(hub, queued, signal);
				else await tryAgain(hub, id, signal);
			} catch (error) {
				// Only a mistake of ours gets here. The queue goes on.
				console.error(error);
				setState(hub, id, "failed", "Something went wrong in the hub. The details are in its terminal.");
			} finally {
				work.active = null;
				memory(hub).progress.delete(id);
			}
		}
	})().finally(() => {
		work.running = null;
		// Something may have been queued while the last one was being put away.
		if (!hub.closing.aborted && hub.db.get("SELECT 1 FROM builds WHERE state = 'queued'")) pump(hub);
	});
}

/** For tests, and for closing: everything that was waiting is done. */
export const idle = async (hub: Hub) => {
	while (workOf(hub).running) await workOf(hub).running;
};

async function sizeOf(folder: string): Promise<number> {
	let bytes = 0;
	for (const entry of await readdir(folder, { withFileTypes: true, recursive: true }))
		if (entry.isFile()) bytes += (await stat(join(entry.parentPath, entry.name))).size;
	return bytes;
}

async function make(hub: Hub, build: BuildRow, signal: AbortSignal) {
	const engine = engineRow(hub, build.engine);
	const recipe = recipeOf(engine);
	const folder = buildFolder(hub, build);
	const pidFile = join(engineFolder(hub, engine.id), "running.pid");
	const log = new BuildLog(hub, build);
	const { progress } = memory(hub);
	let told = 0;
	const at = (part: number | null) => {
		if (part === null) return;
		progress.set(build.id, part);
		// The page reads the whole list again on this, so only at every whole percent.
		if (Math.abs(part - told) >= 0.01) {
			told = part;
			hub.bus.tell("builds", build.id, { progress: part });
		}
	};
	const doing = async (steps: Step[], cwd: string, env: Record<string, string>) => {
		for (const step of steps) {
			log.line(`\n${step.words}: ${[step.command, ...step.args].join(" ")}`);
			const lines: string[] = [];
			await run(step.command, step.args, {
				cwd,
				env,
				signal,
				gentle: true,
				pidFile,
				line: (text) => {
					log.line(text);
					at(progressOf(text));
					// Progress says nothing about a failure, and a big build has tens of thousands of lines.
					if (progressOf(text) === null && lines.length < 20_000) lines.push(text);
				},
			}).catch((error: Failed) => {
				const why = signal.aborted ? null : whatWentWrong(lines);
				throw why ? new Failed(`${step.words} stopped. ${why}`, error.output) : error;
			});
		}
	};
	hub.db.run("UPDATE builds SET started_at = ? WHERE id = ?", hub.now().toISOString(), build.id);
	setState(hub, build.id, "building");
	try {
		mkdirSync(folder, { recursive: true });
		const disk = statfsSync(folder);
		const { backend } = await recipe.machine();
		const room = recipe.roomBytes(backend);
		if (disk.bavail * disk.bsize < room)
			throw new Failed(
				`This needs about ${Math.round(room / 1e9)} GB of free disk while it runs. Free some, then build again.`,
			);
		const bin = join(folder, "bin");
		if (build.origin === "release") {
			const release = await findRelease(engine, recipe, signal, build.label);
			const { file } = await unpackRelease(release, recipe, folder, { signal, line: log.line, progress: at });
			// How far the download was says nothing about what follows.
			progress.delete(build.id);
			await doing(recipe.finish?.({ path: bin, file }) ?? [], bin, cleanEnv(recipe.env?.(bin)));
			if (recipe.releaseIs === "file") rmSync(file, { force: true });
		} else {
			const source = join(folder, "source");
			log.line(`Fetching ${build.label} (${build.sha.slice(0, 9)}) from ${engine.repo}`);
			await fetchSource(engine, build, source, { signal, line: log.line });
			if (!recipe.steps || !recipe.built) throw new Failed("This engine isn't built from source.");
			await doing(recipe.steps({ source, backend, jobs: jobs() }), source, cleanEnv());
			mkdirSync(bin, { recursive: true });
			for (const program of recipe.programs) {
				const from = join(source, recipe.built, program);
				if (existsSync(from)) copyFileSync(from, join(bin, program));
				else if (program === recipe.server) throw new Failed(`The build made no ${program}.`);
			}
			// Gigabytes of source and object files that nothing needs any more.
			rmSync(source, { recursive: true, force: true });
		}
		hub.db.run("UPDATE builds SET path = ?, bytes = ? WHERE id = ?", bin, await sizeOf(folder), build.id);
		const { server, env } = runnable(hub, buildRow(hub, build.id))!;
		await run(server, recipe.version, {
			signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
			env: cleanEnv(env),
			line: log.line,
		}).catch((error: Failed) => {
			throw signal.aborted
				? error
				: new Failed(`It was made, but doesn't start on this machine. ${error.output.trim().slice(-300)}`);
		});
		progress.delete(build.id);
		setState(hub, build.id, "trying");
		const trial = await tryBuild(hub, buildRow(hub, build.id), signal, log.line);
		if (trial.verdict === "broken" && trial.current) throw new Failed(trial.words);
		await finished(hub, build.id, trial);
		log.line(`\n${trial.words}`);
	} catch (error) {
		if (!(error instanceof Failed || error instanceof EngineProblem) && !signal.aborted) throw error;
		const words = hub.closing.aborted
			? "The hub was closed during this. Build it again."
			: signal.aborted
				? "Cancelled."
				: (error as Error).message;
		log.line(`\n${words}`);
		rmSync(folder, { recursive: true, force: true });
		hub.db.run(
			"UPDATE builds SET path = NULL, bytes = 0, finished_at = ? WHERE id = ?",
			hub.now().toISOString(),
			build.id,
		);
		setState(hub, build.id, "failed", words);
	} finally {
		log.flush();
	}
}

/** Writes the verdict down, and switches when that was asked for or nothing is in use yet. */
async function finished(hub: Hub, id: string, trial: Trial) {
	const now = hub.now().toISOString();
	hub.db.run(
		"UPDATE builds SET trial = ?, finished_at = coalesce(finished_at, ?) WHERE id = ?",
		JSON.stringify(trial),
		now,
		id,
	);
	setState(hub, id, "ready");
	const engine = engineRow(hub, buildRow(hub, id).engine);
	const first = !engine.current_build && trial.verdict !== "broken";
	const earned = engine.auto_promote && (trial.verdict === "better" || trial.verdict === "same");
	if (first || earned) {
		promote(hub, id);
		// What is new is counted from the build in use, which just changed.
		await check(hub, engine.id);
	}
	tidy(hub, engine.id);
}

async function tryAgain(hub: Hub, id: string, signal: AbortSignal) {
	const build = buildRow(hub, id);
	const log = new BuildLog(hub, build, true);
	try {
		const trial = await tryBuild(hub, build, signal, log.line);
		await finished(hub, id, trial);
		log.line(`\n${trial.words}`);
	} catch (error) {
		if (!(error instanceof Failed) && !signal.aborted) throw error;
		setState(hub, id, "ready", signal.aborted ? null : (error as Error).message);
	} finally {
		log.flush();
	}
}

export function readLog(hub: Hub, id: string): string {
	const path = logPath(hub, buildRow(hub, id));
	return existsSync(path) ? readFileSync(path, "utf8") : "";
}

/** After a start: what a killed hub left behind is stopped and marked, and what was waiting goes on. */
export async function resume(hub: Hub) {
	for (const { id } of hub.db.all<{ id: string }>("SELECT id FROM engines")) {
		await endLeftover(join(engineFolder(hub, id), "running.pid"), engineFolder(hub, id));
	}
	for (const build of hub.db.all<BuildRow>("SELECT * FROM builds WHERE state IN ('building', 'trying')")) {
		if (build.state === "trying" && build.finished_at) setState(hub, build.id, "ready");
		else {
			rmSync(buildFolder(hub, build), { recursive: true, force: true });
			hub.db.run("UPDATE builds SET path = NULL, bytes = 0 WHERE id = ?", build.id);
			setState(hub, build.id, "failed", "The hub stopped in the middle of this. Build it again.");
		}
	}
	pump(hub);
}
