import { type FormEvent, useState } from "react";
import type { AgentLimits, Settings } from "../../../shared/settings.ts";
import { Button, Field, Lamp, Loading, Problem } from "../../ui/index.tsx";
import { Row, Rows } from "./Row.tsx";
import { useChange, useSettings } from "./use.ts";

const kinds = { bwrap: "bubblewrap", seatbelt: "macOS sandbox" };

export default function Agents() {
	const { data, isError, error, refetch } = useSettings();
	if (isError) return <Problem error={error} retry={refetch} />;
	if (!data) return <Loading />;
	return (
		<Rows>
			<Sandbox sandbox={data.sandbox} />
			<Row
				name="Limits for one run"
				about="An agent that reaches one of these stops, and its task is marked as stuck. What it did stays on its branch. Time spent waiting for you doesn't count."
			>
				<Limits key={JSON.stringify(data.agents)} now={data.agents} />
			</Row>
		</Rows>
	);
}

function Sandbox({ sandbox }: { sandbox: Settings["sandbox"] }) {
	return (
		<Row
			name="Sandbox"
			about="Agents run commands to build and test. In a sandbox, a command can write only in its task's folder, and reaches the network only if the project allows it."
			control={
				sandbox.kind === "none" ? (
					<Lamp state="look">No sandbox on this machine</Lamp>
				) : (
					<Lamp state="go">On, with {kinds[sandbox.kind]}</Lamp>
				)
			}
		>
			{sandbox.kind === "none" && (
				<div className="grid max-w-prose gap-1.5">
					<p>
						Every new command waits until you allow it, on the task's page. A project's setup and checks don't
						wait, and they run code that agents changed, with your rights.
					</p>
					{sandbox.why && (
						<p className="text-muted-foreground">
							{sandbox.why.split("`").map((text, at) => (at % 2 ? <code key={text}>{text}</code> : text))}
						</p>
					)}
				</div>
			)}
		</Row>
	);
}

type Name = keyof AgentLimits;
const fields: { name: Name; label: string; min: number; max: number; optional?: boolean; whole?: boolean }[] =
	[
		{ name: "steps", label: "Steps", min: 5, max: 2000, whole: true },
		{ name: "minutes", label: "Minutes", min: 1, max: 1440, whole: true },
		{ name: "tokens", label: "Tokens", min: 10_000, max: 1_000_000_000, optional: true, whole: true },
		{ name: "dollars", label: "Dollars", min: 0.1, max: 1000, optional: true },
	];

function Limits({ now }: { now: AgentLimits }) {
	const [texts, setTexts] = useState(
		() =>
			Object.fromEntries(
				fields.map(({ name }) => [name, now[name]?.toLocaleString("en-US") ?? ""]),
			) as Record<Name, string>,
	);
	const change = useChange("Limits saved. Runs that start from now on use them.");
	const numbers = fields.map((field) => {
		const text = texts[field.name].replace(/[,\s]/g, "");
		if (!text && field.optional) return { ...field, value: null, wrong: undefined };
		const value = Number(text);
		const wrong =
			!text || !(value >= field.min && value <= field.max) || (field.whole && !Number.isInteger(value))
				? `From ${field.min.toLocaleString("en-US")} to ${field.max.toLocaleString("en-US")}`
				: undefined;
		return { ...field, value, wrong };
	});
	const ok = numbers.every((field) => !field.wrong);
	const same = numbers.every((field) => field.value === now[field.name]);
	const save = (event: FormEvent) => {
		event.preventDefault();
		if (!ok || same) return;
		const agents = Object.fromEntries(numbers.map(({ name, value }) => [name, value])) as AgentLimits;
		change.mutate({ agents });
	};
	return (
		<form onSubmit={save} className="grid gap-4" noValidate>
			<div className="grid grid-cols-2 items-start gap-x-4 gap-y-3 @xl:grid-cols-4">
				{numbers.map(({ name, label, optional, wrong }) => (
					<Field
						key={name}
						label={label}
						inputMode="decimal"
						value={texts[name]}
						onChange={(text) => setTexts((all) => ({ ...all, [name]: text }))}
						placeholder={optional ? "No limit" : undefined}
						wrong={wrong}
					/>
				))}
			</div>
			<Button type="submit" className="justify-self-end" isDisabled={!ok || same || change.isPending}>
				Save limits
			</Button>
		</form>
	);
}
