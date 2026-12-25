import { type ReactNode, useState } from "react";
import { Radio, RadioGroup } from "react-aria-components";
import { type Format, type Machine, type RecipeInfo, selfInstalled } from "../../../shared/engine.ts";
import { api, read } from "../../lib/data.ts";
import { Button, Dialog, Field, Select, Switch, say } from "../../ui/index.tsx";
import { Ask } from "./dialogs.tsx";

export const followHelp = "branch:NAME, tag:PATTERN (# is any number) or commit:SHA";

export const noEngines =
	"The hub can't build or download engines on Windows yet. Start Ollama or LM Studio instead: the hub finds them by itself.";

const code = "font-mono text-[0.93em] wrap-anywhere";

export function Missing({ tools, canBuild }: { tools: Machine["tools"]; canBuild: boolean }) {
	return (
		<div className="grid gap-2 text-sm">
			<p>{canBuild ? "To use the graphics card:" : "This machine still needs:"}</p>
			<dl className="grid gap-2">
				{tools.map((tool) => (
					<div key={tool.name} className="grid gap-x-3 sm:grid-cols-[7rem_minmax(0,1fr)]">
						<dt className="font-medium">{tool.name}</dt>
						<dd className="text-muted-foreground">
							{tool.why}{" "}
							{tool.get.startsWith("https://") ? (
								<Away to={tool.get}>How to install it</Away>
							) : (
								<code className={code}>{tool.get}</code>
							)}
						</dd>
					</div>
				))}
			</dl>
		</div>
	);
}

const Away = ({ to, children }: { to: string; children: ReactNode }) => (
	<a
		href={to}
		target="_blank"
		rel="noreferrer"
		className="text-foreground underline underline-offset-2 wrap-anywhere"
	>
		{children}
	</a>
);

const runs: Record<Format, string> = {
	gguf: "GGUF files",
	safetensors: "folders of safetensors, as on Hugging Face",
	mlx: "MLX folders",
	basalt: "its own .basalt files",
	strata: "models that Strata has set up",
};
const formats = (recipe: RecipeInfo) => recipe.formats.map((format) => runs[format]).join(" and ");

/** What saying yes leads to, before it is said. */
const does: Record<RecipeInfo["make"], string> = {
	source:
		"The hub follows its repository, and builds it here from source or takes the project's ready-made program, as you choose.",
	program:
		"The hub follows its releases on GitHub, downloads the program, checks its checksum and runs it on this machine.",
	python:
		"The hub follows its releases on GitHub, downloads and checks one, and installs it with the Python packages it asks for into a folder of its own.",
};
const consent: Record<RecipeInfo["make"], string> = {
	source: "Building runs this project's code on my machine. That is fine.",
	program: "This runs the project's program on my machine. That is fine.",
	python: "Installing runs this project's code on my machine. That is fine.",
};

const other = "other";

function Row({ id, name, note, children }: { id: string; name: string; note?: string; children: ReactNode }) {
	return (
		<Radio
			value={id}
			className="group flex cursor-pointer items-start gap-3 px-3 py-2 outline-none hover:bg-muted/50 data-focus-visible:ring-2 data-focus-visible:ring-ring data-focus-visible:ring-inset data-selected:bg-muted"
		>
			<span
				aria-hidden
				className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-input group-data-selected:border-primary"
			>
				<span className="size-2 rounded-full bg-primary opacity-0 group-data-selected:opacity-100" />
			</span>
			<span className="min-w-0 flex-1">
				<span className="flex flex-wrap items-baseline justify-between gap-x-3">
					<span className="font-medium">{name}</span>
					{note && <span className="text-xs text-muted-foreground">{note}</span>}
				</span>
				<span className="block text-muted-foreground">{children}</span>
			</span>
		</Radio>
	);
}

