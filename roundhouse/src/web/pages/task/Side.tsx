import { cn } from "cn";
import { XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Priority, Project, Task, TaskDetail, TaskPatch, WorkerName } from "../../../shared/board.ts";
import type { Model } from "../../../shared/model.ts";
import { Markdown } from "../../chat/Markdown.tsx";
import { ago, count, moneyOf, short } from "../../lib/words.ts";
import { Button, Dialog, Field, IconButton, Lamp, Section, Select, type State } from "../../ui/index.tsx";
import { act, change, resume, stop, useLearned } from "./data.ts";
import { type Stop, stops } from "./line.ts";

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
	className?: string;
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
		<aside
			aria-label="About the task"
			className={cn(
				"relative grid grid-cols-[minmax(0,1fr)] content-start gap-7 px-4 pt-3.5 pb-8 @4xl:overflow-y-auto @4xl:border-l @max-4xl:border-t",
				props.className,
			)}
			// It scrolls, and a landed task has nothing in it to focus
			tabIndex={landed ? 0 : undefined}
		>
			<Section
				title="What done means"
				className="gap-1.5"
				tools={
					!landed && (
						<Button small look="bare" className="-mr-2.5" onPress={() => setDialog("task")}>
							Edit
						</Button>
					)
				}
			>
				{task.doneWhen.trim() ? (
					<div className="[&_.chat-prose]:text-sm! [&_.chat-prose_:is(ol,ul)]:pl-4.5!">
						<Markdown text={task.doneWhen.trim()} whole />
					</div>
				) : (
					<p className="text-muted-foreground">Not written down. An agent goes by the title alone.</p>
				)}
			</Section>
			{needs.length > 0 && (
				<Section title="Waits for" className="gap-1.5">
					<ul className="grid gap-2.5">
						{needs.map((one) => (
							<li key={one.id} className="wrap-anywhere grid gap-0.5">
								<Link to={`/board/${project.id}/${one.number}`} className={link}>
									#{one.number} {one.title}
								</Link>
								<Lamp state={one.state === "landed" ? "go" : one.state === "working" ? "work" : "idle"}>
									{one.state === "landed" ? "Landed" : one.state === "working" ? "Working" : "Not landed"}
								</Lamp>
							</li>
						))}
					</ul>
				</Section>
			)}
			<Section
				title="Who works on it"
				className="gap-1.5"
				tools={
					!landed && (
						<Button small look="bare" className="-mr-2.5" onPress={() => setDialog("who")}>
							Change
						</Button>
					)
				}
			>
				<p className="wrap-anywhere">
					{workers[worker]}
					{worker === "hub" && <span className="text-muted-foreground">, model {label(model)}</span>}
				</p>
			</Section>
			<Way detail={detail} project={project} />
			<Learned project={project.id} number={task.number} />
			{runs.length > 0 && (
				<Section title="What it cost" className="gap-0.5">
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Try</TableHead>
								{detail.calls.length > 0 && <TableHead className={num}>Calls</TableHead>}
								<TableHead className={num}>Tokens</TableHead>
								<TableHead className={num}>Dollars</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{[...runs]
								.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
								.map((run, index) => (
									<TableRow key={run.id}>
										<TableCell className="py-1.5">
											{index + 1}, {run.agent}
										</TableCell>
										{detail.calls.length > 0 && (
											<TableCell className={num}>{count(callsIn(run.id))}</TableCell>
										)}
										<TableCell className={num}>{short(run.tokens)}</TableCell>
										<TableCell className={num}>{moneyOf(run).replace("$", "")}</TableCell>
									</TableRow>
								))}
							{runs.length > 1 && (
								<TableRow className="font-medium">
									<TableCell className="py-1.5">Together</TableCell>
									{detail.calls.length > 0 && <TableCell className={num}>{count(callsIn())}</TableCell>}
									<TableCell className={num}>{short(task.tokens)}</TableCell>
									<TableCell className={num}>{moneyOf(task).replace("$", "")}</TableCell>
								</TableRow>
							)}
						</TableBody>
					</Table>
					{used.length > 0 && (
						<p className="pt-1.5 text-muted-foreground text-xs">{used.map(label).join(", ")}</p>
					)}
				</Section>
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

const num = "py-1.5 text-right whitespace-nowrap";
const link = "underline-offset-3 hover:underline";

const signs: Record<Stop["state"], State> = { done: "go", now: "work", bad: "halt", ahead: "idle" };
/** From claimed to landed: how far it is, and how long each part took. */
function Way({ detail, project }: { detail: TaskDetail; project: Project }) {
	const [now, setNow] = useState(Date.now);
	const going = !!detail.task.run;
	useEffect(() => {
		if (!going) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [going]);
	return (
		<Section title="Where it is" className="gap-2">
			<ol className="grid gap-1.5" aria-label="Where it is">
				{stops(detail, project, now).map((stop) => (
					<li
						key={stop.name}
						className="flex items-start gap-2 leading-5"
						aria-current={stop.state === "now" ? "step" : undefined}
					>
						<Lamp
							// A review goes on when a person does something, not by itself.
							state={stop.state === "now" && stop.name === "Review" ? "look" : signs[stop.state]}
							className={cn("w-22 shrink-0", stop.state === "ahead" && "text-muted-foreground")}
						>
							{stop.name}
						</Lamp>
						<span className="wrap-anywhere min-w-0 flex-1 text-muted-foreground">{stop.words}</span>
						{stop.at && (
							<time
								className="shrink-0 text-muted-foreground text-xs/5"
								dateTime={stop.at}
								title={new Date(stop.at).toLocaleString("en-US")}
							>
								{ago(stop.at, now)}
							</time>
						)}
					</li>
				))}
			</ol>
		</Section>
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
		<Section title="What it learned" className="gap-1.5">
			<ul className="grid gap-2.5">
				{data.map(({ piece, state }) => (
					<li key={piece.id} className="wrap-anywhere grid gap-0.5">
						<Link to={`/memory/${project}/${piece.id}`} className={link}>
							{piece.claim}
						</Link>
						<Lamp state={(standing[state] ?? standing.elsewhere!)[0]}>
							{(standing[state] ?? standing.elsewhere!)[1]}
						</Lamp>
					</li>
				))}
			</ul>
		</Section>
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
			<div className="grid gap-1.5">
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
						<div key={id} className="flex items-center justify-between gap-3 border-b py-1">
							<span className="wrap-anywhere min-w-0">{name}</span>
							<IconButton
								small
								label={`Don't wait for ${name}`}
								onPress={() => setNeeds(needs.filter((n) => n !== id))}
							>
								<XIcon />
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
				<p className="text-muted-foreground">
					{task.run.agent} is on it now. It stops, and the next one goes on from what it left on the branch,{" "}
					{count(task.run.tokens)} tokens in.
				</p>
			)}
		</Dialog>
	);
}
