import { useState } from "react";
import { useNavigate } from "react-router";
import type { Project, ProjectEdit, WorkerName } from "../../../shared/board.ts";
import type { Mode } from "../../../shared/llm.ts";
import { workerNames } from "../../../shared/task.ts";
import { api, queries, read, useLive } from "../../lib/data.ts";
import { modeOptions } from "../../Mode.tsx";
import { Button, Dialog, Field, Problem, Select, Stepper, Switch, say } from "../../ui/index.tsx";
import { Trial } from "./Trial.tsx";

/** Everything about a project that isn't its tasks. */
export function ProjectSettings(props: { open: boolean; onClose: () => void; project: Project }) {
	// Mounted only while open, so it starts from what is saved each time.
	return props.open ? <Settings {...props} /> : null;
}

function Settings({ onClose, project }: { onClose: () => void; project: Project }) {
	const navigate = useNavigate();
	const param = { project: project.id };
	const [change, setChange] = useState<Partial<ProjectEdit>>({});
	const [leaving, setLeaving] = useState(false);
	const [error, setError] = useState<unknown>(null);
	const [busy, setBusy] = useState(false);
	const now = { ...project, ...change };
	const edit = (more: Partial<ProjectEdit>) => setChange({ ...change, ...more });

	const workers = useLive(["workers", project.id], ["settings"], () =>
		read(api.board.projects[":project"].workers.$get({ param })),
	);
	const models = useLive(["models"], ["models", "providers"], () => read(api.models.$get()));
	const folder = useLive(["look", project.path], [], () =>
		read(api.board.look.$post({ json: { path: project.path } })),
	);
	const usable = (models.data?.models ?? []).filter((model) => model.enabled && model.tools);
	const branches = [...new Set([project.target, ...(folder.data?.branches ?? [])])].filter(
		(name) => !name.startsWith("task/"),
	);

	const run = async (work: () => Promise<unknown>) => {
		setBusy(true);
		setError(null);
		try {
			await work();
			onClose();
			await queries.invalidateQueries({ queryKey: ["board"] });
		} catch (problem) {
			setError(problem);
		}
		setBusy(false);
	};
	const save = () => run(() => read(api.board.projects[":project"].$patch({ param, json: change })));
	const remove = async () => {
		const off = () => read(api.board.projects[":project"].$delete({ param }));
		const other = queries
			.getQueryData<{ projects: Project[] }>(["board"])
			?.projects.find((one) => one.id !== project.id);
		if (!other) {
			await run(off);
			navigate("/board");
			return;
		}
		// To the next project first, so that this page doesn't ask for one that is just going.
		onClose();
		await navigate(`/board/${other.id}`, { flushSync: true });
		try {
			await off();
			say(`${project.name} is off the board.`);
		} catch (problem) {
			say(problem instanceof Error ? problem.message : String(problem));
		}
	};

	const { counts } = project;
	const unfinished = counts.idea + counts.ready + counts.working + counts.review;
	if (leaving) {
		return (
			<Dialog
				open
				onClose={() => setLeaving(false)}
				title={`Take ${project.name} off the board?`}
				actions={
					<>
						<Button autoFocus onPress={() => setLeaving(false)}>
							Keep it
						</Button>
						<Button look="danger" isDisabled={busy} onPress={() => void remove()}>
							Take it off
						</Button>
					</>
				}
			>
				{error !== null && <Problem error={error} />}
				<p>
					Its tasks and everything agents said about them are deleted here
					{unfinished > 0 && `, ${unfinished} of them not finished`}. The folder <code>{project.path}</code>{" "}
					stays as it is, and so do the branches of unfinished tasks.
				</p>
			</Dialog>
		);
	}
	return (
		<Dialog
			open
			onClose={onClose}
			title="Project settings"
			wide
			actions={
				<>
					<Button look="bare" className="mr-auto text-destructive" onPress={() => setLeaving(true)}>
						Take off the board
					</Button>
					<Button onPress={onClose}>Cancel</Button>
					<Button
						look="main"
						isDisabled={busy || !now.name.trim() || sameTimes(now.starts) || Object.keys(change).length === 0}
						onPress={() => void save()}
					>
						Save
					</Button>
				</>
			}
		>
			{error !== null && <Problem error={error} />}
			<div className="grid items-start gap-x-5 gap-y-4 sm:grid-cols-2 [&>h3]:col-span-full [&>h3]:mt-2 [&>h3]:border-t [&>h3]:pt-5 [&>h3]:font-semibold">
				<Field label="Name" value={now.name} onChange={(name) => edit({ name })} />
				<Select
					label="Work lands on"
					value={now.target}
					options={branches.map((id) => ({ id, label: id }))}
					onChange={(target) => edit({ target })}
				/>
				<h3>Before work lands</h3>
				<Field
					label="Checks"
					mono
					value={now.checks}
					onChange={(checks) => edit({ checks })}
					help="Has to pass before anything lands. Without one, nothing is checked."
				/>
				<Field
					label="Setup"
					mono
					value={now.setup}
					onChange={(setup) => edit({ setup })}
					help="Runs once in each agent's copy of the project, and may use the network."
				/>
				<Trial
					project={project}
					edited={
						now.checks !== project.checks || now.setup !== project.setup || now.network !== project.network
					}
				/>
				<Stepper
					label="Minutes it may take"
					value={now.checkMinutes}
					min={1}
					max={240}
					onChange={(checkMinutes) => edit({ checkMinutes })}
				/>
				<Switch on={now.network} onChange={(network) => edit({ network })}>
					Checks and agents' commands may use the network
				</Switch>
				<h3>Agents</h3>
				<Select<WorkerName>
					label="Who works"
					value={now.worker}
					options={(Object.keys(workerNames) as WorkerName[]).map((id) => {
						const missing = workers.data?.workers.find((worker) => worker.name === id)?.missing;
						const about = id === "hub" ? "Any model that can use tools" : "Its own program, on your own plan";
						return { id, label: workerNames[id], note: missing ?? about };
					})}
					// A model of ours means nothing to another program.
					onChange={(worker) => edit(worker === "hub" ? { worker } : { worker, model: "auto" })}
				/>
				{now.worker === "hub" ? (
					<Select
						label="Model"
						value={now.model}
						options={[
							{ id: "auto", label: "Auto", note: "Picks for each step" },
							...usable.map((model) => ({ id: model.id, label: model.label })),
							...(now.model === "auto" || usable.some((model) => model.id === now.model)
								? []
								: [{ id: now.model, label: now.model, note: "Turned off, or gone" }]),
						]}
						onChange={(model) => edit({ model })}
					/>
				) : (
					<p className="self-center text-muted-foreground text-xs/relaxed">
						It picks its own model, as it does when you use it yourself.
					</p>
				)}
				<When starts={now.starts} onChange={(starts) => edit({ starts })} worker={now.worker} />
				<Select<Mode | "hub">
					label="Mode"
					value={now.mode ?? "hub"}
					options={[{ id: "hub", label: "Same as the hub" }, ...modeOptions]}
					onChange={(mode) => edit({ mode: mode === "hub" ? null : mode })}
				/>
				<div className="col-span-full">
					<Field
						label="What every agent is told"
						rows={4}
						value={now.brief}
						onChange={(brief) => edit({ brief })}
						placeholder="Use the parts in src/ui. Never edit a migration that is on main."
						help="Beside the task itself. Instructions in the repository, such as AGENTS.md, are read too."
					/>
				</div>
				<div className="col-span-full">
					<Switch on={now.review} onChange={(review) => edit({ review })}>
						I look at the work before it lands
					</Switch>
				</div>
			</div>
		</Dialog>
	);
}

