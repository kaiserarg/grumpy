import { DotsThree } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useDeferredValue, useEffect, useState } from "react";
import type { Engine, Machine as EngineMachine, RecipeInfo } from "../../../shared/engine.ts";
import type { Fit, LocalFile, Machine } from "../../../shared/local.ts";
import { api, read, useLive } from "../../lib/data.ts";
import { ago, bytes, count, short } from "../../lib/words.ts";
import {
	Button,
	Dialog,
	Empty,
	Field,
	IconButton,
	Lamp,
	Menu,
	Meter,
	Problem,
	Select,
	type State,
	say,
} from "../../ui/index.tsx";
import { act } from "./data.ts";
import { Ask } from "./dialogs.tsx";
import { FirstEngine } from "./FirstEngine.tsx";
import { runs, runsOn } from "./runsOn.ts";

export const useFiles = () => useLive(["files"], ["files", "models"], () => read(api.files.$get()));

const fits: Record<Fit["verdict"], [State, string]> = {
	fits: ["go", "Fits"],
	tight: ["look", "Tight"],
	big: ["halt", "Too big"],
};
function Fits({ fit }: { fit: Fit | null }) {
	if (!fit) return <span className="quiet">Not known</span>;
	const [state, word] = fits[fit.verdict];
	return (
		<>
			<Lamp state={state}>{word}</Lamp>
			<small>{fit.note}</small>
		</>
	);
}

const memory = (machine: Machine) =>
	[
		`${bytes(machine.ram)} of memory`,
		...machine.gpus.map((gpu) => `${gpu.name} with ${bytes(gpu.total)}`),
	].join(", ");

export function Files({
	machine,
	files,
	idleMinutes,
	engines,
	recipes,
	machines,
	onGet,
	onOwn,
}: {
	machine: Machine;
	files: LocalFile[];
	idleMinutes: number;
	/** Undefined until they are read. */
	engines: (Engine & { canRelease?: boolean })[] | undefined;
	recipes: RecipeInfo[];
	machines: Record<string, EngineMachine>;
	onGet: () => void;
	onOwn: () => void;
}) {
	const [open, setOpen] = useState<{ what: "settings" | "log" | "remove"; id: string }>();
	const opened = files.find((file) => file.id === open?.id);
	const close = () => setOpen(undefined);
	return (
		<div className="models-part">
			<div className="head">
				<h3>Model files</h3>
				<div className="buttons">
					<Button small onPress={onOwn}>
						Use a file I have
					</Button>
					<Button small onPress={onGet}>
						Get a model
					</Button>
				</div>
			</div>
			{files.length === 0 ? (
				<p className="quiet">
					No model files yet. Get one from Hugging Face, and the hub runs it on its own engine. This machine
					has {memory(machine)}.
				</p>
			) : (
				<table className="table models-files">
					<thead>
						<tr>
							<th>Model</th>
							<th>This machine</th>
							<th>Engine</th>
							<th>State</th>
							<th>
								<span className="sr">Change it</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{files.map((file) => (
							<FileRow
								key={file.id}
								file={file}
								engines={engines ?? []}
								onOpen={(what) => setOpen({ what, id: file.id })}
							/>
						))}
					</tbody>
				</table>
			)}
			{files.length > 0 && <IdleChoice minutes={idleMinutes} />}
			{files.length > 0 && engines && <FirstEngine engines={engines} recipes={recipes} machines={machines} />}
			{opened && open?.what === "settings" && <FileSettings file={opened} onClose={close} />}
			{opened && open?.what === "log" && <FileLog file={opened} onClose={close} />}
			{opened && open?.what === "remove" && <RemoveFile file={opened} onClose={close} />}
		</div>
	);
}

