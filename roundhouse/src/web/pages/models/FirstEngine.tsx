import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { Engine, Machine, RecipeInfo } from "../../../shared/engine.ts";
import { api, read } from "../../lib/data.ts";
import { Button, Lamp, Meter } from "../../ui/index.tsx";
import { noEngines } from "./AddEngine.tsx";
import { act } from "./data.ts";
import { Ask } from "./dialogs.tsx";

const row = "flex flex-wrap items-center gap-x-4 gap-y-2 text-sm";
const quiet = { autoBuild: false, autoPromote: false };

/**
 * Model files need a program to run them. While there is none, this gets it in one step, shows how far it is, and says
 * when they can be used. Afterwards it is gone: engines have a section of their own.
 */
export function FirstEngine(props: {
	engines: (Engine & { canRelease?: boolean })[];
	recipes: RecipeInfo[];
	machines: Record<string, Machine>;
}) {
	const { engines } = props;
	const [asking, setAsking] = useState(false);
	const navigate = useNavigate();
	const ready = engines.some((engine) => engine.current);
	const waited = useRef(false);
	useEffect(() => {
		if (!ready) waited.current = true;
	}, [ready]);

	if (ready) {
		if (!waited.current) return null;
		return (
			<div data-slot="first-engine" className={row}>
				<Lamp state="go">The engine is ready. A model starts by itself when you use it.</Lamp>
				<Button small onPress={() => navigate("/chat")}>
					Open Chat
				</Button>
			</div>
		);
	}

	const recipe = props.recipes.find((one) => one.id === "llama.cpp");
	const machine = recipe && props.machines[recipe.id];
	const builds = engines.flatMap((engine) => engine.builds.map((build) => ({ engine, build })));
	const busy = builds.find(({ build }) => ["queued", "building", "trying"].includes(build.state));
	if (busy) {
		const { build, engine } = busy;
		const doing =
			build.state === "trying"
				? `Trying ${engine.name} with a few prompts`
				: build.state === "queued"
					? `${engine.name} is next in line`
					: build.origin === "release"
						? `Downloading ${engine.name}`
						: `Building ${engine.name}, which takes a while`;
		return (
			<div data-slot="first-engine" className={row}>
				{build.progress !== null && build.state === "building" ? (
					<div className="w-full max-w-md">
						<Meter label={doing} words={`${Math.floor(build.progress * 100)}%`} used={build.progress} />
					</div>
				) : (
					<Lamp state="work">{doing}</Lamp>
				)}
			</div>
		);
	}

	const releasable = engines.find((engine) => engine.canRelease);
	const failed = builds.find(({ build }) => build.state === "failed" && build.error);
	const canGet = releasable ?? (engines.length === 0 && machine?.canRelease);
	return (
		<div data-slot="first-engine" className={row}>
			<Lamp state={failed ? "halt" : "look"}>
				{failed
					? `The engine didn't work: ${failed.build.error}`
					: canGet
						? "These need an engine to run on."
						: machine && !machine.canBuild && machine.tools.every((tool) => tool.found)
							? noEngines
							: "These need an engine to run on. There is no ready-made one for this machine, so add and build one below."}
			</Lamp>
			{canGet && (
				<Button
					small
					look="main"
					onPress={() =>
						releasable
							? act(read(api.engines[":id"].release.$post({ param: { id: releasable.id } })))
							: setAsking(true)
					}
				>
					{failed ? "Try again" : "Get the engine"}
				</Button>
			)}
			{asking && recipe && machine && (
				<Ask
					title={`Get ${recipe.name}`}
					send="Download and use it"
					sending="Looking for the newest one"
					ready
					onSend={async () => {
						// After a first try that got only this far, the engine is there already.
						const { id } =
							releasable ??
							(await read(
								api.engines.$post({
									json: { recipe: recipe.id, ...quiet, runsItsCode: true },
								}),
							));
						// From here on the engine is in its section, and what goes wrong is said there and here.
						await read(api.engines[":id"].release.$post({ param: { id } }));
					}}
					onClose={() => setAsking(false)}
				>
					<p className="text-sm">
						The hub downloads the newest ready-made program from the project's own releases on GitHub,{" "}
						<code className="font-mono text-[0.93em] wrap-anywhere">
							{recipe.repo.replace(/^https:\/\/|\.git$/g, "")}
						</code>
						, and runs it on this machine to answer you. It runs GGUF models on nearly any processor or
						graphics card. This one uses: {machine.releaseWords}.
					</p>
					<p className="text-sm text-muted-foreground">
						New versions are shown and never used without you. To build it yourself or use another engine,
						choose Add an engine below instead.
					</p>
				</Ask>
			)}
		</div>
	);
}
