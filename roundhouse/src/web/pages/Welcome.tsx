import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { NewKey } from "../../shared/model.ts";
import { api, read, useLive } from "../lib/data.ts";
import { count } from "../lib/words.ts";
import { Button, Field, Lamp, Page, Problem, Section, Select, say } from "../ui/index.tsx";
import { useSettings } from "./settings/use.ts";
import "./Welcome.css";

/** The first page: what is already here, and one key if nothing is. */
export default function Welcome() {
	const go = useNavigate();
	const models = useLive(["welcome"], ["models", "providers"], () => read(api.models.$get()));
	const settings = useSettings();
	const look = useMutation({
		mutationFn: () => read(api.models.look.$post()),
		onSettled: () => models.refetch(),
	});
	// What the hub knows may be a minute old, and someone who just started a server is looking here.
	const { mutate: lookNow } = look;
	useEffect(() => lookNow(), [lookNow]);
	const done = useMutation({
		mutationFn: () => read(api.settings.$patch({ json: { welcomed: true } })),
		// Whether or not it could be written down, nobody should be stuck here.
		onSettled: () => go("/chat"),
	});
	if (models.isError)
		return (
			<Page title="Set up Roundhouse">
				<Problem error={models.error} retry={models.refetch} />
			</Page>
		);
	if (!models.data) return <main className="page" aria-busy="true" />;
	const { providers, models: all, offers } = models.data;
	const on = (id: string) => all.filter((model) => model.provider === id && model.enabled).length;
	const ready = providers.filter(
		(one) => one.enabled && (one.hasKey || !one.needsKey) && one.health === "ok",
	);
	const loading = providers.filter((one) => one.enabled && one.health === "loading");
	const offered = offers.flatMap((offer) => {
		const provider = providers.find((one) => one.id === offer.provider);
		return provider ? [{ ...offer, name: provider.name }] : [];
	});
	const needKey = providers.filter((one) => one.needsKey && !one.hasKey);
	const usable = ready.some((one) => on(one.id) > 0);
	return (
		<Page title="Set up Roundhouse">
			<Section
				title="Found on this machine"
				tools={
					<Button small onPress={() => look.mutate()} isDisabled={look.isPending}>
						{look.isPending ? "Looking…" : "Look again"}
					</Button>
				}
			>
				{ready.length + loading.length + offered.length > 0 ? (
					<div className="table-wrap">
						<table className="table welcome-found">
							<thead>
								<tr>
									<th>Provider</th>
									<th>Found</th>
									<th>State</th>
								</tr>
							</thead>
							<tbody>
								{ready.map((one) => (
									<tr key={one.id}>
										<td>
											<strong>{one.name}</strong>
										</td>
										<td>
											{one.local ? `Running at ${new URL(one.baseUrl).host}` : "Key stored"},{" "}
											{count(on(one.id))} {on(one.id) === 1 ? "model" : "models"} on
										</td>
										<td>
											<Lamp state="go">In use</Lamp>
										</td>
									</tr>
								))}
								{loading.map((one) => (
									<tr key={one.id}>
										<td>
											<strong>{one.name}</strong>
										</td>
										<td>Running at {new URL(one.baseUrl).host}. A big model takes a few minutes.</td>
										<td>
											<Lamp state="work">Loading its model</Lamp>
										</td>
									</tr>
								))}
								{offered.map((one) => (
									<tr key={`${one.provider}-offer`}>
										<td>
											<strong>{one.name}</strong>
										</td>
										<td>
											A key in <code>{one.variable}</code>
										</td>
										<td>
											<UseOffer provider={one.provider} name={one.name} variable={one.variable} />
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				) : look.isPending || look.isIdle ? (
					<p className="welcome-text">Looking for model servers…</p>
				) : (
					<p className="welcome-text">
						No model server is running here, and there was no API key in the environment. Start Ollama or LM
						Studio and look again, or add a key below.
					</p>
				)}
			</Section>
			{needKey.length > 0 && (
				<Section title="Add a key">
					<AddKey
						providers={needKey.map(({ id, name }) => ({ id, label: name }))}
						pages={settings.data?.keyPages ?? {}}
					/>
				</Section>
			)}
			<div className="welcome-done">
				<Button look={usable ? "main" : undefined} onPress={() => done.mutate()} isDisabled={done.isPending}>
					{usable ? "Start chatting" : "Skip for now"}
				</Button>
				<p className="quiet">
					All of this is on the <Link to="/models">Models page</Link> too, where you can also download a model
					to run here, or add another address.
				</p>
			</div>
		</Page>
	);
}

const useKey = (name: (id: string) => string, then?: () => void) =>
	useMutation({
		mutationFn: ({ id, json }: { id: string; json: NewKey }) =>
			read(api.models.providers[":id"].key.$put({ param: { id }, json })),
		onSuccess: (_, { id }) => {
			say(`${name(id)} is ready.`);
			then?.();
		},
	});

function UseOffer({ provider, name, variable }: { provider: string; name: string; variable: string }) {
	const use = useKey(() => name);
	return (
		<div className="welcome-offer">
			<Button
				small
				isDisabled={use.isPending}
				aria-label={`Use this key for ${name}`}
				onPress={() => use.mutate({ id: provider, json: { variable } })}
			>
				{use.isPending ? "Checking…" : "Use this key"}
			</Button>
			{use.isError && <span role="alert">{use.error.message}</span>}
		</div>
	);
}

function AddKey(props: { providers: { id: string; label: string }[]; pages: Record<string, string> }) {
	const { providers, pages } = props;
	const [picked, setPicked] = useState("anthropic");
	const [key, setKey] = useState("");
	const id = providers.some((one) => one.id === picked) ? picked : providers[0]!.id;
	const name = (which: string) => providers.find((one) => one.id === which)?.label ?? which;
	const add = useKey(name, () => setKey(""));
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (key.trim() && !add.isPending) add.mutate({ id, json: { key: key.trim() } });
	};
	return (
		<form className="welcome-key" onSubmit={submit}>
			<Select
				label="Provider"
				options={providers}
				value={id}
				onChange={(next) => {
					setPicked(next);
					add.reset();
				}}
			/>
			<Field
				label="API key"
				type="password"
				autoComplete="off"
				spellCheck="false"
				value={key}
				onChange={(next) => {
					setKey(next);
					if (add.isError) add.reset();
				}}
				wrong={add.error?.message}
				help={
					pages[id] && (
						<>
							<a href={pages[id]} target="_blank" rel="noreferrer">
								Get a key from {name(id)}
							</a>
							. It is checked, then stored encrypted on this computer.
						</>
					)
				}
			/>
			<Button type="submit" isDisabled={!key.trim() || add.isPending}>
				{add.isPending ? "Checking…" : "Add key"}
			</Button>
		</form>
	);
}
