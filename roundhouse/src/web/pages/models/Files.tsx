import { useQuery } from "@tanstack/react-query";
import { EllipsisIcon } from "lucide-react";
import { useDeferredValue, useEffect, useState } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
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
	Section,
	Select,
	type State,
	say,
} from "../../ui/index.tsx";
import { act, note, num, rows } from "./data.ts";
import { Ask } from "./dialogs.tsx";
import { FirstEngine } from "./FirstEngine.tsx";
import { enginesFor, logLook, runs, runsOn } from "./runsOn.ts";

export const useFiles = () => useLive(["files"], ["files", "models"], () => read(api.files.$get()));

const fits: Record<Fit["verdict"], [State, string]> = {
	fits: ["go", "Fits"],
	tight: ["look", "Tight"],
	big: ["halt", "Too big"],
};
function Fits({ fit }: { fit: Fit | null }) {
	if (!fit) return <span className="text-muted-foreground">Not known</span>;
	const [state, word] = fits[fit.verdict];
	return (
		<>
			<Lamp state={state}>{word}</Lamp>
			<p className={note}>{fit.note}</p>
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
}: {
	machine: Machine;
	files: LocalFile[];
	idleMinutes: number;
	/** Undefined until they are read. */
	engines: (Engine & { canRelease?: boolean })[] | undefined;
	recipes: RecipeInfo[];
	machines: Record<string, EngineMachine>;
	onGet: () => void;
}) {
	const [open, setOpen] = useState<{ what: "settings" | "log" | "remove"; id: string }>();
	const opened = files.find((file) => file.id === open?.id);
	const close = () => setOpen(undefined);
	return (
		<Section title="Model files" note={`This machine has ${memory(machine)}.`}>
			{files.length > 0 && engines && <FirstEngine engines={engines} recipes={recipes} machines={machines} />}
			{files.length === 0 ? (
				<Empty
					action={
						<Button look="main" onPress={onGet}>
							Get a model
						</Button>
					}
				>
					No model files yet. Get one from Hugging Face, and the hub runs it on its own engine.
				</Empty>
			) : (
				<>
					<Table stacks className={`lg:table-fixed ${rows}`} data-slot="files">
						<TableHeader>
							<TableRow>
								<TableHead className="w-[21%]">Model</TableHead>
								<TableHead className="w-[22%]">State</TableHead>
								<TableHead>On this machine</TableHead>
								<TableHead className="w-52">Engine</TableHead>
								<TableHead className="w-30">
									<span className="sr-only">Change it</span>
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{files.map((file) => (
								<FileRow
									key={file.id}
									file={file}
									engines={engines ?? []}
									recipes={recipes}
									onOpen={(what) => setOpen({ what, id: file.id })}
								/>
							))}
						</TableBody>
					</Table>
					<IdleChoice minutes={idleMinutes} />
				</>
			)}
			{opened && open?.what === "settings" && <FileSettings file={opened} onClose={close} />}
			{opened && open?.what === "log" && <FileLog file={opened} onClose={close} />}
			{opened && open?.what === "remove" && <RemoveFile file={opened} onClose={close} />}
		</Section>
	);
}

