import { EllipsisIcon } from "lucide-react";
import { Link } from "react-router";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Model, Provider } from "../../../shared/model.ts";
import { api, read } from "../../lib/data.ts";
import { ago, count } from "../../lib/words.ts";
import { Button, IconButton, Lamp, Menu, Section } from "../../ui/index.tsx";
import { act, addressOf, note, num, patchProvider, rows, stateOf } from "./data.ts";
import { sendKey } from "./dialogs.tsx";

/** Who offers models: whether it can be reached, and what to do when not. */
export function Services(props: {
	providers: Provider[];
	models: Model[];
	offers: { provider: string; variable: string }[];
	catalog: { updatedAt: string; models: number };
	onKey: (provider: Provider) => void;
}) {
	const cloud = props.providers.filter((one) => !one.local);
	// The hub's own engine is the tab beside this one.
	const local = props.providers.filter((one) => one.local && one.id !== "engine");
	const table = (providers: Provider[]) => (
		<Table stacks className={`md:table-fixed ${rows}`}>
			<TableHeader>
				<TableRow>
					<TableHead className="w-[30%]">Service</TableHead>
					<TableHead className="w-[24%]">State</TableHead>
					<TableHead className="w-[20%]">Key</TableHead>
					<TableHead className={num}>Models on</TableHead>
					<TableHead className="w-40">
						<span className="sr-only">Change it</span>
					</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{providers.map((provider) => (
					<Row
						key={provider.id}
						provider={provider}
						models={props.models.filter((model) => model.provider === provider.id)}
						variable={props.offers.find((offer) => offer.provider === provider.id)?.variable}
						onKey={() => props.onKey(provider)}
					/>
				))}
			</TableBody>
		</Table>
	);
	return (
		<>
			<Section title="Cloud">
				{table(cloud)}
				<p className="text-muted-foreground text-xs/relaxed">
					Prices and limits of {count(props.catalog.models)} models, from OpenRouter's public list,{" "}
					{ago(props.catalog.updatedAt)}.{" "}
					<Button
						small
						look="bare"
						className="text-foreground"
						onPress={() => act(read(api.models.catalog.$post()), "Prices and limits are up to date.")}
					>
						Update now
					</Button>
				</p>
			</Section>
			<Section
				title="Local servers"
				note="Ollama, LM Studio, vLLM and llama.cpp are found by themselves within a minute of starting."
				tools={
					<Button
						small
						onPress={() => act(read(api.models.look.$post()), "Looked. What runs is in the list.")}
					>
						Look again
					</Button>
				}
			>
				{local.length ? table(local) : <p className="text-muted-foreground">No local server is running.</p>}
			</Section>
		</>
	);
}

function Row(props: {
	provider: Provider;
	models: Model[];
	variable: string | undefined;
	onKey: () => void;
}) {
	const { provider, models, variable } = props;
	const [state, word] = stateOf(provider);
	const { id, name } = provider;
	const known = ["anthropic", "openai", "google", "openrouter"].includes(id);
	const param = { id };
	const bare = provider.needsKey && !provider.hasKey;
	const check = () => act(read(api.models.providers[":id"].check.$post({ param })));
	const turn = () => act(patchProvider(id, { enabled: !provider.enabled }));
	const forget = () =>
		act(
			read(api.models.providers[":id"].key.$delete({ param })),
			`The key for ${name} is gone from this computer.`,
		);
	const remove = () => act(read(api.models.providers[":id"].$delete({ param })), `${name} was removed.`);

	// The one thing that gets it going. A service that works has none.
	const next: [string, () => void] | null = bare
		? variable
			? ["Use it", () => void act(sendKey(provider, { variable }))]
			: ["Add key", props.onKey]
		: !provider.enabled
			? ["Turn on", turn]
			: provider.health === "bad_key"
				? ["Replace key", props.onKey]
				: provider.health === "down"
					? ["Check again", check]
					: null;
	const more = [
		...(bare && variable ? [{ id: "key", label: "Add another key", onAction: props.onKey }] : []),
		...(bare
			? []
			: [
					{
						id: "check",
						label: "Check now",
						note: provider.checkedAt ? `Checked ${ago(provider.checkedAt)}` : undefined,
						onAction: check,
					},
					{ id: "power", label: provider.enabled ? "Turn off" : "Turn on", onAction: turn },
				]),
		...(provider.hasKey
			? [
					{ id: "key", label: "Replace the key", onAction: props.onKey },
					{ id: "forget", label: "Remove the key", onAction: forget },
				]
			: []),
		...(known || bare
			? []
			: [{ id: "remove", label: "Remove from the list", danger: true, onAction: remove }]),
	];
	return (
		<TableRow>
			<TableCell>
				<strong className="wrap-anywhere font-medium">
					{models.length ? (
						<Link className="underline-offset-3 hover:underline" to={addressOf(id)}>
							{name}
						</Link>
					) : (
						name
					)}
				</strong>
				{!known && <p className={`${note} font-mono`}>{provider.baseUrl.replace(/^https?:\/\//, "")}</p>}
			</TableCell>
			<TableCell>
				<Lamp state={state}>{word}</Lamp>
				{!bare && provider.enabled && provider.healthNote && !provider.local && (
					<p className={note}>{provider.healthNote}</p>
				)}
			</TableCell>
			<TableCell data-name={provider.needsKey || provider.hasKey ? "Key" : undefined}>
				{provider.hasKey ? (
					"Stored"
				) : !provider.needsKey ? (
					<span className="text-muted-foreground">No key needed</span>
				) : variable ? (
					<span className="wrap-anywhere">
						Found one in <code>{variable}</code>
					</span>
				) : (
					<span className="text-muted-foreground">None</span>
				)}
			</TableCell>
			<TableCell className={`${num} ${models.length ? "" : "max-md:hidden"}`} data-name="Models on">
				{models.length
					? `${count(models.filter((model) => model.enabled).length)} of ${count(models.length)}`
					: "–"}
			</TableCell>
			<TableCell className="max-md:ml-auto">
				<div className="flex items-center justify-end gap-1">
					{next && (
						<Button small onPress={next[1]}>
							{next[0]}
						</Button>
					)}
					{more.length > 0 && (
						<Menu
							button={
								<IconButton small label={`More for ${name}`}>
									<EllipsisIcon />
								</IconButton>
							}
							items={more}
						/>
					)}
				</div>
			</TableCell>
		</TableRow>
	);
}