function FileRow({
	file,
	engines,
	onOpen,
}: {
	file: LocalFile;
	engines: Engine[];
	onOpen: (what: "settings" | "log" | "remove") => void;
}) {
	const param = { id: file.id };
	const [state, word] = runs(file);
	const busy = file.run.state === "on" || file.run.state === "starting";
	const on = runsOn(file, engines);
	// It didn't start, and the engine has a build that was good before this one.
	const before =
		file.run.state === "failed" && !file.pinnedBuild
			? on?.engine.builds.find((build) => build.id === on.engine.previous && build.state === "ready")
			: undefined;
	const cancel = () =>
		act(read(api.files[":id"].$delete({ param })), `The download of ${file.label} was cancelled.`);
	return (
		<tr>
			<td>
				<strong>{file.label}</strong>
				<small>{[file.quant, bytes(file.bytes)].filter(Boolean).join(", ")}</small>
			</td>
			<td>{file.state === "downloading" ? null : <Fits fit={file.fit} />}</td>
			<td>{file.state === "ready" && <EngineChoice file={file} engines={engines} />}</td>
			<td>
				{file.state === "downloading" ? (
					<Meter
						label="Downloading"
						words={`${bytes(file.got)} of ${bytes(file.bytes)}`}
						used={file.bytes ? file.got / file.bytes : 0}
					/>
				) : file.state === "failed" ? (
					<>
						<Lamp state="halt">{file.got < file.bytes ? "Download stopped" : "Can't be used"}</Lamp>
						{file.error && <small>{file.error}</small>}
					</>
				) : (
					<>
						<Lamp state={state}>{word}</Lamp>
						{file.run.why && <small>{file.run.why}</small>}
						{on && before && (
							<Button
								small
								onPress={() =>
									act(
										read(api.engines[":id"].back.$post({ param: { id: on.engine.id } })),
										`Back on ${on.engine.name} ${before.label}.`,
									)
								}
							>
								Go back to {before.label}
							</Button>
						)}
						{file.run.since && busy && <small>Since {ago(file.run.since)}</small>}
					</>
				)}
			</td>
			<td className="do">
				<div>
					{file.state === "downloading" && (
						<Button small onPress={cancel}>
							Cancel
						</Button>
					)}
					{file.state === "failed" && file.repo && (
						<Button small onPress={() => act(read(api.files[":id"].retry.$post({ param })))}>
							Try again
						</Button>
					)}
					{file.state === "ready" &&
						(busy ? (
							<Button small onPress={() => act(read(api.files[":id"].stop.$post({ param })))}>
								Stop
							</Button>
						) : (
							<Button
								small
								isDisabled={file.run.state === "stopping"}
								onPress={() => act(read(api.files[":id"].start.$post({ param })))}
							>
								Start
							</Button>
						))}
					{file.state !== "downloading" && (
						<Menu
							button={
								<IconButton small label={`More for ${file.label}`}>
									<DotsThree size={18} weight="bold" />
								</IconButton>
							}
							items={[
								...(file.state === "ready"
									? [
											{ id: "settings", label: "How it runs", onAction: () => onOpen("settings") },
											{ id: "log", label: "Show its log", onAction: () => onOpen("log") },
										]
									: []),
								{ id: "remove", label: "Remove", onAction: () => onOpen("remove") },
							]}
						/>
					)}
				</div>
			</td>
		</tr>
	);
}

const auto = "auto";
/** Where a person says which engine runs a model: whatever works, one engine, or one build of it for good. */
function EngineChoice({ file, engines }: { file: LocalFile; engines: Engine[] }) {
	const first = engines.find((engine) => engine.current);
	const on = runsOn(file, engines);
	if (!engines.some((engine) => engine.builds.some((build) => build.state === "ready")))
		return <span className="quiet">None yet</span>;
	const nameOf = (engine: Engine) =>
		engines.some((other) => other !== engine && other.name === engine.name)
			? `${engine.name}, ${engine.follow.replace(/^\w+:/, "")}`
			: engine.name;
	const using = (engine: Engine) => engine.builds.find((build) => build.id === engine.current)?.label;
	const options = [
		{
			id: auto,
			label: first ? `Automatic (${nameOf(first)})` : "Automatic",
			note: "The first engine below that has a build in use.",
		},
		...engines.flatMap((engine) => [
			{
				id: `engine ${engine.id}`,
				label: nameOf(engine),
				note: engine.current ? `The build in use, now ${using(engine)}.` : "It has no build in use yet.",
				disabled: !engine.current,
			},
			...engine.builds
				.filter((build) => build.state === "ready")
				.map((build) => ({
					id: `build ${engine.id} ${build.id}`,
					label: `${nameOf(engine)} ${build.label}`,
					note: "Stays on this build.",
				})),
		]),
	];
	const value =
		file.pinnedBuild && on
			? `build ${on.engine.id} ${file.pinnedBuild}`
			: file.engine
				? `engine ${file.engine}`
				: auto;
	return (
		<>
			<Select
				label={`Engine for ${file.label}`}
				hideLabel
				options={options}
				value={value}
				onChange={(chosen) => {
					const [, engine = null, pinnedBuild = null] = chosen.split(" ");
					void act(
						read(api.files[":id"].$patch({ param: { id: file.id }, json: { engine, pinnedBuild } })),
						`${file.label} runs on ${options.find((one) => one.id === chosen)?.label} from its next answer.`,
					);
				}}
			/>
			<small>
				{on?.build
					? file.pinnedBuild
						? "Pinned to this build"
						: on.build.label
					: "It has no build in use yet"}
			</small>
		</>
	);
}

