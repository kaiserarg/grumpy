import { DotsThree } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Build, Engine, Machine, RecipeInfo } from "../../../shared/engine.ts";
import { api, read, useEvents, useLive } from "../../lib/data.ts";
import { ago, bytes, count } from "../../lib/words.ts";
import {
	Button,
	Dialog,
	Field,
	IconButton,
	Lamp,
	Menu,
	Meter,
	Problem,
	Section,
	type State,
	Switch,
	say,
} from "../../ui/index.tsx";
import { act } from "./data.ts";
import { Ask } from "./dialogs.tsx";

export const useEngines = () => useLive(["engines"], ["engines", "builds"], () => read(api.engines.$get()));

type Shown = Engine & { canRelease?: boolean };
type Open =
	| { what: "add" }
	| { what: "log"; build: Build }
	| { what: "trial"; build: Build }
	| { what: "news" | "settings" | "remove"; engine: Shown };

export function Engines(props: {
	engines: Shown[];
	recipes: RecipeInfo[];
	machines: Record<string, Machine>;
}) {
	const [open, setOpen] = useState<Open>();
	const close = () => setOpen(undefined);
	return (
		<Section
			title="Engines"
			tools={
				<Button small onPress={() => setOpen({ what: "add" })}>
					Add an engine
				</Button>
			}
		>
			{props.engines.length === 0 && (
				<p className="quiet models-text">
					An engine runs the model files. The hub follows its git repository, builds new versions next to the
					one in use, and tries them before you switch.
				</p>
			)}
			{props.engines.map((engine) => (
				<OneEngine key={engine.id} engine={engine} machine={props.machines[engine.recipe]} onOpen={setOpen} />
			))}
			{open?.what === "add" && (
				<AddEngine recipes={props.recipes} machines={props.machines} onClose={close} />
			)}
			{open?.what === "log" && <BuildLog build={open.build} onClose={close} />}
			{open?.what === "trial" && <TrialDialog build={open.build} onClose={close} />}
			{open?.what === "news" && <News engine={open.engine} onClose={close} />}
			{open?.what === "settings" && <EngineSettings engine={open.engine} onClose={close} />}
			{open?.what === "remove" && (
				<Ask
					title={`Remove ${open.engine.name}?`}
					send="Remove engine"
					sending="Removing"
					ready
					onSend={async () => {
						await read(api.engines[":id"].$delete({ param: { id: open.engine.id } }));
						say(`${open.engine.name} was removed.`);
					}}
					onClose={close}
				>
					<p>Its builds are deleted, which frees {bytes(open.engine.bytes)}. Your model files stay.</p>
				</Ask>
			)}
		</Section>
	);
}

const follows = (follow: string) =>
	follow.replace(/^(\w+):/, (_, kind) => (kind === "tag" ? "newest tag " : `${kind} `));
const place = (repo: string) => repo.replace(/^https:\/\/(github\.com\/)?/, "").replace(/\.git$/, "");

function OneEngine({
	engine,
	machine,
	onOpen,
}: {
	engine: Shown;
	machine?: Machine;
	onOpen: (open: Open) => void;
}) {
	const param = { id: engine.id };
	const { upstream, news } = engine;
	// One that failed or was cancelled can be built again.
	const have =
		upstream && engine.builds.find((build) => build.sha === upstream.sha && build.state !== "failed");
	const missing = machine?.tools.filter((tool) => !tool.found) ?? [];
	const canBuild = !!machine?.canBuild;
	const differ =
		canBuild && engine.canRelease && machine.releaseWords && machine.releaseWords !== machine.backendWords;
	return (
		<div className="models-engine">
			<div className="head">
				<div>
					<h3>{engine.name}</h3>
					<p className="quiet">
						<a href={engine.repo} target="_blank" rel="noreferrer">
							{place(engine.repo)}
						</a>
						, {follows(engine.follow)}
						{engine.checkedAt && `, checked ${ago(engine.checkedAt)}`}
					</p>
				</div>
				<div className="buttons">
					{upstream && !have && canBuild && (
						<Button
							small
							look={engine.current || engine.canRelease ? undefined : "main"}
							onPress={() => act(read(api.engines[":id"].build.$post({ param })))}
						>
							Build {upstream.label}
						</Button>
					)}
					{engine.canRelease && !have && (
						<Button
							small
							look={engine.current ? undefined : "main"}
							onPress={() => act(read(api.engines[":id"].release.$post({ param })))}
						>
							Get the ready-made one
						</Button>
					)}
					<Menu
						button={
							<IconButton small label={`More for ${engine.name}`}>
								<DotsThree size={18} weight="bold" />
							</IconButton>
						}
						items={[
							{
								id: "check",
								label: "Check for news",
								onAction: () => act(read(api.engines[":id"].check.$post({ param }))),
							},
							...(engine.previous
								? [
										{
											id: "back",
											label: "Go back to the build before",
											note: engine.builds.find((build) => build.id === engine.previous)?.label,
											onAction: () =>
												act(read(api.engines[":id"].back.$post({ param })), "Back on the build before."),
										},
									]
								: []),
							{ id: "settings", label: "Settings", onAction: () => onOpen({ what: "settings", engine }) },
							{ id: "remove", label: "Remove", onAction: () => onOpen({ what: "remove", engine }) },
						]}
					/>
				</div>
			</div>
			{engine.checkError && <Problem error={engine.checkError} />}
			{upstream && !have && (
				<p>
					{news?.count
						? `${count(news.count)} new ${news.count === 1 ? "commit" : "commits"}, up to ${upstream.label}.`
						: `The newest is ${upstream.label}${upstream.at ? `, ${ago(upstream.at)}` : ""}.`}{" "}
					{!!news?.subjects.length && (
						<Button small look="bare" onPress={() => onOpen({ what: "news", engine })}>
							What is new
						</Button>
					)}
				</p>
			)}
			{differ && !have && (
				<p className="quiet">
					Built here it uses the {machine.backendWords}. The ready-made one: {machine.releaseWords}.
				</p>
			)}
			{missing.length > 0 && <Missing tools={missing} canBuild={canBuild} />}
			{engine.builds.length > 0 && (
				<table className="table models-builds">
					<thead>
						<tr>
							<th>Build</th>
							<th>State</th>
							<th>Trial</th>
							<th className="num">On disk</th>
							<th>
								<span className="sr">Change it</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{engine.builds.map((build) => (
							<BuildRow key={build.id} build={build} engine={engine} onOpen={onOpen} />
						))}
					</tbody>
				</table>
			)}
		</div>
	);
}

