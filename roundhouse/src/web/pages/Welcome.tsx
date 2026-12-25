import { useMutation } from "@tanstack/react-query";
import { cn } from "cn";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { NewKey } from "../../shared/model.ts";
import { api, read, useLive } from "../lib/data.ts";
import { count } from "../lib/words.ts";
import { Button, Field, Lamp, Loading, Page, Problem, Section, Select, say } from "../ui/index.tsx";
import { useSettings } from "./settings/use.ts";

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
	if (!models.data)
		return (
			<Page title="Set up Roundhouse">
				<Loading />
			</Page>
		);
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
	const answering = ready.reduce((sum, one) => sum + on(one.id), 0);
	return (
		<Page title="Set up Roundhouse">
			<div className="mx-auto grid w-full max-w-2xl grid-cols-[minmax(0,1fr)] gap-9">
				<div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 border-b pb-6">
					<p aria-live="polite" className="max-w-md flex-[1_1_16rem] text-pretty text-[0.9375rem]">
						{usable
							? `${count(answering)} ${answering === 1 ? "model is" : "models are"} ready to answer you.`
							: loading.length
								? "A model is being loaded. You can go on, and a question you ask now waits for it."
								: "Nothing can answer you yet. It takes one key, or one model that runs here."}
					</p>
					<Button
						look={usable ? "main" : undefined}
						onPress={() => done.mutate()}
						isDisabled={done.isPending}
					>
						{usable ? "Start chatting" : "Skip for now"}
					</Button>
				</div>
				<Section
					title="Found on this machine"
					tools={
						<Button small look="bare" onPress={() => look.mutate()} isDisabled={look.isPending}>
							{look.isPending ? "Looking…" : "Look again"}
						</Button>
					}
				>
					{ready.length + loading.length + offered.length > 0 ? (
						<Table stacks>
							<TableHeader className="sr-only">
								<TableRow>
									<TableHead>Provider</TableHead>
									<TableHead>Found</TableHead>
									<TableHead>State</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody className="border-y">
								{ready.map((one) => (
									<Found
										key={one.id}
										name={one.name}
										what={`${one.local ? `Running at ${new URL(one.baseUrl).host}` : "Key stored"}, ${count(on(one.id))} ${on(one.id) === 1 ? "model" : "models"} on`}
									>
										<Lamp state="go">In use</Lamp>
									</Found>
								))}
								{loading.map((one) => (
									<Found
										key={one.id}
										name={one.name}
										what={`Running at ${new URL(one.baseUrl).host}. A big model takes a few minutes.`}
									>
										<Lamp state="work">Loading its model</Lamp>
									</Found>
								))}
								{offered.map((one) => (
									<Found
										key={`${one.provider}-offer`}
										name={one.name}
										what={
											<>
												A key in <code>{one.variable}</code>
											</>
										}
									>
										<UseOffer provider={one.provider} name={one.name} variable={one.variable} />
									</Found>
								))}
							</TableBody>
						</Table>
					) : look.isPending || look.isIdle ? (
						<p className="text-muted-foreground">Looking for model servers…</p>
					) : (
						<p className="max-w-prose text-pretty text-muted-foreground">
							No model server is running here, and there was no API key in the environment. Start Ollama or LM
							Studio and look again, or add a key below.
						</p>
					)}
				</Section>
				{needKey.length > 0 && (
					<Section title="Add a key">
						<AddKey
							main={!usable}
							providers={needKey.map(({ id, name }) => ({ id, label: name }))}
							pages={settings.data?.keyPages ?? {}}
						/>
					</Section>
				)}
				<section className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
					<div className="grid flex-[1_1_16rem] gap-1">
						<h2 className="font-semibold">Run a model here</h2>
						<p className="max-w-prose text-pretty text-muted-foreground">
							The Models page says which ones fit this machine, and downloads them. You can also add another
							address there.
						</p>
					</div>
					<Link
						to="/models"
						className={cn(buttonVariants({ variant: "outline" }), "pointer-coarse:min-h-10")}
					>
						Get a model
					</Link>
				</section>
			</div>
		</Page>
	);
}

/** One line of what is here already: what it is, how it was found, and its state or what to do with it. */
const Found = (props: { name: string; what: ReactNode; children: ReactNode }) => (
	<TableRow>
		<TableCell className="wrap-anywhere w-36 font-medium">{props.name}</TableCell>
		<TableCell className="wrap-anywhere text-muted-foreground max-md:flex-1">{props.what}</TableCell>
		<TableCell className="md:text-right">{props.children}</TableCell>
	</TableRow>
);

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
		<div className="inline-grid justify-items-end gap-1">
			<Button
				small
				isDisabled={use.isPending}
				aria-label={`Use this key for ${name}`}
				onPress={() => use.mutate({ id: provider, json: { variable } })}
			>
				{use.isPending ? "Checking…" : "Use this key"}
			</Button>
			{use.isError && (
				<span role="alert" className="max-w-56 text-destructive text-xs/relaxed">
					{use.error.message}
				</span>
			)}
		</div>
	);
}

function AddKey(props: {
	/** The next thing to do here. */
	main: boolean;
	providers: { id: string; label: string }[];
	pages: Record<string, string>;
}) {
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
		<form className="grid items-start gap-3 sm:grid-cols-[11rem_minmax(0,1fr)_auto]" onSubmit={submit}>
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
			<Button
				type="submit"
				look={props.main ? "main" : undefined}
				className="justify-self-end sm:mt-5"
				isDisabled={!key.trim() || add.isPending}
			>
				{add.isPending ? "Checking…" : "Add key"}
			</Button>
		</form>
	);
}
