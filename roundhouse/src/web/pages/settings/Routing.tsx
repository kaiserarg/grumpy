import { useState } from "react";
import { Link } from "react-router";
import { type Kind, kindNames, type Mode, modeNames } from "../../../shared/llm.ts";
import type { Asker, Routing as Now, Previewed } from "../../../shared/routing.ts";
import { DecisionView } from "../../lib/Decision.tsx";
import { api, queries, read, useLive } from "../../lib/data.ts";
import { KindOf } from "../../lib/KindOf.tsx";
import { ago } from "../../lib/words.ts";
import { modeOptions } from "../../Mode.tsx";
import { Button, Empty, Field, Problem, Section, Select, Switch } from "../../ui/index.tsx";
import { sayProblem } from "./use.ts";
import "./routing.css";

const key = ["routing"];
const again = () => void queries.invalidateQueries({ queryKey: key });

export default function Routing() {
	const { data, error, refetch } = useLive(
		key,
		["settings", "models", "providers", "projects", "apps", "quotas"],
		() => read(api.routing.$get()),
	);
	if (error) return <Problem error={error} retry={refetch} />;
	if (!data) return <div aria-busy="true" />;
	return (
		<>
			<TryIt now={data} />
			<Kinds now={data} />
			<Modes now={data} />
			<Corrections now={data} />
		</>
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
		<Section title="Try it">
			<form
				className="routing-try"
				onSubmit={(event) => {
					event.preventDefault();
					void look();
				}}
			>
				<Field
					label="What would you ask?"
					rows={3}
					value={text}
					onChange={setText}
					help="Nothing is sent to a model. It only shows which one would be picked, and why."
				/>
				<div className="routing-how">
					<Select
						label="Asked from"
						value={from}
						onChange={setFrom}
						options={[
							{ id: "chat", label: "Chat" },
							...now.projects.map(({ id, name }) => ({ id: `project ${id}`, label: name, note: "Project" })),
							...now.apps.map(({ id, name }) => ({ id: `app ${id}`, label: name, note: "App" })),
						]}
					/>
					<Switch on={stays} onChange={setStays}>
						Stays on this machine
					</Switch>
					<Switch on={images} onChange={setImages}>
						With an image
					</Switch>
					<Button type="submit" isDisabled={!text.trim()}>
						Show the pick
					</Button>
				</div>
			</form>
			{error !== null && <Problem error={error} />}
			{found && (
				<div className="routing-found" aria-live="polite">
					<div className="routing-pick">
						<h3>{found.is.chosen ? found.is.names[found.is.chosen] : "Nothing can take this"}</h3>
						<KindOf kind={found.is.kind} of={{ text: found.of }} onChange={() => void look()} />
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
		<Section title="Kinds of work">
			<p className="routing-about">
				Every request is read as one of these. Choose a model for a kind and it goes first there, whenever it
				can take the request.
			</p>
			<table className="table routing-table">
				<thead>
					<tr>
						<th>Kind of work</th>
						<th>Goes to now</th>
						<th>Your choice</th>
					</tr>
				</thead>
				<tbody>
					{now.kinds.map(({ kind, pick, now: goes, why }) => {
						const usable = now.models.filter((model) => kind !== "agent" || model.tools);
						const gone = pick !== null && !usable.some((model) => model.id === pick);
						return (
							<tr key={kind}>
								<td>
									<strong>{kindNames[kind]}</strong>
								</td>
								<td data-label="Goes to now">
									<div>
										{goes ? now.names[goes] : "Nothing"}
										<small>{why}</small>
									</div>
								</td>
								<td data-label="Your choice">
									<Select
										label={`Model for ${kindNames[kind].toLowerCase()}`}
										hideLabel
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
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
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
		<Section title="Modes">
			<p className="routing-about">
				The hub's own mode is on every page, at the foot of the menu. A project or an app can have another. In
				Local only, nothing it asks leaves this machine, and Claude Code and Codex get none of its tasks.
			</p>
			{rows.length ? (
				<table className="table routing-table">
					<thead>
						<tr>
							<th>Who asks</th>
							<th>What it is</th>
							<th>Mode</th>
						</tr>
					</thead>
					<tbody>
						{rows.map(({ type, id, name, mode, what, ...more }) => (
							<tr key={`${type} ${id}`}>
								<td>
									<strong>{name}</strong>
								</td>
								<td data-label="What it is">
									<div>
										{what}
										{"private" in more && more.private && <small>May only use models on this machine</small>}
									</div>
								</td>
								<td data-label="Mode">
									<Select<Mode | "hub">
										label={`Mode of ${name}`}
										hideLabel
										value={mode ?? "hub"}
										options={options}
										onChange={(to) => void change(type, id, to)}
									/>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			) : (
				<Empty>
					Projects on the <Link to="/board">board</Link> and <Link to="/settings/apps">other apps</Link> are
					listed here once there are any.
				</Empty>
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
				<table className="table routing-table">
					<thead>
						<tr>
							<th>Requests like</th>
							<th>Count as</th>
							<th>Said</th>
							<th>
								<span className="sr">Remove</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{now.corrections.map(({ id, ask, kind, at }) => (
							<tr key={id}>
								<td className="routing-ask">{ask}</td>
								<td data-label="Count as">{kindNames[kind]}</td>
								<td data-label="Said">{ago(at)}</td>
								<td>
									<Button
										small
										look="bare"
										aria-label={`Remove: ${ask.slice(0, 80)}`}
										onPress={() => void remove(id)}
									>
										Remove
									</Button>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			) : (
				<Empty>
					Nothing yet. When a request is read as the wrong kind of work, change the kind above, or under the
					answer in Chat. Requests like it are read that way from then on.
				</Empty>
			)}
		</Section>
	);
}
