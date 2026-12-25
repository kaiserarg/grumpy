import { DotsThree } from "@phosphor-icons/react";
import { useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import type { Model, Provider } from "../../shared/model.ts";
import { api, read } from "../lib/data.ts";
import { ago, count } from "../lib/words.ts";
import { Button, Empty, IconButton, Lamp, Menu, Page, Problem, Section } from "../ui/index.tsx";
import { act, patchProvider, stateOf, useModels, useWork } from "./models/data.ts";
import { AddressDialog, EditDialog, KeyDialog, sendKey } from "./models/dialogs.tsx";
import { Engines, useEngines } from "./models/Engines.tsx";
import { Files, GetModel, OwnFile, useFiles } from "./models/Files.tsx";
import { OneProvider } from "./models/OneProvider.tsx";
import { Roundhouse } from "./models/Roundhouse.tsx";
import "./Models.css";

type Open =
	| { type: "key"; provider: Provider }
	| { type: "address" }
	| { type: "edit"; model: Model }
	| { type: "get" }
	| { type: "own" };

export default function Models() {
	const { data, error, refetch } = useModels();
	const work = useWork();
	const files = useFiles();
	const engines = useEngines();
	const [open, setOpen] = useState<Open>();
	const only = useParams()["*"];
	const close = () => setOpen(undefined);
	const edit = (model: Model) => setOpen({ type: "edit", model });
	if (!data)
		return <Page title="Models">{error && <Problem error={error} retry={() => void refetch()} />}</Page>;

	const dialogs = (
		<>
			{open?.type === "key" && <KeyDialog provider={open.provider} onClose={close} />}
			{open?.type === "address" && <AddressDialog onClose={close} />}
			{open?.type === "edit" && <EditDialog model={open.model} onClose={close} />}
		</>
	);
	if (only) {
		const provider = data.providers.find((one) => one.id === only);
		if (!provider) return <Navigate to="/models" replace />;
		return (
			<>
				<OneProvider key={provider.id} provider={provider} models={data.models} onEdit={edit} />
				{dialogs}
			</>
		);
	}

	const cloud = data.providers.filter((one) => !one.local);
	const local = data.providers.filter((one) => one.local && one.id !== "engine");
	const running = new Set(data.providers.flatMap((one) => (one.enabled ? [one.id] : [])));
	const anyOn = data.models.some((model) => model.enabled && running.has(model.provider));
	const rows = (providers: Provider[]) =>
		providers.map((provider) => (
			<ProviderRow
				key={provider.id}
				provider={provider}
				models={data.models.filter((model) => model.provider === provider.id)}
				variable={data.offers.find((offer) => offer.provider === provider.id)?.variable}
				onKey={() => setOpen({ type: "key", provider })}
			/>
		));
	const later = (one: { error: unknown; refetch: () => unknown }) =>
		one.error ? <Problem error={one.error} retry={() => void one.refetch()} /> : null;
	return (
		<Page title="Models">
			{anyOn ? (
				<Roundhouse
					models={data.models}
					providers={data.providers}
					work={work.data}
					files={files.data?.files ?? []}
					engines={engines.data?.engines ?? []}
					onEdit={edit}
				/>
			) : (
				<Empty>
					No model is on yet. Add a key for a provider below, or start a local server such as Ollama: it is
					found by itself.
				</Empty>
			)}
			<Section
				title="Cloud"
				tools={
					<Button small onPress={() => setOpen({ type: "address" })}>
						Add an address
					</Button>
				}
			>
				<Providers>{rows(cloud)}</Providers>
				<p className="quiet models-foot">
					Prices and limits of {count(data.catalog.models)} models, from OpenRouter's public list,{" "}
					{ago(data.catalog.updatedAt)}.{" "}
					<Button
						small
						look="bare"
						onPress={() => act(read(api.models.catalog.$post()), "Prices and limits are up to date.")}
					>
						Update now
					</Button>
				</p>
			</Section>
			<Section
				title="On this machine"
				tools={
					<Button
						small
						onPress={() => act(read(api.models.look.$post()), "Looked. What runs is in the list.")}
					>
						Look again
					</Button>
				}
			>
				{local.length ? (
					<Providers>{rows(local)}</Providers>
				) : (
					<p className="quiet">
						No local server is running. Ollama, LM Studio, vLLM and llama.cpp are found by themselves within a
						minute of starting.
					</p>
				)}
				{files.data ? (
					<Files
						{...files.data}
						engines={engines.data?.engines}
						recipes={engines.data?.recipes ?? []}
						machines={engines.data?.machines ?? {}}
						onGet={() => setOpen({ type: "get" })}
						onOwn={() => setOpen({ type: "own" })}
					/>
				) : (
					later(files)
				)}
			</Section>
			{engines.data ? <Engines {...engines.data} /> : later(engines)}
			{open?.type === "get" && files.data && <GetModel machine={files.data.machine} onClose={close} />}
			{open?.type === "own" && <OwnFile onClose={close} />}
			{dialogs}
		</Page>
	);
}

function Providers({ children }: { children: React.ReactNode }) {
	return (
		<table className="table models-providers">
			<thead>
				<tr>
					<th>Provider</th>
					<th>State</th>
					<th className="num">Models on</th>
					<th>
						<span className="sr">Change it</span>
					</th>
				</tr>
			</thead>
			<tbody>{children}</tbody>
		</table>
	);
}

function ProviderRow(props: {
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
	return (
		<tr>
			<td>
				{models.length ? <Link to={`/models/${id}`}>{name}</Link> : <strong>{name}</strong>}
				{!known && <small className="mono">{provider.baseUrl.replace(/^https?:\/\//, "")}</small>}
			</td>
			<td>
				<Lamp state={state}>{word}</Lamp>
				{bare && variable && (
					<small>
						Found one in <code>{variable}</code>
					</small>
				)}
				{!bare && provider.enabled && provider.healthNote && !provider.local && (
					<small>{provider.healthNote}</small>
				)}
			</td>
			<td className="num">
				{models.length
					? `${count(models.filter((model) => model.enabled).length)} of ${count(models.length)}`
					: "–"}
			</td>
			<td className="do">
				<div>
					{bare && variable && (
						<Button small onPress={() => act(sendKey(provider, { variable }))}>
							Use it
						</Button>
					)}
					{(bare || provider.health === "bad_key") && (
						<Button small onPress={props.onKey}>
							{bare ? "Add key" : "Replace key"}
						</Button>
					)}
					{!bare && (
						<Menu
							button={
								<IconButton small label={`More for ${name}`}>
									<DotsThree size={18} weight="bold" />
								</IconButton>
							}
							items={[
								{
									id: "check",
									label: "Check now",
									note: provider.checkedAt ? `Checked ${ago(provider.checkedAt)}` : undefined,
									onAction: () => act(read(api.models.providers[":id"].check.$post({ param }))),
								},
								{
									id: "power",
									label: provider.enabled ? "Turn off" : "Turn on",
									onAction: () => act(patchProvider(id, { enabled: !provider.enabled })),
								},
								...(provider.hasKey
									? [
											{ id: "key", label: "Replace the key", onAction: props.onKey },
											{
												id: "forget",
												label: "Remove the key",
												onAction: () =>
													act(
														read(api.models.providers[":id"].key.$delete({ param })),
														`The key for ${name} is gone from this computer.`,
													),
											},
										]
									: []),
								...(known
									? []
									: [
											{
												id: "remove",
												label: "Remove from the list",
												onAction: () =>
													act(read(api.models.providers[":id"].$delete({ param })), `${name} was removed.`),
											},
										]),
							]}
						/>
					)}
				</div>
			</td>
		</tr>
	);
}