/** Loaded models hold gigabytes, so how long they may is a choice to have next to them. */
function IdleChoice({ minutes }: { minutes: number }) {
	const known = [5, 15, 60, 240, 0];
	const words = (one: number) =>
		one === 0
			? "Never"
			: one % 60 === 0
				? `After ${one / 60} ${one === 60 ? "hour" : "hours"}`
				: `After ${one} minutes`;
	return (
		<div className="models-idle">
			<span className="quiet">Take a model out of memory when nobody uses it</span>
			<Select
				label="Take a model out of memory when nobody uses it"
				hideLabel
				options={[...new Set([...known, minutes])].map((one) => ({ id: String(one), label: words(one) }))}
				value={String(minutes)}
				onChange={(chosen) => act(read(api.files.idle.$put({ json: { minutes: Number(chosen) } })))}
			/>
		</div>
	);
}

function RemoveFile({ file, onClose }: { file: LocalFile; onClose: () => void }) {
	return (
		<Ask
			title={`Remove ${file.label}?`}
			send="Remove"
			sending="Removing"
			ready
			onSend={async () => {
				await read(api.files[":id"].$delete({ param: { id: file.id } }));
				say(`${file.label} was removed.`);
			}}
			onClose={onClose}
		>
			<p>
				{file.repo
					? `The file is deleted, which frees ${bytes(file.bytes)}. You can get it again from Hugging Face.`
					: "It leaves this list. The file stays where it is."}
			</p>
			{!file.repo && <p className="quiet mono models-path">{file.path}</p>}
		</Ask>
	);
}

function FileLog({ file, onClose }: { file: LocalFile; onClose: () => void }) {
	const log = useLive(["files", file.id, "log"], ["files"], () =>
		read(api.files[":id"].log.$get({ param: { id: file.id } })),
	);
	return (
		<Dialog
			open
			wide
			onClose={onClose}
			title={`Log of ${file.label}`}
			actions={<Button onPress={onClose}>Close</Button>}
		>
			{log.error ? (
				<Problem error={log.error} />
			) : (
				// biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to get there
				<pre className="models-log" role="log" tabIndex={0} aria-label="Log">
					{log.data?.lines.join("\n") || "It hasn't run since the hub started."}
				</pre>
			)}
		</Dialog>
	);
}

function FileSettings({ file, onClose }: { file: LocalFile; onClose: () => void }) {
	const [context, setContext] = useState(file.context === null ? "" : String(file.context));
	const [args, setArgs] = useState(file.args.join(" "));
	const size = Number(context.replaceAll(",", ""));
	const wrong = context.trim() !== "" && !(Number.isInteger(size) && size >= 512);
	return (
		<Ask
			title={`How ${file.label} runs`}
			send="Save"
			sending="Saving"
			ready={!wrong}
			onSend={() =>
				read(
					api.files[":id"].$patch({
						param: { id: file.id },
						json: {
							context: context.trim() === "" ? null : size,
							args: args.split(/\s+/).filter(Boolean),
						},
					}),
				)
			}
			onClose={onClose}
		>
			<Field
				label="How much it can read at once, in tokens"
				inputMode="numeric"
				value={context}
				onChange={setContext}
				isInvalid={wrong}
				placeholder={
					file.fit ? `${count(file.fit.context)}, picked for this machine` : "Picked for this machine"
				}
				help={`More takes more memory.${file.maxContext ? ` The model was made for up to ${short(file.maxContext)}.` : ""}`}
			/>
			<Field
				label="Extra llama-server arguments"
				mono
				value={args}
				onChange={setArgs}
				placeholder="--threads 6"
				help="Only ones that change how it computes. It uses them from its next start."
			/>
		</Ask>
	);
}

export function OwnFile({ onClose }: { onClose: () => void }) {
	const [path, setPath] = useState("");
	return (
		<Ask
			title="Use a file I have"
			send="Add file"
			sending="Reading it"
			ready={!!path.trim()}
			onSend={async () => {
				const file = await read(api.files.own.$post({ json: { path } }));
				say(`${file.label} is on the list.`);
			}}
			onClose={onClose}
		>
			<Field
				label="Path of the .gguf file"
				mono
				autoFocus
				value={path}
				onChange={setPath}
				placeholder="/home/you/models/model.gguf"
				help="It stays where it is."
			/>
		</Ask>
	);
}

