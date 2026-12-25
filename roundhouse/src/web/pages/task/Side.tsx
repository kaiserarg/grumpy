import { X } from "@phosphor-icons/react";
import { useState } from "react";
import { Link } from "react-router";
import type { Priority, Project, Task, TaskDetail, TaskPatch, WorkerName } from "../../../shared/board.ts";
import type { Model } from "../../../shared/model.ts";
import { Markdown } from "../../chat/Markdown.tsx";
import { count, money, short } from "../../lib/words.ts";
import { Button, Dialog, Field, IconButton, Lamp, Select, type State } from "../../ui/index.tsx";
import { act, change, resume, stop, useLearned } from "./data.ts";

const workers: Record<WorkerName, string> = {
	hub: "Roundhouse",
	"claude-code": "Claude Code",
	codex: "Codex",
};
const whoWorks = (task: Task, project: Project) => task.worker ?? project.worker;

export function Side(props: {
	detail: TaskDetail;
	project: Project;
	tasks: Task[];
	models: Model[];
	label: (model: string) => string;
}) {
	const { detail, project, tasks, label } = props;
	const { task, runs } = detail;
	const [dialog, setDialog] = useState<"task" | "who" | null>(null);
	const landed = task.state === "landed";
	const worker = whoWorks(task, project);
	const model = task.model ?? project.model;
	const needs = task.needs.flatMap((id) => tasks.find((one) => one.id === id) ?? []);
	const used = [...new Set([...detail.calls, ...runs].flatMap((one) => one.model ?? []))];
	const callsIn = (run?: string) =>
		detail.calls.reduce((sum, one) => sum + (!run || one.run === run ? one.calls : 0), 0);
	return (
		<aside className="task-side" aria-label="About the task">
			<section>
				<header>
					<h2>What done means</h2>
					{!landed && (
						<Button small look="bare" onPress={() => setDialog("task")}>
							Edit
						</Button>
					)}
				</header>
				{task.doneWhen.trim() ? (
					<Markdown text={task.doneWhen.trim()} whole />
				) : (
					<p className="quiet">Not written down. An agent goes by the title alone.</p>
				)}
			</section>
			{needs.length > 0 && (
				<section>
					<h2>Waits for</h2>
					<ul className="needs">
						{needs.map((one) => (
							<li key={one.id}>
								<Link to={`/board/${project.id}/${one.number}`}>
									#{one.number} {one.title}
								</Link>
								<Lamp state={one.state === "landed" ? "go" : one.state === "working" ? "work" : "idle"}>
									{one.state === "landed" ? "Landed" : one.state === "working" ? "Working" : "Not landed"}
								</Lamp>
							</li>
						))}
					</ul>
				</section>
			)}
			<section>
				<header>
					<h2>Who works on it</h2>
					{!landed && (
						<Button small look="bare" onPress={() => setDialog("who")}>
							Change
						</Button>
					)}
				</header>
				<p>
					{workers[worker]}
					{worker === "hub" && <span className="quiet">, model {label(model)}</span>}
				</p>
			</section>
			<Learned project={project.id} number={task.number} />
			{runs.length > 0 && (
				<section>
					<h2>What it cost</h2>
					<table className="table">
						<thead>
							<tr>
								<th>Try</th>
								{detail.calls.length > 0 && <th className="num">Calls</th>}
								<th className="num">Tokens</th>
								<th className="num">Dollars</th>
							</tr>
						</thead>
						<tbody>
							{[...runs]
								.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
								.map((run, index) => (
									<tr key={run.id}>
										<td>
											{index + 1}, {run.agent}
										</td>
										{detail.calls.length > 0 && <td className="num">{count(callsIn(run.id))}</td>}
										<td className="num">{short(run.tokens)}</td>
										<td className="num">{money(run.cost).replace("$", "")}</td>
									</tr>
								))}
						</tbody>
						{runs.length > 1 && (
							<tfoot>
								<tr>
									<td>
										<strong>Together</strong>
									</td>
									{detail.calls.length > 0 && (
										<td className="num">
											<strong>{count(callsIn())}</strong>
										</td>
									)}
									<td className="num">
										<strong>{short(task.tokens)}</strong>
									</td>
									<td className="num">
										<strong>{money(task.cost).replace("$", "")}</strong>
									</td>
								</tr>
							</tfoot>
						)}
					</table>
					{used.length > 0 && <p className="quiet small">{used.map(label).join(", ")}</p>}
				</section>
			)}
			{dialog === "task" && <EditTask task={task} tasks={tasks} onClose={() => setDialog(null)} />}
			{dialog === "who" && (
				<Who
					task={task}
					project={project}
					models={props.models}
					label={label}
					onClose={() => setDialog(null)}
				/>
			)}
		</aside>
	);
}

const standing: Record<string, [State, string]> = {
	holds: ["go", "Holds"],
	check: ["look", "Needs checking"],
	shaken: ["look", "Shaken"],
	refuted: ["halt", "Wrong"],
	replaced: ["idle", "Replaced"],
	undone: ["idle", "Undone"],
	elsewhere: ["idle", "On another branch"],
	withdrawn: ["idle", "Taken back"],
};
function Learned({ project, number }: { project: string; number: number }) {
	const { data } = useLearned(project, number);
	if (!data?.length) return null;
	return (
		<section>
			<h2>What it learned</h2>
			<ul className="learned">
				{data.map(({ piece, state }) => (
					<li key={piece.id}>
						<Link to={`/memory/${project}/${piece.id}`}>{piece.claim}</Link>
						<Lamp state={(standing[state] ?? standing.elsewhere!)[0]}>
							{(standing[state] ?? standing.elsewhere!)[1]}
						</Lamp>
					</li>
				))}
			</ul>
		</section>
	);
}