export function AddEngine(props: {
	recipes: RecipeInfo[];
	machines: Record<string, Machine>;
	onClose: () => void;
}) {
	const able = props.recipes.filter((recipe) => recipe.fits.ok);
	const unable = props.recipes.filter((recipe) => !recipe.fits.ok);
	const forked = able.filter((recipe) => recipe.forks);
	const [picked, setPicked] = useState(able[0]?.id ?? "");
	const [like, setLike] = useState(forked[0]?.id ?? "");
	const [repo, setRepo] = useState("");
	const [follow, setFollow] = useState("");
	const [yes, setYes] = useState(false);
	const [autoBuild, setAutoBuild] = useState(false);
	const own = picked !== other;
	const recipe = able.find((one) => one.id === (own ? picked : like));
	const machine = recipe && props.machines[recipe.id];
	if (!recipe || !machine)
		return (
			<Dialog
				open
				onClose={props.onClose}
				title="Add an engine"
				actions={<Button onPress={props.onClose}>Close</Button>}
			>
				<p className="text-sm">{noEngines}</p>
			</Dialog>
		);
	const missing = machine.tools.filter((tool) => !tool.found);
	const to = own ? recipe : { repo: repo.trim(), follow: follow.trim() };
	return (
		<Ask
			title="Add an engine"
			send="Add engine"
			sending="Looking at the repository"
			ready={yes && !!to.repo && !!to.follow}
			onSend={async () => {
				const json = {
					recipe: recipe.id,
					repo: to.repo,
					follow: to.follow,
					autoBuild,
					autoPromote: false,
					runsItsCode: true as const,
				};
				await read(api.engines.$post({ json }));
				say(
					recipe.make === "source"
						? "Added. Build it, or get the ready-made one, to run models on it."
						: "Added. Get the ready-made one to run models on it.",
				);
			}}
			onClose={props.onClose}
		>
			<RadioGroup
				aria-label="Engine"
				value={picked}
				onChange={(id) => {
					setPicked(id);
					// It was said about the other one.
					setYes(false);
				}}
				className="grid divide-y overflow-hidden rounded-lg border text-sm"
			>
				{able.map((one) => (
					<Row key={one.id} id={one.id} name={one.name} note={one.license}>
						{one.about}
					</Row>
				))}
				{forked.length > 0 && (
					<Row id={other} name="Another repository">
						A fork of {forked.map((one) => one.name).join(" or ")}, by its address.
					</Row>
				)}
			</RadioGroup>

			{unable.length > 0 && (
				<div className="grid gap-2 text-sm text-muted-foreground">
					<h3 id="engines-unable" className="font-medium">
						Not for this machine
					</h3>
					<ul aria-labelledby="engines-unable" className="grid gap-1.5">
						{unable.map((one) => (
							<li key={one.id}>
								<span className="font-medium">{one.name}</span>. {one.fits.note}.
							</li>
						))}
					</ul>
				</div>
			)}
			<p className="text-sm text-muted-foreground">
				{selfInstalled.map((one, index) => (
					<span key={one.name}>
						{index > 0 && " and "}
						<Away to={one.site}>{one.name}</Away>
					</span>
				))}{" "}
				install and update themselves. Start one, and the hub finds it.
			</p>

			{own ? (
				<div className="grid gap-2 border-t pt-4 text-sm">
					<p>
						{does[recipe.make]} It runs {formats(recipe)}. <Away to={recipe.repo}>{place(recipe.repo)}</Away>
					</p>
					{!recipe.tried && (
						<p>
							The hub's makers haven't run {recipe.name} with the hub. It was set up from the project's own
							pages.
						</p>
					)}
					{(recipe.fits.note || recipe.notYet) && (
						<p className="text-muted-foreground">
							{recipe.fits.note && `${recipe.fits.note}. `}
							{recipe.notYet}
						</p>
					)}
				</div>
			) : (
				<div className="grid gap-4 border-t pt-4">
					{forked.length > 1 && (
						<Select
							label="Built like"
							options={forked.map((one) => ({ id: one.id, label: one.name }))}
							value={like}
							onChange={setLike}
						/>
					)}
					<Field label="Git repository" mono value={repo} onChange={setRepo} inputMode="url" />
					<Field label="What to follow" mono value={follow} onChange={setFollow} help={followHelp} />
				</div>
			)}
			{missing.length > 0 && <Missing tools={missing} canBuild={machine.canBuild} />}
			<div className="grid justify-items-start gap-3">
				<Switch on={autoBuild} onChange={setAutoBuild}>
					{recipe.make === "source" ? "Build new versions by itself" : "Get new versions by itself"}
				</Switch>
				<Switch on={yes} onChange={setYes}>
					{own ? consent[recipe.make] : "I trust this repository. Building runs its code on my machine."}
				</Switch>
			</div>
		</Ask>
	);
}

const place = (repo: string) => repo.replace(/^https:\/\/|\.git$/g, "");
