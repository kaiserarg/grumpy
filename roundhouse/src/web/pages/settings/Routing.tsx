import { XIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type Kind, kindNames, type Mode, modeNames } from "../../../shared/llm.ts";
import type { Asker, Routing as Now, Previewed } from "../../../shared/routing.ts";
import { DecisionView } from "../../lib/Decision.tsx";
import { api, queries, read, useLive } from "../../lib/data.ts";
import { KindOf } from "../../lib/KindOf.tsx";
import { ago } from "../../lib/words.ts";
import { modeOptions } from "../../Mode.tsx";
import { Button, Field, IconButton, Loading, Problem, Section, Select, Switch } from "../../ui/index.tsx";
import { sayProblem } from "./use.ts";

const key = ["routing"];
const again = () => void queries.invalidateQueries({ queryKey: key });

export default function Routing() {
	const { data, error, refetch } = useLive(
		key,
		["settings", "models", "providers", "projects", "apps", "quotas"],
		() => read(api.routing.$get()),
	);
	if (error) return <Problem error={error} retry={refetch} />;
	if (!data) return <Loading />;
	return (
		<div className="grid grid-cols-[minmax(0,1fr)] gap-9">
			<Kinds now={data} />
			<TryIt now={data} />
			<Corrections now={data} />
			<Modes now={data} />
		</div>
	);
}

/** "What would you pick for this?" Nothing is sent. */
function TryIt({ now }: { now: Now }) {
	const [text, setText] = useState("");
	const [from, setFrom] = useState("chat");
	const [stays, setStays] = useState(false);
	const [images, setImages] = useState(false);
	const [found, setFound] = useState<{ of: string; is: Previewed } | null>(null);
	const [error, setError] = useState<unknown>(null);
	const askers = new Map<string, Asker>([
		...now.projects.map(({ id }) => [`project ${id}`, { type: "project" as const, id }] as const),
		...now.apps.map(({ id }) => [`app ${id}`, { type: "app" as const, id }] as const),
	]);
	const look = async () => {
		if (!text.trim()) return;
		setError(null);
		try {
			const is = await read(
				api.routing.preview.$post({ json: { text, for: askers.get(from), private: stays, images } }),
			);
			setFound({ of: text, is });
		} catch (problem) {
			setFound(null);
			setError(problem);
		}
	};
	const [first, second] = found?.is.considered.filter((one) => !one.out) ?? [];
	const own = now.kinds.find((one) => one.kind === found?.is.kind)?.pick;
	const rival = first && second && first.model !== own && first.score - second.score < 0.03 ? second : null;
	return (
		<Section
			title="Try it"
			note="Shows which model would be picked for something, and why. Nothing is sent to a model."
		>
			<form
				className="grid gap-3"
				onSubmit={(event) => {
					event.preventDefault();
					void look();
				}}
			>
				<Field label="What would you ask?" rows={2} value={text} onChange={setText} />
				<div className="flex flex-wrap items-center gap-x-5 gap-y-3">
					<div className="flex items-center gap-2.5 max-sm:w-full">
						<span aria-hidden>Asked from</span>
						<Select
							label="Asked from"
							hideLabel
							className="w-36 max-sm:flex-1"
							value={from}
							onChange={setFrom}
							options={[
								{ id: "chat", label: "Chat" },
								...now.projects.map(({ id, name }) => ({
									id: `project ${id}`,
									label: name,
									note: "Project",
								})),
								...now.apps.map(({ id, name }) => ({ id: `app ${id}`, label: name, note: "App" })),
							]}
						/>
					</div>
					<Switch on={stays} onChange={setStays}>
						Stays on this machine
					</Switch>
					<Switch on={images} onChange={setImages}>
						With an image
					</Switch>
					<Button type="submit" className="ml-auto" isDisabled={!text.trim()}>
						Show the pick
					</Button>
				</div>
			</form>
			{error !== null && <Problem error={error} />}
			{found && (
				<div className="mt-1 grid grid-cols-[minmax(0,1fr)] gap-3 border-t pt-4" aria-live="polite">
					<div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
						<h3 className="font-semibold text-[0.9375rem]">
							{found.is.chosen ? found.is.names[found.is.chosen] : "Nothing can take this"}
						</h3>
						<div className="w-48">
							<KindOf kind={found.is.kind} of={{ text: found.of }} onChange={() => void look()} />
						</div>
					</div>
					{rival && (
						<p>
							It is a close call. In close calls the hub now and then tries another, so{" "}
							{found.is.names[rival.model]} may get a turn.
						</p>
					)}
					<DecisionView
						decision={{ ...found.is, id: "", chosen: found.is.chosen ?? "" }}
						names={found.is.names}
					/>
				</div>
			)}
		</Section>
	);
}

