import { type FormEvent, type ReactNode, useId, useState } from "react";
import { Form } from "react-aria-components";
import { knownProviders } from "../../../shared/known.ts";
import type { Model, ModelEdits, Provider } from "../../../shared/model.ts";
import { api, read } from "../../lib/data.ts";
import { count } from "../../lib/words.ts";
import { Button, Dialog, Field, Problem, Select, Switch, say } from "../../ui/index.tsx";
import { act, patchModel, undoEdits } from "./data.ts";

/** A dialog with a form that is sent to the hub. It stays open, with the reason, when that fails. */
export function Ask(props: {
	title: string;
	children: ReactNode;
	send: string;
	sending: string;
	ready: boolean;
	onSend: () => Promise<unknown>;
	onClose: () => void;
	more?: ReactNode;
	/** It deletes something. */
	danger?: boolean;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	const form = useId();
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (busy || !props.ready) return;
		setBusy(true);
		setError(undefined);
		try {
			await props.onSend();
			props.onClose();
		} catch (problem) {
			setError(problem);
			setBusy(false);
		}
	};
	return (
		<Dialog
			open
			onClose={props.onClose}
			title={props.title}
			actions={
				<>
					{props.more}
					<Button onPress={props.onClose}>Cancel</Button>
					<Button
						look={props.danger ? "danger" : "main"}
						type="submit"
						form={form}
						isDisabled={busy || !props.ready}
					>
						{busy ? props.sending : props.send}
					</Button>
				</>
			}
		>
			<Form
				id={form}
				className="grid grid-cols-[minmax(0,1fr)] gap-4 [&_a]:underline [&_a]:underline-offset-3"
				onSubmit={submit}
			>
				{props.children}
				{error !== undefined && <Problem error={error} />}
			</Form>
		</Dialog>
	);
}

/** `models` counts the ones that are on now, after a key was taken. */
export async function sendKey(provider: Provider, json: { key: string } | { variable: string }) {
	await read(api.models.providers[":id"].key.$put({ param: { id: provider.id }, json }));
	const { models } = await read(api.models.$get());
	const on = models.filter((model) => model.provider === provider.id && model.enabled).length;
	say(`${provider.name} works. ${count(on)} ${on === 1 ? "model is" : "models are"} on.`);
}

export function KeyDialog({ provider, onClose }: { provider: Provider; onClose: () => void }) {
	const [key, setKey] = useState("");
	const page = knownProviders.find((known) => known.id === provider.id)?.keyPage;
	return (
		<Ask
			title={provider.hasKey ? `Replace the key for ${provider.name}` : `Add a key for ${provider.name}`}
			send={provider.hasKey ? "Replace key" : "Add key"}
			sending="Trying the key"
			ready={!!key.trim()}
			onSend={() => sendKey(provider, { key })}
			onClose={onClose}
		>
			{page && (
				<p>
					Make one at{" "}
					<a href={page} target="_blank" rel="noreferrer">
						{new URL(page).host}
					</a>
					, then paste it here.
				</p>
			)}
			<Field
				label="Key"
				type="password"
				autoComplete="off"
				autoFocus
				mono
				value={key}
				onChange={setKey}
				help="It is tried first, then kept encrypted on this computer. This page never shows it again."
			/>
		</Ask>
	);
}

export function AddressDialog({ onClose }: { onClose: () => void }) {
	const [name, setName] = useState("");
	const [baseUrl, setBaseUrl] = useState("");
	const [key, setKey] = useState("");
	return (
		<Ask
			title="Add an address"
			send="Add address"
			sending="Asking what it has"
			ready={!!name.trim() && !!baseUrl.trim()}
			onSend={async () => {
				const json = { name, baseUrl, ...(key.trim() ? { key } : {}) };
				const added = await read(api.models.providers.$post({ json }));
				say(`${added.name} was added.`);
			}}
			onClose={onClose}
		>
			<p>Any server that speaks OpenAI's protocol: another company's, or one on your network.</p>
			<Field label="Name" value={name} onChange={setName} autoFocus maxLength={60} />
			<Field
				label="Address"
				value={baseUrl}
				onChange={setBaseUrl}
				mono
				inputMode="url"
				placeholder="https://api.example.com/v1"
			/>
			<Field
				label="Key, if it needs one"
				type="password"
				autoComplete="off"
				mono
				value={key}
				onChange={setKey}
			/>
		</Ask>
	);
}