function FileRow({
	file,
	engines,
	recipes,
	onOpen,
}: {
	file: LocalFile;
	engines: Engine[];
	recipes: RecipeInfo[];
	onOpen: (what: "settings" | "log" | "remove") => void;
}) {
	const param = { id: file.id };
	const [state, word] = runs(file);
	const busy = file.run.state === "on" || file.run.state === "starting";
	const on = runsOn(file, engines, recipes);
	// It didn't start, and the engine has a build that was good before this one.
	const before =
		file.run.state === "failed" && !file.pinnedBuild
			? on?.engine.builds.find((build) => build.id === on.engine.previous && build.state === "ready")
			: undefined;
	const cancel = () =>
		act(read(api.files[":id"].$delete({ param })), `The download of ${file.label} was cancelled.`);
	return (
		<TableRow>
			<TableCell>
				<strong className="wrap-anywhere font-medium">{file.label}</strong>
				<p className={note}>
					{[file.quant && !file.label.includes(file.quant) && file.quant, bytes(file.bytes)]
						.filter(Boolean)
						.join(", ")}
				</p>
			</TableCell>
			<TableCell>
				{file.state === "downloading" ? (
					<Meter
						label="Downloading"
						words={`${bytes(file.got)} of ${bytes(file.bytes)}`}
						used={file.bytes ? file.got / file.bytes : 0}
					/>
				) : file.state === "failed" ? (
					<>
						<Lamp state="halt">{file.got < file.bytes ? "Download stopped" : "Can't be used"}</Lamp>
						{file.error && <p className={note}>{file.error}</p>}
					</>
				) : (
					<>
						<Lamp state={state}>{word}</Lamp>
						{file.run.why && <p className={note}>{file.run.why}</p>}
						{on && before && (
							<Button
								small
								className="mt-1.5!"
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
						{file.run.since && busy && <p className={note}>Since {ago(file.run.since)}</p>}
					</>
				)}
			</TableCell>
			<TableCell className="max-md:w-full">
				{(file.state === "ready" || file.fit) && <Fits fit={file.fit} />}
			</TableCell>
			<TableCell className="min-w-0">
				{file.state === "ready" && <EngineChoice file={file} engines={engines} recipes={recipes} />}
			</TableCell>
			<TableCell className="max-md:ml-auto">
				<div className="flex items-center justify-end gap-1">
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
									<EllipsisIcon />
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
			</TableCell>
		</TableRow>
	);
}

const auto = "auto";
/** Where a person says which engine runs a model: whatever works, one engine, or one build of it for good. */
function EngineChoice(props: { file: LocalFile; engines: Engine[]; recipes: RecipeInfo[] }) {
	const { file, recipes } = props;
	const engines = enginesFor(file, props.engines, recipes);
	const first = engines.find((engine) => engine.current);
	const on = runsOn(file, engines, recipes);
	if (!engines.some((engine) => engine.builds.some((build) => build.state === "ready")))
		return <span className="text-muted-foreground">None yet</span>;
	const nameOf = (engine: Engine) =>
		engines.some((other) => other !== engine && other.name === engine.name)
			? `${engine.name}, ${engine.follow.replace(/^\w+:/, "")}`
			: engine.name;
	const using = (engine: Engine) => engine.builds.find((build) => build.id === engine.current)?.label;
	const options = [
		{
			id: auto,
			label: first ? `Automatic (${nameOf(first)})` : "Automatic",
			note: "The first below that has a build in use.",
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
				small
				className="-mt-1 min-w-0 pointer-coarse:mt-0"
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
			<p className={note}>
				{on?.build
					? file.pinnedBuild
						? "Pinned to this build"
						: on.build.label
					: "It has no build in use yet"}
			</p>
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
		<div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
			<span className="text-muted-foreground">Take a model out of memory when nobody uses it</span>
			<Select
				label="Take a model out of memory when nobody uses it"
				hideLabel
				small
				className="w-40"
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
			danger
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
			{!file.repo && <p className="wrap-anywhere font-mono text-muted-foreground text-xs">{file.path}</p>}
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
				<pre className={logLook} role="log" tabIndex={0} aria-label="Log">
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
				label="Path of the file or folder"
				mono
				autoFocus
				value={path}
				onChange={setPath}
				placeholder="/home/you/models/model.gguf"
				help="A .gguf or .basalt file, a folder with safetensors or MLX files, or the strata-….json that Strata made. It stays where it is."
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
						<p className="text-muted-foreground">Searching</p>
					) : found.data.repos.length === 0 ? (
						<Empty>Nothing on Hugging Face matches "{query}".</Empty>
					) : (
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Repository</TableHead>
									<TableHead className={num}>Downloads</TableHead>
									<TableHead className={`${num} max-sm:hidden`}>Changed</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{found.data.repos.map((one) => (
									<TableRow key={one.repo}>
										<TableCell>
											{one.gated ? (
												<>
													{one.repo}
													<p className={note}>Its owner asks for a sign-in on Hugging Face.</p>
												</>
											) : (
												<Button
													look="bare"
													className="-mx-2 h-auto min-h-7 max-w-full whitespace-normal wrap-anywhere px-2 py-1 text-left font-medium"
													onPress={() => setRepo(one.repo)}
												>
													{one.repo}
												</Button>
											)}
										</TableCell>
										<TableCell className={num}>{short(one.downloads)}</TableCell>
										<TableCell className={`${num} max-sm:hidden`}>
											{one.updated ? ago(one.updated) : "–"}
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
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
	if (!data) return <p className="text-muted-foreground">Reading what each file needs</p>;
	if (!data.files.length) return <Empty>There are no model files in this repository.</Empty>;
	return (
		<Table>
			<TableHeader>
				<TableRow>
					<TableHead>Size</TableHead>
					<TableHead>This machine</TableHead>
					<TableHead>
						<span className="sr-only">Download</span>
					</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{data.files.map((one) => (
					<TableRow key={one.file}>
						<TableCell>
							<strong className="wrap-anywhere font-medium">{bytes(one.bytes)}</strong>
							<p className={note} title={one.file}>
								{one.quant ?? one.file}
							</p>
						</TableCell>
						<TableCell>
							<Fits fit={one.fit} />
						</TableCell>
						<TableCell className={num}>
							{one.have ? (
								<span className="text-muted-foreground">On the list</span>
							) : (
								<Button
									small
									onPress={() => download(one.file)}
									aria-label={`${one.fit?.verdict === "big" ? "Download anyway" : "Download"}: ${one.quant ?? one.file}, ${bytes(one.bytes)}`}
								>
									{one.fit?.verdict === "big" ? "Download anyway" : "Download"}
								</Button>
							)}
						</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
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