/** Every task that would wait for this one, straight or through others: waiting for one of them would never end. */
function behind(task: Task, tasks: Task[]): Set<number> {
	const found = new Set([task.id]);
	for (let size = 0; size !== found.size; ) {
		size = found.size;
		for (const one of tasks) if (one.needs.some((need) => found.has(need))) found.add(one.id);
	}
	return found;
}

function EditTask({ task, tasks, onClose }: { task: Task; tasks: Task[]; onClose: () => void }) {
	const [title, setTitle] = useState(task.title);
	const [doneWhen, setDoneWhen] = useState(task.doneWhen);
	const [priority, setPriority] = useState<Priority>(task.priority);
	const [needs, setNeeds] = useState(task.needs);
	const [busy, setBusy] = useState(false);
	const circle = behind(task, tasks);
	const others = tasks.filter(
		(one) => !circle.has(one.id) && !needs.includes(one.id) && one.state !== "landed",
	);
	const save = async () => {
		setBusy(true);
		// Only what was touched: someone else may have changed the rest meanwhile.
		const patch: TaskPatch = {};
		if (title.trim() !== task.title) patch.title = title.trim();
		if (doneWhen !== task.doneWhen) patch.doneWhen = doneWhen;
		if (priority !== task.priority) patch.priority = priority;
		if (needs.join() !== task.needs.join()) patch.needs = needs;
		const said = task.run ? "Saved. Write to the agent if it should know now." : "Saved.";
		if (!Object.keys(patch).length || (await act(change(task.id, patch), said))) onClose();
		else setBusy(false);
	};
	return (
		<Dialog
			open
			wide
			onClose={onClose}
			title="Edit task"
			actions={
				<>
					<Button onPress={onClose}>Cancel</Button>
					<Button look="main" onPress={save} isDisabled={!title.trim() || busy}>
						Save
					</Button>
				</>
			}
		>
			<Field label="Title" value={title} onChange={setTitle} maxLength={200} />
			<Field
				label="What done means"
				help="What must be true at the end. An agent works until it is, and a reviewer checks it against this."
				rows={8}
				value={doneWhen}
				onChange={setDoneWhen}
			/>
			<Select
				label="How soon"
				value={String(priority) as "1" | "2" | "3"}
				onChange={(to) => setPriority(Number(to) as Priority)}
				options={[
					{ id: "1", label: "First" },
					{ id: "2", label: "Normal" },
					{ id: "3", label: "Whenever" },
				]}
			/>
			<div className="task-needs-edit">
				{(others.length > 0 || needs.length > 0) && (
					<Select
						label="Waits for"
						value={null}
						placeholder={others.length ? "Add a task that must land first" : "No other task to wait for"}
						onChange={(id) => setNeeds([...needs, Number(id)])}
						options={others.map((one) => ({ id: String(one.id), label: `#${one.number} ${one.title}` }))}
					/>
				)}
				{needs.map((id) => {
					const one = tasks.find((other) => other.id === id);
					const name = one ? `#${one.number} ${one.title}` : `A task that is gone`;
					return (
						<div key={id}>
							<span>{name}</span>
							<IconButton
								small
								label={`Don't wait for ${name}`}
								onPress={() => setNeeds(needs.filter((n) => n !== id))}
							>
								<X size={14} />
							</IconButton>
						</div>
					);
				})}
			</div>
		</Dialog>
	);
}

function Who(props: {
	task: Task;
	project: Project;
	models: Model[];
	label: (model: string) => string;
	onClose: () => void;
}) {
	const { task, project, label, onClose } = props;
	const [worker, setWorker] = useState<WorkerName | "project">(task.worker ?? "project");
	const [model, setModel] = useState(task.model ?? "project");
	const [busy, setBusy] = useState(false);
	const hub = (worker === "project" ? project.worker : worker) === "hub";
	const save = async () => {
		setBusy(true);
		const to = {
			worker: worker === "project" ? null : worker,
			model: model === "project" || !hub ? null : model,
		};
		const over = async () => {
			await change(task.id, to);
			if (!task.run) return;
			await stop(task.id);
			await resume(task.id);
		};
		if (await act(over(), task.run ? "Handed over. The work so far stays on its branch." : "Saved."))
			onClose();
		else setBusy(false);
	};
	const usable = props.models.filter((one) => one.enabled && one.tools);
	return (
		<Dialog
			open
			onClose={onClose}
			title="Who works on it"
			actions={
				<>
					<Button onPress={onClose}>Cancel</Button>
					<Button look="main" onPress={save} isDisabled={busy}>
						{task.run ? "Stop and hand over" : "Save"}
					</Button>
				</>
			}
		>
			<Select
				label="Worker"
				value={worker}
				onChange={setWorker}
				options={[
					{ id: "project", label: `As the project says: ${workers[project.worker]}` },
					{ id: "hub", label: "Roundhouse", note: "The hub's own agent, on any model that can call tools" },
					{ id: "claude-code", label: "Claude Code", note: "With your own subscription" },
					{ id: "codex", label: "Codex", note: "With your own subscription" },
				]}
			/>
			{hub && (
				<Select
					label="Model"
					value={model}
					onChange={setModel}
					options={[
						{ id: "project", label: `As the project says: ${label(project.model)}` },
						{ id: "auto", label: "Auto", note: "Picked for each step" },
						...usable.map((one) => ({
							id: one.id,
							label: one.label,
							note: one.local ? "On this machine" : undefined,
						})),
					]}
				/>
			)}
			{task.run && (
				<p className="quiet">
					{task.run.agent} is on it now. It stops, and the next one goes on from what it left on the branch,{" "}
					{count(task.run.tokens)} tokens in.
				</p>
			)}
		</Dialog>
	);
}
