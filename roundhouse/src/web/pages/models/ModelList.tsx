// Every model there is, by the service that has it: what is on, what it costs, what it can do and how it did here.
import { useCallback, useDeferredValue, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Engine, RecipeInfo } from "../../../shared/engine.ts";
import type { LocalFile } from "../../../shared/local.ts";
import type { Model, ModelWork, Provider } from "../../../shared/model.ts";
import { useEvents } from "../../lib/data.ts";
import { ago, count, duration, short } from "../../lib/words.ts";
import { Button, Choice, Empty, Field, Lamp, Select, Switch } from "../../ui/index.tsx";
import { act, addressOf, can, longWords, note, num, patchModel, price, rows, stateOf } from "./data.ts";
import { runs, runsOn } from "./runsOn.ts";

type Work = { models: Record<string, ModelWork>; last: { model: string; at: string } | null };
const atOnce = 100;
const every = " ";

/** The ledger knows the last answer; the router says what it chose a moment before that. */
function useLast(work: Work | undefined) {
	const [routed, setRouted] = useState<Work["last"]>(null);
	useEvents(
		useCallback((event) => {
			const chosen = (event.data as { chosen?: unknown } | undefined)?.chosen;
			if (event.topic === "routing" && typeof chosen === "string")
				setRouted({ model: chosen, at: new Date().toISOString() });
		}, []),
	);
	return routed ?? work?.last ?? null;
}