function Missing({ tools, canBuild }: { tools: Machine["tools"]; canBuild: boolean }) {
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

function BuildRow({ build, engine, onOpen }: { build: Build; engine: Shown; onOpen: (open: Open) => void }) {
	const param = { id: build.id };
	const used = engine.current === build.id;
	const states: Record<Build["state"], [State, string]> = {
		queued: ["work", "Waiting its turn"],
		building: ["work", build.origin === "release" ? "Downloading" : "Building"],
		trying: ["work", "Being tried"],
		ready: used ? ["go", "In use"] : ["idle", "Ready"],
		failed: build.error === "Cancelled." ? ["idle", "Cancelled"] : ["halt", "Failed"],
		removed: ["idle", "Removed"],
	};
	const [state, word] = states[build.state];
	const busy = state === "work";
	const worse = build.trial && ["worse", "broken"].includes(build.trial.verdict);
	return (
		<tr>
			<td>
				<strong>{build.label}</strong>
				<small>
					{build.origin === "release" ? "ready-made" : "built here"}, {ago(build.createdAt)}
				</small>
			</td>
			<td>
				{build.progress !== null && build.state === "building" ? (
					<Meter label={word} words={`${Math.floor(build.progress * 100)}%`} used={build.progress} />
				) : (
					<Lamp state={state}>{word}</Lamp>
				)}
				{build.error && build.error !== "Cancelled." && <small>{build.error}</small>}
			</td>
			<td>
				{build.trial ? (
					<>
						{build.trial.words}
						{build.trial.answers.length > 0 && (
							<Button small look="bare" className="answers" onPress={() => onOpen({ what: "trial", build })}>
								See the answers
							</Button>
						)}
					</>
				) : (
					<span className="quiet">{busy ? "After it is built" : "Not tried"}</span>
				)}
			</td>
			<td className="num">{build.bytes ? bytes(build.bytes) : "–"}</td>
			<td className="do">
				<div>
					{build.state === "ready" && !used && (
						<Button
							small
							onPress={() =>
								act(read(api.engines.builds[":id"].promote.$post({ param })), `${build.label} is in use now.`)
							}
						>
							{engine.previous === build.id ? "Go back to it" : worse ? "Use it anyway" : "Use it"}
						</Button>
					)}
					{busy && (
						<Button small onPress={() => act(read(api.engines.builds[":id"].cancel.$post({ param })))}>
							Cancel
						</Button>
					)}
					<Menu
						button={
							<IconButton small label={`More for build ${build.label}`}>
								<DotsThree size={18} weight="bold" />
							</IconButton>
						}
						items={[
							{ id: "log", label: "Show its log", onAction: () => onOpen({ what: "log", build }) },
							...(build.state === "ready"
								? [
										{
											id: "try",
											label: "Try it again",
											note: "The same prompts as the build in use.",
											onAction: () => act(read(api.engines.builds[":id"].try.$post({ param }))),
										},
									]
								: []),
							...(!used && !busy
								? [
										{
											id: "remove",
											label: "Remove",
											onAction: () =>
												act(
													read(api.engines.builds[":id"].$delete({ param })),
													`${build.label} was removed.`,
												),
										},
									]
								: []),
						]}
					/>
				</div>
			</td>
		</tr>
	);
}

function BuildLog({ build, onClose }: { build: Build; onClose: () => void }) {
	const [text, setText] = useState<string>();
	const [error, setError] = useState<unknown>();
	const box = useRef<HTMLPreElement>(null);
	useEffect(() => {
		read(api.engines.builds[":id"].log.$get({ param: { id: build.id } })).then(
			({ log }) => setText(log),
			setError,
		);
	}, [build.id]);
	useEvents(
		useCallback(
			(event) => {
				const line = (event.data as { line?: unknown } | undefined)?.line;
				if (event.topic === "builds" && event.id === build.id && typeof line === "string")
					setText((before) => (before === undefined ? before : `${before}${line}\n`));
			},
			[build.id],
		),
	);
	useEffect(() => {
		const end = box.current;
		// Someone who scrolled up is reading.
		if (end && end.scrollHeight - end.scrollTop - end.clientHeight < 400) end.scrollTop = end.scrollHeight;
	}, [text]);
	return (
		<Dialog
			open
			wide
			onClose={onClose}
			title={`Log of ${build.label}`}
			actions={<Button onPress={onClose}>Close</Button>}
		>
			{error ? (
				<Problem error={error} />
			) : (
				// biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to get there
				<pre className="models-log" ref={box} role="log" tabIndex={0} aria-label="Log">
					{text || (text === undefined ? "" : "Nothing yet.")}
				</pre>
			)}
		</Dialog>
	);
}

function TrialDialog({ build, onClose }: { build: Build; onClose: () => void }) {
	const { trial } = build;
	if (!trial) return null;
	return (
		<Dialog
			open
			wide
			onClose={onClose}
			title={`Trial of ${build.label}`}
			actions={<Button onPress={onClose}>Close</Button>}
		>
			<p>{trial.words}</p>
			<div className="table-wrap">
				<table className="table models-trial">
					<thead>
						<tr>
							<th>Prompt</th>
							<th>{build.label}</th>
							{trial.current && <th>The one in use then</th>}
						</tr>
					</thead>
					<tbody>
						{trial.answers.map((one) => (
							<tr key={one.prompt}>
								<td>{one.prompt}</td>
								<td>
									{one.next}
									<Lamp state={one.right ? "go" : "halt"}>
										{one.right ? "As expected" : "Not as expected"}
									</Lamp>
								</td>
								{trial.current && <td>{one.current ?? "–"}</td>}
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</Dialog>
	);
}

function News({ engine, onClose }: { engine: Shown; onClose: () => void }) {
	return (
		<Dialog
			open
			wide
			onClose={onClose}
			title={`New in ${engine.name}`}
			actions={<Button onPress={onClose}>Close</Button>}
		>
			<ul className="models-news">
				{engine.news?.subjects.map((one) => (
					<li key={one.sha}>
						<code>{one.sha.slice(0, 7)}</code>
						<span>{one.subject}</span>
						<span className="quiet">{ago(one.at)}</span>
					</li>
				))}
			</ul>
		</Dialog>
	);
}

export const noEngines =
	"The hub can't build or download engines on Windows yet. Start Ollama or LM Studio instead: the hub finds them by itself.";
const followHelp = "branch:NAME, tag:PATTERN (# is any number) or commit:SHA";

function AddEngine(props: { recipes: RecipeInfo[]; machines: Record<string, Machine>; onClose: () => void }) {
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

function EngineSettings({ engine, onClose }: { engine: Shown; onClose: () => void }) {
	const [name, setName] = useState(engine.name);
	const [follow, setFollow] = useState(engine.follow);
	const [autoBuild, setAutoBuild] = useState(engine.autoBuild);
	const [autoPromote, setAutoPromote] = useState(engine.autoPromote);
	return (
		<Ask
			title={`Settings of ${engine.name}`}
			send="Save"
			sending="Saving"
			ready={!!name.trim() && !!follow.trim()}
			onSend={() =>
				read(
					api.engines[":id"].$patch({
						param: { id: engine.id },
						json: { name, follow, autoBuild, autoPromote },
					}),
				)
			}
			onClose={onClose}
		>
			<Field label="Name" value={name} onChange={setName} maxLength={60} />
			<Field label="What to follow" mono value={follow} onChange={setFollow} help={followHelp} />
			<Switch on={autoBuild} onChange={setAutoBuild}>
				Build new versions by itself
			</Switch>
			<Switch on={autoPromote} onChange={setAutoPromote}>
				Switch by itself when the trial says better or the same
			</Switch>
		</Ask>
	);
}