/** Each kind of work, where it goes, and a person's own choice. */
function Kinds({ now }: { now: Now }) {
	const change = (kind: Kind, model: string) =>
		read(
			api.routing.kinds[":kind"].$put({ param: { kind }, json: { model: model === "auto" ? null : model } }),
		)
			.then(again)
			.catch(sayProblem);
	return (
		<Section
			title="Kinds of work"
			note="Every request is read as one of these. The model you choose for a kind goes first there, whenever it can take the request."
		>
			<Table stacks>
				<TableHeader>
					<TableRow>
						<TableHead className="w-36">Kind</TableHead>
						<TableHead className="w-52">Your choice</TableHead>
						<TableHead className="pl-4">Goes to now</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{now.kinds.map(({ kind, pick, now: goes, why }) => {
						const usable = now.models.filter((model) => kind !== "agent" || model.tools);
						const gone = pick !== null && !usable.some((model) => model.id === pick);
						return (
							<TableRow key={kind} className="max-md:items-center">
								<TableCell className="align-middle font-medium max-md:w-auto! max-md:flex-1">
									{kindNames[kind]}
								</TableCell>
								<TableCell className="align-middle">
									<Select
										label={`Model for ${kindNames[kind].toLowerCase()}`}
										hideLabel
										className="w-48"
										value={pick ?? "auto"}
										onChange={(model) => void change(kind, model)}
										options={[
											{ id: "auto", label: "The hub picks" },
											...usable.map(({ id, name }) => ({ id, label: name })),
											...(gone
												? [{ id: pick, label: now.names[pick] ?? pick, note: "Turned off, or gone" }]
												: []),
										]}
									/>
								</TableCell>
								<TableCell className="wrap-anywhere align-middle max-md:w-full md:pl-4!">
									{goes ? now.names[goes] : "Nothing"}
									<p className="text-muted-foreground text-xs/relaxed">{why}</p>
								</TableCell>
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
		</Section>
	);
}

function Modes({ now }: { now: Now }) {
	const change = (type: Asker["type"], id: string, mode: Mode | "hub") =>
		read(api.quotas.mode.$put({ json: { mode: mode === "hub" ? null : mode, for: { type, id } } }))
			.then(again)
			.catch(sayProblem);
	const options = [{ id: "hub" as const, label: `Same as the hub: ${modeNames[now.mode]}` }, ...modeOptions];
	const rows = [
		...now.projects.map((one) => ({ ...one, type: "project" as const, what: "Project" })),
		...now.apps.map((one) => ({ ...one, type: "app" as const, what: "App" })),
	];
	return (
		<Section
			title="Modes"
			note="The hub's own mode is at the foot of the menu. A project or an app can have another. In Local only, nothing it asks leaves this machine, and Claude Code and Codex get none of its tasks."
		>
			{rows.length ? (
				<ul className="divide-y border-y">
					{rows.map(({ type, id, name, mode, what, ...more }) => (
						<li key={`${type} ${id}`} className="flex items-center justify-between gap-6 py-2">
							<div className="min-w-0 wrap-anywhere">
								{name}{" "}
								<span className="text-muted-foreground text-xs">
									{what}
									{"private" in more && more.private && ", may only use models on this machine"}
								</span>
							</div>
							<Select<Mode | "hub">
								label={`Mode of ${name}`}
								hideLabel
								className="w-48 shrink-0"
								value={mode ?? "hub"}
								options={options}
								onChange={(to) => void change(type, id, to)}
							/>
						</li>
					))}
				</ul>
			) : (
				<p className="text-muted-foreground [&_a]:underline [&_a]:underline-offset-3">
					Projects on the <Link to="/board">board</Link> and <Link to="/settings/apps">other apps</Link> are
					listed here once there are any.
				</p>
			)}
		</Section>
	);
}

function Corrections({ now }: { now: Now }) {
	const remove = (id: number) =>
		read(api.routing.corrections[":id"].$delete({ param: { id: String(id) } }))
			.then(again)
			.catch(sayProblem);
	return (
		<Section title="What you corrected">
			{now.corrections.length ? (
				<Table stacks>
					<TableHeader>
						<TableRow>
							<TableHead className="w-1/2">Requests like</TableHead>
							<TableHead>Count as</TableHead>
							<TableHead>Said</TableHead>
							<TableHead>
								<span className="sr-only">Remove</span>
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{now.corrections.map(({ id, ask, kind, at }) => (
							<TableRow key={id} className="max-md:items-center">
								<TableCell className="w-1/2">
									<p className="line-clamp-2 wrap-anywhere">{ask}</p>
								</TableCell>
								<TableCell className="whitespace-nowrap">{kindNames[kind]}</TableCell>
								<TableCell className="whitespace-nowrap text-muted-foreground">{ago(at)}</TableCell>
								<TableCell className="py-1.5 text-right align-middle max-md:ml-auto">
									<IconButton small label={`Remove: ${ask.slice(0, 80)}`} onPress={() => void remove(id)}>
										<XIcon />
									</IconButton>
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			) : (
				<p className="max-w-prose text-pretty text-muted-foreground">
					Nothing yet. When a request is read as the wrong kind of work, change the kind above, or under the
					answer in Chat. Requests like it are read that way from then on.
				</p>
			)}
		</Section>
	);
}
