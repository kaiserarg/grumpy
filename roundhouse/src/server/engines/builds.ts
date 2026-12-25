// Which builds there are, which one is in use, and which can go. Making them is build.ts.
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Build, BuildState, Engine, Format, Trial } from "../../shared/engine.ts";
import type { Hub } from "../hub.ts";
import { recipes } from "./catalogue.ts";
import type { Recipe } from "./recipe.ts";

export type EngineRow = {
	id: string;
	name: string;
	recipe: string;
	repo: string;
	follow: string;
	auto_build: number;
	auto_promote: number;
	current_build: string | null;
	previous_build: string | null;
	upstream_sha: string | null;
	upstream_label: string | null;
	upstream_at: string | null;
	news: string | null;
	checked_at: string | null;
	check_error: string | null;
	created_at: string;
};
export type BuildRow = {
	id: string;
	engine: string;
	sha: string;
	label: string;
	origin: "source" | "release";
	state: BuildState;
	path: string | null;
	bytes: number;
	trial: string | null;
	error: string | null;
	started_at: string | null;
	finished_at: string | null;
	created_at: string;
};

/** Something a person asked for that can't be done, in words for them. */
export class EngineProblem extends Error {
	status: 400 | 404 | 409;
	constructor(message: string, status: 400 | 404 | 409 = 409) {
		super(message);
		this.name = "EngineProblem";
		this.status = status;
	}
}

type Memory = { held: Map<string, number>; progress: Map<string, number> };
const memories = new WeakMap<Hub, Memory>();
export function memory(hub: Hub): Memory {
	let found = memories.get(hub);
	if (!found) {
		found = { held: new Map(), progress: new Map() };
		memories.set(hub, found);
	}
	return found;
}

export function engineRow(hub: Hub, id: string): EngineRow {
	const row = hub.db.get<EngineRow>("SELECT * FROM engines WHERE id = ?", id);
	if (!row) throw new EngineProblem("There is no such engine.", 404);
	return row;
}
export function buildRow(hub: Hub, id: string): BuildRow {
	const row = hub.db.get<BuildRow>("SELECT * FROM builds WHERE id = ?", id);
	if (!row) throw new EngineProblem("There is no such build.", 404);
	return row;
}

export const engineFolder = (hub: Hub, engine: string) => join(hub.home, "engines", engine);
export const buildFolder = (hub: Hub, build: Pick<BuildRow, "engine" | "sha" | "origin">) =>
	join(
		engineFolder(hub, build.engine),
		`${build.sha.slice(0, 16)}${build.origin === "release" ? "-release" : ""}`,
	);

export const logPath = (hub: Hub, build: Pick<BuildRow, "id" | "engine">) =>
	join(engineFolder(hub, build.engine), "logs", `${build.id}.log`);

/** Where a build's programs are, and what they need around them. */
export type Runnable = {
	id: string;
	engine: string;
	/** The build's folder. */
	path: string;
	server: string;
	env: Record<string, string>;
	recipe: Recipe;
};

export function runnable(hub: Hub, build: BuildRow): Runnable | undefined {
	const recipe = recipes.get(engineRow(hub, build.engine).recipe);
	if (!build.path || !recipe) return;
	return {
		id: build.id,
		engine: build.engine,
		path: build.path,
		server: join(build.path, recipe.server),
		recipe,
		env: recipe.env
			? recipe.env(build.path)
			: // A ready-made release keeps its libraries next to the program.
				build.origin === "release" && process.platform === "linux"
				? { LD_LIBRARY_PATH: build.path }
				: {},
	};
}

/**
 * The build a model should run on: the pinned one, or its engine's current one. With neither chosen, the current one of
 * an engine that runs this format: llama.cpp before the others, one that knows only some models last, then the oldest.
 */
export function buildFor(
	hub: Hub,
	engine: string | null | undefined,
	pinned?: string | null,
	format: Format = "gguf",
): Runnable | undefined {
	const row = pinned
		? hub.db.get<BuildRow>("SELECT * FROM builds WHERE id = ?", pinned)
		: engine
			? hub.db.get<BuildRow>(
					"SELECT builds.* FROM engines JOIN builds ON builds.id = engines.current_build WHERE engines.id = ?",
					engine,
				)
			: automatic(hub, format);
	if (row && ["ready", "trying"].includes(row.state)) return runnable(hub, row);
}

function automatic(hub: Hub, format: Format): BuildRow | undefined {
	const rank = (recipe: Recipe) => (recipe.id === "llama.cpp" ? 0 : recipe.picky ? 2 : 1);
	const [first] = hub.db
		.all<BuildRow & { recipe: string }>(
			`SELECT builds.*, engines.recipe FROM engines JOIN builds ON builds.id = engines.current_build
			ORDER BY engines.created_at, engines.rowid`,
		)
		.flatMap((row) => {
			const recipe = recipes.get(row.recipe);
			return recipe?.formats.includes(format) ? [{ row, rank: rank(recipe) }] : [];
		})
		.sort((a, b) => a.rank - b.rank);
	return first?.row;
}

