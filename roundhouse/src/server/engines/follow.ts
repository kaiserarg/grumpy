// Engines themselves: adding, changing, removing, and looking at upstream now and then.
import { rmSync } from "node:fs";
import type { EngineChange, Machine, NewEngine, RecipeInfo } from "../../shared/engine.ts";
import type { Hub } from "../hub.ts";
import { token } from "../secrets.ts";
import { requestBuild, resume } from "./build.ts";
import { EngineProblem, type EngineRow, engineFolder, engineRow, engines, memory } from "./builds.ts";
import { recipes } from "./catalogue.ts";
import { facts } from "./facts.ts";
import { mayHaveRelease } from "./release.ts";
import { check } from "./upstream.ts";

const often = 6 * 60 * 60_000;

export async function overview(hub: Hub) {
	const machines: Record<string, Machine> = {};
	const known: RecipeInfo[] = [];
	const on = await facts();
	for (const recipe of recipes.values()) {
		machines[recipe.id] = await recipe.machine();
		const { id, name, repo, follow, about, make, formats, license, site, needs, notYet, forks, tried } =
			recipe;
		const words = { id, name, repo, follow, about, make, formats, license, site, needs, notYet };
		known.push({ ...words, forks, tried, picky: !!recipe.picky, fits: recipe.suits(on) });
	}
	const list = engines(hub).map((engine) => {
		const recipe = recipes.get(engine.recipe);
		return { ...engine, canRelease: recipe !== undefined && mayHaveRelease(engine, recipe) };
	});
	return { engines: list, recipes: known, machines };
}

export async function addEngine(hub: Hub, wanted: NewEngine): Promise<string> {
	const recipe = recipes.get(wanted.recipe);
	if (!recipe) throw new EngineProblem("There is no such recipe.", 400);
	const repo = wanted.repo ?? recipe.repo;
	const follow = wanted.follow ?? recipe.follow;
	if (!recipe.forks && repo.replace(/\.git$/, "") !== recipe.repo)
		throw new EngineProblem(`The hub can only get ${recipe.name} from its own repository, not a fork.`, 400);
	const { ok, note } = recipe.suits(await facts());
	if (!ok) throw new EngineProblem(`${recipe.name} doesn't run on this machine. ${note}.`);
	if (hub.db.get("SELECT 1 FROM engines WHERE repo = ? AND follow = ?", repo, follow))
		throw new EngineProblem("There is already an engine that follows this.");
	const id = token();
	hub.db.run(
		"INSERT INTO engines (id, name, recipe, repo, follow, auto_build, auto_promote, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
		id,
		wanted.name ??
			(repo === recipe.repo ? recipe.name : new URL(repo).pathname.slice(1).replace(/\.git$/, "")),
		recipe.id,
		repo,
		follow,
		wanted.autoBuild ? 1 : 0,
		wanted.autoPromote ? 1 : 0,
		hub.now().toISOString(),
	);
	hub.bus.tell("engines", id);
	await check(hub, id);
	return id;
}

export async function changeEngine(hub: Hub, id: string, change: EngineChange) {
	const old = engineRow(hub, id);
	const follow = change.follow ?? old.follow;
	hub.db.run(
		"UPDATE engines SET name = ?, follow = ?, auto_build = ?, auto_promote = ? WHERE id = ?",
		change.name ?? old.name,
		follow,
		Number(change.autoBuild ?? old.auto_build),
		Number(change.autoPromote ?? old.auto_promote),
		id,
	);
	if (follow !== old.follow) {
		hub.db.run(
			"UPDATE engines SET upstream_sha = NULL, upstream_label = NULL, upstream_at = NULL, news = NULL WHERE id = ?",
			id,
		);
		await check(hub, id);
	}
	hub.bus.tell("engines", id);
}

export function removeEngine(hub: Hub, id: string) {
	engineRow(hub, id);
	const builds = hub.db.all<{ id: string; state: string }>(
		"SELECT id, state FROM builds WHERE engine = ?",
		id,
	);
	if (builds.some((build) => ["queued", "building", "trying"].includes(build.state)))
		throw new EngineProblem("It is being built. Cancel that first.");
	if (builds.some((build) => memory(hub).held.has(build.id)))
		throw new EngineProblem("A model is running on it. Stop the model first.");
	hub.db.tx(() => {
		hub.db.run(
			"UPDATE local_files SET pinned_build = NULL WHERE pinned_build IN (SELECT id FROM builds WHERE engine = ?)",
			id,
		);
		hub.db.run("DELETE FROM engines WHERE id = ?", id);
	});
	rmSync(engineFolder(hub, id), { recursive: true, force: true });
	hub.bus.tell("engines", id);
}

/** One look at every engine that wasn't looked at for six hours. Builds what is new where that was asked for. */
export async function look(hub: Hub) {
	for (const row of hub.db.all<EngineRow>("SELECT * FROM engines")) {
		if (hub.closing.aborted) return;
		if (row.checked_at && hub.now().getTime() - Date.parse(row.checked_at) < often) continue;
		await check(hub, row.id);
		if (hub.closing.aborted) return;
		const engine = hub.db.get<EngineRow>("SELECT * FROM engines WHERE id = ?", row.id);
		if (!engine?.auto_build || !engine.upstream_sha || engine.check_error) continue;
		// Whatever became of it: a commit that failed or was removed isn't built again without being asked.
		if (hub.db.get("SELECT 1 FROM builds WHERE engine = ? AND sha = ?", row.id, engine.upstream_sha))
			continue;
		await requestBuild(hub, row.id).catch((error: unknown) => {
			if (!(error instanceof EngineProblem)) throw error;
			hub.db.run("UPDATE engines SET check_error = ? WHERE id = ?", error.message, row.id);
			hub.bus.tell("engines", row.id);
		});
	}
}

/** Called once, when the hub starts. */
export async function startEngines(hub: Hub) {
	await resume(hub);
	const go = () => void look(hub).catch((error) => console.error(error));
	go();
	const timer = setInterval(go, 15 * 60_000);
	hub.onClose(() => clearInterval(timer));
}