const sameTimes = (starts: string) => starts.includes("-") && starts.slice(0, 5) === starts.slice(6);

type Kind = "any" | "hours" | "spare";
function When(props: { starts: string; worker: WorkerName; onChange: (starts: string) => void }) {
	const { starts, onChange } = props;
	const kind: Kind = starts === "any" || starts === "spare" ? starts : "hours";
	const [from = "", to = ""] = kind === "hours" ? starts.split("-") : [];
	return (
		<>
			<Select<Kind>
				label="When agents start"
				value={kind}
				options={[
					{ id: "any", label: "Any time" },
					{ id: "hours", label: "Between two times", note: "Such as at night" },
					{ id: "spare", label: "When use would be lost", note: "A limit resets soon and has a lot left" },
				]}
				onChange={(next) => onChange(next === "hours" ? "22:00-07:00" : next)}
			/>
			{kind === "hours" ? (
				<div className="grid grid-cols-2 gap-3">
					<Field
						label="From"
						type="time"
						value={from}
						onChange={(value) => value && onChange(`${value}-${to}`)}
					/>
					<Field
						label="To"
						type="time"
						value={to}
						onChange={(value) => value && onChange(`${from}-${value}`)}
						wrong={from === to ? "Choose another time than the first." : undefined}
					/>
				</div>
			) : (
				<p className="self-center text-muted-foreground text-xs/relaxed">
					{kind === "spare"
						? `Needs a limit on ${props.worker === "hub" ? "tokens or requests" : workerNames[props.worker]} with the time it resets, on the Usage page.`
						: "As soon as a task is ready and a place is free."}
				</p>
			)}
			{kind !== "any" && (
				<p className="col-span-full text-muted-foreground text-xs/relaxed">
					An agent that is at work goes on to the end of its task.
				</p>
			)}
		</>
	);
}
