import { type Build, type Engine, type RecipeInfo, turn } from "../../../shared/engine.ts";
import type { LocalFile } from "../../../shared/local.ts";
import type { State } from "../../ui/index.tsx";

/** The engines that run a file's format, in the order the hub tries them when nobody chose one. */
export function enginesFor(file: LocalFile, engines: Engine[], recipes: RecipeInfo[]): Engine[] {
	const recipe = (engine: Engine) => recipes.find((one) => one.id === engine.recipe);
	const place = (engine: Engine) => turn(recipe(engine) ?? { id: engine.recipe });
	return engines
		.filter((engine) => recipe(engine)?.formats.includes(file.format))
		.sort((a, b) => place(a) - place(b));
}

/** What a file will run on, by the same rule as the hub: its pinned build, its engine's, or the first that has one. */
export function runsOn(
	file: LocalFile,
	engines: Engine[],
	recipes: RecipeInfo[],
): { engine: Engine; build: Build | undefined } | undefined {
	const engine = file.pinnedBuild
		? engines.find((one) => one.builds.some((build) => build.id === file.pinnedBuild))
		: file.engine
			? engines.find((one) => one.id === file.engine)
			: enginesFor(file, engines, recipes).find((one) => one.current);
	const id = file.pinnedBuild ?? engine?.current;
	return engine && { engine, build: engine.builds.find((one) => one.id === id) };
}

/** How a file's server is, as a lamp. */
export function runs(file: LocalFile): [State, string] {
	const words: Record<LocalFile["run"]["state"], [State, string]> = {
		off: ["idle", "Starts when used"],
		starting: ["work", "Loading"],
		on: ["go", file.run.uses ? "Answering" : "Running"],
		stopping: ["work", "Stopping"],
		failed: ["halt", "Didn't start"],
	};
	return words[file.run.state];
}

/** A log of a server or a build: as long as it wants, in a box that scrolls. */
export const logLook =
	"h-[min(28rem,60dvh)] overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg border bg-muted p-3 font-mono text-xs/relaxed";