export function ModelList(props: {
	models: Model[];
	providers: Provider[];
	/** A provider's id: only its models. */
	only: string;
	work: Work | undefined;
	files: LocalFile[];
	engines: Engine[];
	recipes: RecipeInfo[];
	onEdit: (model: Model) => void;
}) {
	const { providers, only } = props;
	const navigate = useNavigate();
	const last = useLast(props.work);
	const [picked, pick] = useState<"all" | "on">();
	const [text, setText] = useState("");
	const [limit, setLimit] = useState(atOnce);
	// One that was just turned off stays in view until the page is left, so that nothing jumps and it can go on again.
	const [touched, touch] = useState<ReadonlySet<string>>(new Set());

	const one = providers.find((provider) => provider.id === only);
	const which = picked ?? (one ? "all" : "on");
	const byId = new Map(providers.map((provider) => [provider.id, provider]));
	const isOn = (model: Model) => model.enabled && !!byId.get(model.provider)?.enabled;
	const mine = one ? props.models.filter((model) => model.provider === one.id) : props.models;
	const on = mine.filter(isOn).length;

	const words = useDeferredValue(text).toLowerCase().split(/\s+/).filter(Boolean);
	const matching = mine.filter((model) => {
		const inside = `${model.label} ${model.name}`.toLowerCase();
		return words.every((word) => inside.includes(word));
	});
	const found = which === "all" ? matching : matching.filter((model) => isOn(model) || touched.has(model.id));
	const rank = (model: Model) => (isOn(model) || touched.has(model.id) ? model.tier : 0);
	const groups = providers.flatMap((provider) => {
		const models = found
			.filter((model) => model.provider === provider.id)
			.sort((a, b) => rank(b) - rank(a) || a.label.localeCompare(b.label, "en", { numeric: true }));
		return models.length ? [{ provider, models }] : [];
	});
	let room = limit;
	const shown = groups.flatMap(({ provider, models }) => {
		const some = models.slice(0, room);
		room -= some.length;
		return some.length ? [{ provider, models: some }] : [];
	});

	const change = (model: Model, enabled: boolean) => {
		touch(new Set([...touched, model.id]));
		void act(patchModel(model.id, { enabled }));
	};
	const services = providers.filter((provider) =>
		props.models.some((model) => model.provider === provider.id),
	);
	const empty = words.length
		? `No model matches "${text.trim()}".`
		: one
			? mine.length
				? "None of its models is on."
				: `${one.name} hasn't listed any models yet.`
			: "No model is on yet. Add a key for a service, or start a local server such as Ollama: it is found by itself.";
	const hidden = which === "on" ? matching.length : 0;
	return (
		<div className="grid grid-cols-[minmax(0,1fr)] gap-4">
			<div className="flex flex-wrap items-center gap-2">
				<Field
					className="w-72 max-md:w-full"
					label="Search"
					hideLabel
					type="search"
					value={text}
					onChange={setText}
					placeholder="Search models"
				/>
				<Select
					className="w-44 max-md:min-w-0 max-md:flex-1"
					label="Service"
					hideLabel
					value={only || every}
					options={[
						{ id: every, label: "All services" },
						...(one && !services.includes(one) ? [one, ...services] : services).map((provider) => ({
							id: provider.id,
							label: provider.name,
							note: stateOf(provider)[1],
						})),
					]}
					onChange={(id) => {
						pick(undefined);
						navigate(id === every ? "/models" : addressOf(id));
					}}
				/>
				<Choice
					label="Which models"
					value={which}
					onChange={pick}
					options={[
						{ id: "on", label: `On ${count(on)}` },
						{ id: "all", label: `All ${count(mine.length)}` },
					]}
				/>
			</div>
			{one && (
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1">
					<h2 className="font-semibold">{one.name}</h2>
					<State provider={one} />
				</div>
			)}
			{found.length === 0 ? (
				<Empty
					action={
						hidden > 0 && words.length ? (
							<Button onPress={() => pick("all")}>
								Show {count(hidden)} that {hidden === 1 ? "is" : "are"} off
							</Button>
						) : !words.length && !one ? (
							<Button look="main" onPress={() => navigate("/models/services")}>
								Go to services
							</Button>
						) : undefined
					}
				>
					{hidden > 0 && words.length ? `Nothing that is on matches "${text.trim()}".` : empty}
				</Empty>
			) : (
				<Table stacks className={rows}>
					<TableHeader>
						<TableRow>
							<TableHead className="pl-2!">Model</TableHead>
							<TableHead className={`${num} md:max-lg:whitespace-normal`}>Reads, tokens</TableHead>
							<TableHead className={`${num} md:max-lg:whitespace-normal`}>In, $ per million</TableHead>
							<TableHead className={`${num} md:max-lg:whitespace-normal`}>Out, $ per million</TableHead>
							<TableHead className="pl-6 md:max-lg:hidden">Can use</TableHead>
							<TableHead className={`${num} md:max-lg:hidden`}>Tokens a second</TableHead>
							<TableHead className={`${num} md:max-lg:hidden`}>Answers, 30 days</TableHead>
							<TableHead>
								<span className="sr-only">Change it</span>
							</TableHead>
						</TableRow>
					</TableHeader>
					{shown.map(({ provider, models }) => (
						<TableBody key={provider.id} className="[&:not(:last-child)_tr:last-child]:border-b">
							{!one && (
								<TableRow className="bg-muted/60 max-md:py-0!">
									<th
										colSpan={8}
										scope="rowgroup"
										className="px-2 py-1.5 text-left font-normal max-md:w-full"
									>
										<div className="flex flex-wrap items-center gap-x-4 gap-y-0.5">
											<h2 className="font-semibold">
												<Link className="underline-offset-3 hover:underline" to={addressOf(provider.id)}>
													{provider.name}
												</Link>
											</h2>
											<State provider={provider} />
											<span className="ml-auto text-muted-foreground text-xs">
												{onOf(props.models, provider)}
											</span>
										</div>
									</th>
								</TableRow>
							)}
							{models.map((model) => (
								<Row
									key={model.id}
									model={model}
									on={isOn(model)}
									locked={!provider.enabled}
									file={props.files.find((file) => model.id === `engine/${file.id}`)}
									engines={props.engines}
									recipes={props.recipes}
									work={props.work?.models[model.id]}
									last={last?.model === model.id ? last.at : undefined}
									names={which === "all"}
									onChange={(enabled) => change(model, enabled)}
									onEdit={() => props.onEdit(model)}
								/>
							))}
						</TableBody>
					))}
				</Table>
			)}
			{found.length > limit && (
				<div>
					<Button onPress={() => setLimit(limit + atOnce)}>
						Show more of the {count(found.length - limit)} left
					</Button>
				</div>
			)}
		</div>
	);
}

const onOf = (models: Model[], provider: Provider) => {
	const mine = models.filter((model) => model.provider === provider.id);
	return `${count(provider.enabled ? mine.filter((model) => model.enabled).length : 0)} of ${count(mine.length)} on`;
};