/** While something runs from a build it isn't removed. Call what comes back when it has stopped. */
export function holdBuild(hub: Hub, build: string): () => void {
	const { held } = memory(hub);
	held.set(build, (held.get(build) ?? 0) + 1);
	let done = false;
	return () => {
		if (done) return;
		done = true;
		const left = held.get(build)! - 1;
		if (left) held.set(build, left);
		else held.delete(build);
	};
}

/** Uses this build from now on. The runner hears it on the bus and moves running models over. */
export function promote(hub: Hub, id: string) {
	const build = buildRow(hub, id);
	const engine = engineRow(hub, build.engine);
	if (engine.current_build === id) return;
	if (build.state !== "ready") throw new EngineProblem("Only a build that is ready can be used.");
	hub.db.run(
		"UPDATE engines SET current_build = ?, previous_build = ?, news = NULL WHERE id = ?",
		id,
		engine.current_build,
		engine.id,
	);
	hub.bus.tell("engines", engine.id);
	hub.bus.tell("builds", id);
}

/** Back to the build before. Doing it twice returns to where you were. */
export function goBack(hub: Hub, engine: string) {
	const { previous_build } = engineRow(hub, engine);
	if (!previous_build) throw new EngineProblem("There is no earlier build to go back to.");
	promote(hub, previous_build);
}

/** Why a build has to stay, or null. */
function neededFor(hub: Hub, build: BuildRow): string | null {
	const engine = engineRow(hub, build.engine);
	if (build.id === engine.current_build) return "It is the one in use.";
	if (memory(hub).held.has(build.id)) return "A model is running on it. Stop the model first.";
	if (["queued", "building", "trying"].includes(build.state))
		return "It is being worked on. Cancel it first.";
	if (hub.db.get("SELECT 1 FROM local_files WHERE pinned_build = ?", build.id))
		return "A model is pinned to it. Let the model follow its engine first.";
	return null;
}

export function removeBuild(hub: Hub, id: string) {
	const build = buildRow(hub, id);
	const reason = neededFor(hub, build);
	if (reason) throw new EngineProblem(`This build can't be removed. ${reason}`);
	rmSync(buildFolder(hub, build), { recursive: true, force: true });
	rmSync(logPath(hub, build), { force: true });
	hub.db.tx(() => {
		hub.db.run("UPDATE builds SET state = 'removed', path = NULL, bytes = 0 WHERE id = ?", id);
		hub.db.run("UPDATE engines SET previous_build = NULL WHERE previous_build = ?", id);
	});
	hub.bus.tell("builds", id);
}

/** Removes old builds. What stays: the one in use, the one before, the newest one waiting for a decision, and any that is needed. */
export function tidy(hub: Hub, engineId: string) {
	const engine = engineRow(hub, engineId);
	const ready = hub.db.all<BuildRow>(
		"SELECT * FROM builds WHERE engine = ? AND state = 'ready' ORDER BY finished_at DESC, rowid DESC",
		engineId,
	);
	const newest = ready[0]?.id;
	for (const build of ready) {
		if (build.id === engine.previous_build || build.id === newest || neededFor(hub, build)) continue;
		removeBuild(hub, build.id);
	}
}

export function toBuild(hub: Hub, row: BuildRow): Build {
	return {
		id: row.id,
		engine: row.engine,
		sha: row.sha,
		label: row.label,
		origin: row.origin,
		state: row.state,
		trial: row.trial ? (JSON.parse(row.trial) as Trial) : null,
		error: row.error,
		bytes: row.bytes,
		progress: memory(hub).progress.get(row.id) ?? null,
		startedAt: row.started_at,
		finishedAt: row.finished_at,
		createdAt: row.created_at,
	};
}

export function toEngine(hub: Hub, row: EngineRow): Engine {
	const builds = hub.db
		.all<BuildRow>(
			"SELECT * FROM builds WHERE engine = ? AND state <> 'removed' ORDER BY created_at DESC, rowid DESC",
			row.id,
		)
		.map((build) => toBuild(hub, build));
	return {
		id: row.id,
		name: row.name,
		recipe: row.recipe,
		repo: row.repo,
		follow: row.follow,
		autoBuild: row.auto_build === 1,
		autoPromote: row.auto_promote === 1,
		current: row.current_build,
		previous: row.previous_build,
		upstream: row.upstream_sha
			? {
					sha: row.upstream_sha,
					label: row.upstream_label ?? row.upstream_sha.slice(0, 9),
					at: row.upstream_at,
				}
			: null,
		news: row.news ? JSON.parse(row.news) : null,
		checkedAt: row.checked_at,
		checkError: row.check_error,
		bytes: builds.reduce((sum, build) => sum + build.bytes, 0),
		builds,
	};
}

export const engines = (hub: Hub): Engine[] =>
	hub.db.all<EngineRow>("SELECT * FROM engines ORDER BY created_at, rowid").map((row) => toEngine(hub, row));