/** Finds a model on Hugging Face and says whether it fits before anything is downloaded. */
export function GetModel({ machine, onClose }: { machine: Machine; onClose: () => void }) {
	const [text, setText] = useState("");
	const [repo, setRepo] = useState<string>();
	const query = usePause(useDeferredValue(text).trim(), 300);
	const found = useQuery({
		queryKey: ["huggingface", query],
		queryFn: ({ signal }) =>
			get<{ repos: Repo[] }>(`/api/files/search?q=${encodeURIComponent(query)}`, signal),
		enabled: !!query,
	});
	return (
		<Dialog
			open
			wide
			onClose={onClose}
			title={repo ?? "Get a model"}
			actions={
				<>
					{repo && <Button onPress={() => setRepo(undefined)}>Back to the search</Button>}
					<Button onPress={onClose}>Close</Button>
				</>
			}
		>
			{repo ? (
				<RepoFiles repo={repo} onClose={onClose} />
			) : (
				<>
					<p>Model files (GGUF) on Hugging Face. This machine has {memory(machine)}.</p>
					<Field
						label="Search"
						type="search"
						autoFocus
						value={text}
						onChange={setText}
						placeholder="qwen4 gguf"
					/>
					{found.error ? (
						<Problem error={found.error} retry={() => void found.refetch()} />
					) : !query ? null : !found.data ? (
						<p className="quiet">Searching</p>
					) : found.data.repos.length === 0 ? (
						<Empty>Nothing on Hugging Face matches "{query}".</Empty>
					) : (
						<table className="table models-repos">
							<thead>
								<tr>
									<th>Repository</th>
									<th className="num">Downloads</th>
									<th className="when">Changed</th>
								</tr>
							</thead>
							<tbody>
								{found.data.repos.map((one) => (
									<tr key={one.repo}>
										<td>
											{one.gated ? (
												<>
													{one.repo}
													<small>Its owner asks for a sign-in on Hugging Face.</small>
												</>
											) : (
												<Button look="bare" className="models-link" onPress={() => setRepo(one.repo)}>
													{one.repo}
												</Button>
											)}
										</td>
										<td className="num">{short(one.downloads)}</td>
										<td className="when">{one.updated ? ago(one.updated) : "–"}</td>
									</tr>
								))}
							</tbody>
						</table>
					)}
				</>
			)}
		</Dialog>
	);
}

function RepoFiles({ repo, onClose }: { repo: string; onClose: () => void }) {
	const { data, error, refetch } = useQuery({
		queryKey: ["huggingface", "repo", repo],
		queryFn: ({ signal }) =>
			get<{ files: RepoFile[] }>(`/api/files/repo?repo=${encodeURIComponent(repo)}`, signal),
		staleTime: 0,
	});
	const download = async (file: string) => {
		await act(
			read(api.files.$post({ json: { repo, file } })).then(onClose),
			"Downloading. The list on this page shows how far it is.",
		);
	};
	if (error) return <Problem error={error} retry={() => void refetch()} />;
	if (!data) return <p className="quiet">Reading what each file needs</p>;
	if (!data.files.length) return <Empty>There are no model files in this repository.</Empty>;
	return (
		<table className="table models-repo-files">
			<thead>
				<tr>
					<th>Size</th>
					<th>This machine</th>
					<th>
						<span className="sr">Download</span>
					</th>
				</tr>
			</thead>
			<tbody>
				{data.files.map((one) => (
					<tr key={one.file}>
						<td>
							<strong>{bytes(one.bytes)}</strong>
							<small title={one.file}>{one.quant ?? one.file}</small>
						</td>
						<td>
							<Fits fit={one.fit} />
						</td>
						<td className="num">
							{one.have ? (
								<span className="quiet">On the list</span>
							) : (
								<Button
									small
									onPress={() => download(one.file)}
									aria-label={`${one.fit?.verdict === "big" ? "Download anyway" : "Download"}: ${one.quant ?? one.file}, ${bytes(one.bytes)}`}
								>
									{one.fit?.verdict === "big" ? "Download anyway" : "Download"}
								</Button>
							)}
						</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

type Repo = import("../../../shared/local.ts").Repo;
type RepoFile = import("../../../shared/local.ts").RepoFile;
/** The typed client knows no query for these two routes. Leaving a search stops it. */
const get = <T,>(path: string, signal: AbortSignal) =>
	read<{ ok: boolean; status: number; json(): Promise<T> }>(fetch(path, { signal }));

/** `value`, once it stopped changing. */
function usePause<T>(value: T, ms: number): T {
	const [settled, settle] = useState(value);
	useEffect(() => {
		const timer = setTimeout(() => settle(value), ms);
		return () => clearTimeout(timer);
	}, [value, ms]);
	return settled;
}