const number = (text: string) => {
	const value = Number(text.replaceAll(",", "").trim());
	return text.trim() === "" || !Number.isFinite(value) || value < 0 ? null : value;
};
const wrong = (text: string) =>
	text.trim() !== "" && number(text) === null ? "This isn't a number." : undefined;
const tiers = [
	{ id: "1", label: "Small", note: "Quick and cheap. For light work." },
	{ id: "2", label: "Middle", note: "For most work." },
	{ id: "3", label: "Most capable", note: "For the hard things." },
] as const;

export function EditDialog({ model, onClose }: { model: Model; onClose: () => void }) {
	const start = {
		label: model.label,
		context: String(model.context),
		input: model.price.input === null ? "" : String(model.price.input),
		output: model.price.output === null ? "" : String(model.price.output),
		cacheRead: model.price.cacheRead === null ? "" : String(model.price.cacheRead),
		cacheWrite: model.price.cacheWrite === null ? "" : String(model.price.cacheWrite),
		tier: String(model.tier) as "1" | "2" | "3",
		tools: model.tools,
		images: model.images,
		thinking: model.thinking,
	};
	const [now, setNow] = useState(start);
	const text = (field: "context" | "input" | "output" | "cacheRead" | "cacheWrite", label: string) => (
		<Field
			label={label}
			inputMode="decimal"
			value={now[field]}
			onChange={(value) => setNow({ ...now, [field]: value })}
			isInvalid={!!wrong(now[field])}
		/>
	);
	// Only what was changed is sent, so the rest keeps following the catalog.
	const changes = (): ModelEdits => {
		const edits: ModelEdits = {};
		if (now.label !== start.label) edits.label = now.label;
		const context = number(now.context);
		if (now.context !== start.context && context) edits.context = Math.round(context);
		if (now.tier !== start.tier) edits.tier = Number(now.tier);
		for (const field of ["tools", "images", "thinking"] as const)
			if (now[field] !== start[field]) edits[field] = now[field];
		const price: NonNullable<ModelEdits["price"]> = {};
		for (const field of ["input", "output", "cacheRead", "cacheWrite"] as const)
			if (now[field] !== start[field]) price[field] = number(now[field]);
		if (Object.keys(price).length) edits.price = price;
		return edits;
	};
	const fine = [now.context, now.input, now.output, now.cacheRead, now.cacheWrite].every(
		(one) => !wrong(one),
	);
	return (
		<Ask
			title={`Edit ${model.label}`}
			send="Save"
			sending="Saving"
			ready={fine && !!now.label.trim() && (number(now.context) ?? 0) >= 256}
			onSend={() => patchModel(model.id, changes())}
			onClose={onClose}
			more={
				model.edited && (
					<Button
						look="bare"
						className="mr-auto"
						onPress={() => {
							onClose();
							void act(undoEdits(model.id), `${model.label} is back to what the catalog says.`);
						}}
					>
						Undo my changes
					</Button>
				)
			}
		>
			<p className="wrap-anywhere font-mono text-muted-foreground text-xs">{model.id}</p>
			<Field label="Name" value={now.label} onChange={(label) => setNow({ ...now, label })} maxLength={100} />
			<div className="grid gap-4 sm:grid-cols-2">
				{text("context", "Longest input, in tokens")}
				<Select
					label="How capable"
					options={[...tiers]}
					value={now.tier}
					onChange={(tier) => setNow({ ...now, tier })}
				/>
			</div>
			{!model.local && (
				<fieldset className="border-t pt-4">
					<legend className="float-left mb-3 w-full text-muted-foreground">
						Dollars per million tokens. Leave empty what you don't know.
					</legend>
					<div className="grid gap-4 clear-both sm:grid-cols-2">
						{text("input", "Input")}
						{text("output", "Output")}
						{text("cacheRead", "Input read from cache")}
						{text("cacheWrite", "Input written to cache")}
					</div>
				</fieldset>
			)}
			<div className="flex flex-wrap gap-x-6 gap-y-3 border-t pt-4">
				{(["tools", "images", "thinking"] as const).map((field) => (
					<Switch key={field} on={now[field]} onChange={(on) => setNow({ ...now, [field]: on })}>
						{{ tools: "Can use tools", images: "Can see images", thinking: "Can think first" }[field]}
					</Switch>
				))}
			</div>
		</Ask>
	);
}