function State({ provider }: { provider: Provider }) {
	const [state, word] = stateOf(provider);
	return (
		<Lamp state={state} className="text-xs">
			{word}
		</Lamp>
	);
}

/** Two digits after the point at least, so that the points stand under each other. */
const inColumn = (dollars: number) => (!dollars || dollars >= 0.1 ? dollars.toFixed(2) : price(dollars));

/** A note in a column of numbers, on two lines where there is little room. */
const aside = `${note} md:max-[88rem]:ml-auto md:max-[88rem]:max-w-34 md:max-[88rem]:whitespace-normal`;

function Row(props: {
	model: Model;
	on: boolean;
	/** Its service is off, so its own switch does nothing yet. */
	locked: boolean;
	file: LocalFile | undefined;
	engines: Engine[];
	recipes: RecipeInfo[];
	work: ModelWork | undefined;
	last: string | undefined;
	/** With what the service calls it. */
	names: boolean;
	onChange: (on: boolean) => void;
	onEdit: () => void;
}) {
	const { model, file, work } = props;
	const { input, output } = model.price;
	const words = model.local
		? "Free, it runs here"
		: input === null || output === null
			? "Unknown"
			: input + output === 0
				? "Free"
				: null;
	const [state, word] = file ? runs(file) : [];
	const build = file && runsOn(file, props.engines, props.recipes);
	const rated = work ? work.up + work.down : 0;
	return (
		<TableRow className={props.on ? undefined : "text-muted-foreground"}>
			<TableCell className="md:min-w-48 md:pl-2!">
				<Switch
					className="items-start"
					on={props.locked ? false : model.enabled}
					disabled={props.locked}
					onChange={props.onChange}
				>
					<span className="grid min-w-0">
						<strong className="wrap-anywhere font-medium leading-5">{model.label}</strong>
						{props.names && model.name !== model.label && (
							<span className="wrap-anywhere font-mono text-muted-foreground text-xs">{model.name}</span>
						)}
					</span>
				</Switch>
				<div className="pl-10 empty:hidden">
					{props.last && <p className={note}>Used last, {ago(props.last)}</p>}
					{state && (
						<p className={`${note} flex flex-wrap gap-x-3`}>
							<Lamp state={state}>{word}</Lamp>
							<span>{build?.build ? `${build.engine.name} ${build.build.label}` : "No engine yet"}</span>
						</p>
					)}
					{longWords(model).map((line) => (
						<p className={note} key={line}>
							{line}
						</p>
					))}
				</div>
			</TableCell>
			<TableCell className={num} data-name="Reads">
				{short(model.context)}
			</TableCell>
			{words ? (
				<TableCell className={`${num} text-muted-foreground`} colSpan={2}>
					{words}
				</TableCell>
			) : (
				<>
					<TableCell className={num} data-name="In $">
						{inColumn(input!)}
					</TableCell>
					<TableCell className={num} data-name="Out $">
						{inColumn(output!)}
					</TableCell>
				</>
			)}
			<TableCell className="md:max-lg:hidden md:pl-6">{can(model)}</TableCell>
			<TableCell
				className={`${num} md:max-lg:hidden ${work?.perSecond ? "" : "max-md:hidden"}`}
				data-name="Tokens a second"
			>
				{work?.perSecond ? count(work.perSecond) : <span className="text-muted-foreground">–</span>}
				{work?.firstMs ? (
					<p className={aside}>First word after {duration(work.firstMs).replace(" ", "\u00a0")}</p>
				) : null}
			</TableCell>
			<TableCell
				className={`${num} md:max-lg:hidden ${work?.answers || rated ? "" : "max-md:hidden"}`}
				data-name="Answers"
			>
				{work?.answers ? count(work.answers) : <span className="text-muted-foreground">–</span>}
				{rated > 0 && (
					<p className={aside}>
						You liked {work!.up} of the {rated} you rated
					</p>
				)}
			</TableCell>
			<TableCell className="text-right max-md:ml-auto">
				<Button small look="bare" onPress={props.onEdit} aria-label={`Edit ${model.label}`}>
					{model.edited ? "Edited" : "Edit"}
				</Button>
			</TableCell>
		</TableRow>
	);
}
