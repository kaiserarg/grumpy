import { useState } from "react";
import type { Machine, RecipeInfo } from "../../../shared/engine.ts";
import { api, read } from "../../lib/data.ts";
import { Button, Dialog, Field, Switch, say } from "../../ui/index.tsx";
import { Ask } from "./dialogs.tsx";

export const followHelp = "branch:NAME, tag:PATTERN (# is any number) or commit:SHA";

export const noEngines =
	"The hub can't build or download engines on Windows yet. Start Ollama or LM Studio instead: the hub finds them by itself.";

export function Missing({ tools, canBuild }: { tools: Machine["tools"]; canBuild: boolean }) {
	return (
		<div className="models-missing">
			<p>{canBuild ? "To use the graphics card:" : "To build from source, this machine still needs:"}</p>
			<dl>
				{tools.map((tool) => (
					<div key={tool.name}>
						<dt>{tool.name}</dt>
						<dd>
							{tool.why} <code>{tool.get}</code>
						</dd>
					</div>
				))}
			</dl>
		</div>
	);
}

export function AddEngine(props: {
	recipes: RecipeInfo[];
	machines: Record<string, Machine>;
	onClose: () => void;
}) {
	const recipe = props.recipes[0];
	const machine = recipe && props.machines[recipe.id];
	const [repo, setRepo] = useState(recipe?.repo ?? "");
	const [follow, setFollow] = useState(recipe?.follow ?? "");
	const [yes, setYes] = useState(false);
	const [autoBuild, setAutoBuild] = useState(false);
	if (!recipe || !machine) return null;
	const own = repo.trim() === recipe.repo;
	const missing = machine.tools.filter((tool) => !tool.found);
	if (!machine.canBuild && !machine.canRelease && !missing.length)
		return (
			<Dialog
				open
				onClose={props.onClose}
				title="Add an engine"
				actions={<Button onPress={props.onClose}>Close</Button>}
			>
				<p>{noEngines}</p>
			</Dialog>
		);
	return (
		<Ask
			title="Add an engine"
			send="Add engine"
			sending="Looking at the repository"
			ready={yes && !!repo.trim() && !!follow.trim()}
			onSend={async () => {
				const json = {
					recipe: recipe.id,
					repo,
					follow,
					autoBuild,
					autoPromote: false,
					runsItsCode: true as const,
				};
				await read(api.engines.$post({ json }));
				say("Added. Build it, or get the ready-made one, to run models on it.");
			}}
			onClose={props.onClose}
		>
			<p>
				{recipe.name}, or a fork of it. {recipe.about} On this machine it uses {machine.backendWords}.
			</p>
			<Field label="Git repository" mono value={repo} onChange={setRepo} inputMode="url" />
			<Field label="What to follow" mono value={follow} onChange={setFollow} help={followHelp} />
			<Switch on={autoBuild} onChange={setAutoBuild}>
				Build new versions by itself
			</Switch>
			<Switch on={yes} onChange={setYes}>
				{own
					? "Building runs this project's code on my machine. That is fine."
					: "I trust this repository. Building runs its code on my machine."}
			</Switch>
			{missing.length > 0 && <Missing tools={missing} canBuild={machine.canBuild} />}
		</Ask>
	);
}
