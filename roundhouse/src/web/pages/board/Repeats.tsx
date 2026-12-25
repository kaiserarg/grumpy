import { DotsThree } from "@phosphor-icons/react";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import type { Project } from "../../../shared/board.ts";
import type { Repeat } from "../../../shared/repeats.ts";
import { stateNames } from "../../../shared/task.ts";
import { api, queries, read, useLive } from "../../lib/data.ts";
import { due } from "../../lib/words.ts";
import { Button, Dialog, Field, IconButton, Lamp, Menu, Problem, Select, say } from "../../ui/index.tsx";

const names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const choices = [
	{ id: "1234567", label: "Every day" },
	{ id: "12345", label: "On weekdays" },
	{ id: "67", label: "At weekends" },
	...names.map((name, index) => ({ id: String(index + 1), label: `Every ${name}` })),
];
const when = ({ days, at }: Pick<Repeat, "days" | "at">) => {
	const known = choices.find((one) => one.id === days)?.label;
	return `${known ?? [...days].map((day) => names[Number(day) - 1]!.slice(0, 3)).join(", ")}, ${at}`;
};

/** What the hub puts into Ready by itself. */
export function Repeats({ project, onClose }: { project: Project; onClose: () => void }) {
	const key = ["repeats", project.id];
	const { data, error, refetch } = useLive(key, ["projects", "tasks"], () =>
		read(api.repeats.of[":project"].$get({ param: { project: project.id } })),
	);
	const [editing, setEditing] = useState<Repeat | "new" | null>(null);
	const act = (work: Promise<unknown>, done?: string) =>
		work
			.then(() => done && say(done))
			.catch((problem) => say(problem instanceof Error ? problem.message : String(problem)))
			.finally(() => void queries.invalidateQueries({ queryKey: key }));
	const list = data?.repeats ?? [];
	const form = editing ?? (data && !list.length ? "new" : null);
	if (form)
		return (
			<Edit
				key={form === "new" ? "new" : form.id}
				project={project.id}
				now={form === "new" ? null : form}
				onClose={() => (list.length ? setEditing(null) : onClose())}
				onSaved={() => {
					setEditing(null);
					void queries.invalidateQueries({ queryKey: key });
				}}
			/>
		);
	return (
		<Dialog
			open
			wide
			onClose={onClose}
			title="Repeating tasks"
			actions={
				<>
					<Button onPress={onClose}>Close</Button>
					<Button look="main" onPress={() => setEditing("new")}>
						Add one
					</Button>
				</>
			}
		>
			{error && <Problem error={error} retry={() => void refetch()} />}
			<p>
				At its time, each puts a new task into Ready. If the one from last time isn't finished, that time is
				left out.
			</p>
			<div className="table-wrap">
				<table className="table board-repeats">
					<thead>
						<tr>
							<th>Task</th>
							<th>When</th>
							<th>Next</th>
							<th className="last">Last</th>
							<th>
								<span className="sr">Actions</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{list.map((one) => {
							const param = { id: String(one.id) };
							return (
								<tr key={one.id}>
									<td>
										<strong>{one.title}</strong>
									</td>
									<td>{when(one)}</td>
									<td>{one.enabled ? due(one.nextAt) : <Lamp state="idle">Off</Lamp>}</td>
									<td className="last">
										{one.last ? (
											<Link to={`/board/${project.id}/${one.last.number}`}>
												#{one.last.number} {stateNames[one.last.state].toLowerCase()}
											</Link>
										) : (
											"Never yet"
										)}
									</td>
									<td>
										<Menu
											button={
												<IconButton label={`More for ${one.title}`} small>
													<DotsThree size={18} />
												</IconButton>
											}
											items={[
												{ id: "edit", label: "Change", onAction: () => setEditing(one) },
												{
													id: "now",
													label: "Add the task now",
													onAction: () =>
														void act(read(api.repeats[":id"].now.$post({ param })), "It is in Ready."),
												},
												{
													id: "enabled",
													label: one.enabled ? "Turn off" : "Turn on",
													onAction: () =>
														void act(
															read(api.repeats[":id"].$patch({ param, json: { enabled: !one.enabled } })),
														),
												},
												{
													id: "remove",
													label: "Remove",
													note: "Tasks it made stay",
													onAction: () => void act(read(api.repeats[":id"].$delete({ param }))),
												},
											]}
										/>
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
		</Dialog>
	);
}

function Edit(props: { project: string; now: Repeat | null; onClose: () => void; onSaved: () => void }) {
	const { now } = props;
	const [title, setTitle] = useState(now?.title ?? "");
	const [doneWhen, setDoneWhen] = useState(now?.doneWhen ?? "");
	const [days, setDays] = useState(now?.days ?? "1234567");
	const [at, setAt] = useState(now?.at ?? "02:00");
	const [error, setError] = useState<unknown>(null);
	const [busy, setBusy] = useState(false);
	const ok = title.trim() !== "" && at !== "";
	const save = async (event?: FormEvent) => {
		event?.preventDefault();
		if (!ok || busy) return;
		setBusy(true);
		setError(null);
		const json = { title: title.trim(), doneWhen, days, at };
		try {
			await (now
				? read(api.repeats[":id"].$patch({ param: { id: String(now.id) }, json }))
				: read(api.repeats.of[":project"].$post({ param: { project: props.project }, json })));
			props.onSaved();
		} catch (problem) {
			setError(problem);
			setBusy(false);
		}
	};
	return (
		<Dialog
			open
			wide
			onClose={props.onClose}
			title={now ? "Change a repeating task" : "Add a repeating task"}
			actions={
				<>
					<Button onPress={props.onClose}>Cancel</Button>
					<Button look="main" isDisabled={!ok || busy} onPress={() => void save()}>
						{now ? "Save" : "Add it"}
					</Button>
				</>
			}
		>
			{error !== null && <Problem error={error} />}
			<form className="board-settings" onSubmit={(event) => void save(event)}>
				<div className="whole">
					<Field
						label="Task"
						autoFocus
						value={title}
						onChange={setTitle}
						maxLength={200}
						placeholder="Update the dependencies, and fix what breaks"
						help="At its time, a new task with this title goes into Ready."
					/>
				</div>
				<div className="whole">
					<Field
						label="What done means"
						rows={3}
						value={doneWhen}
						onChange={setDoneWhen}
						placeholder="Nothing is outdated, and the checks pass."
					/>
				</div>
				<Select
					label="Days"
					value={days}
					options={
						choices.some((one) => one.id === days)
							? choices
							: [{ id: days, label: when({ days, at }) }, ...choices]
					}
					onChange={setDays}
				/>
				<Field label="Time" type="time" value={at} onChange={setAt} />
			</form>
		</Dialog>
	);
}
