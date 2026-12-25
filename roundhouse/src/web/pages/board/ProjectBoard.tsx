import { EllipsisIcon, SettingsIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { Project, StepRow, Task, TaskState } from "../../../shared/board.ts";
import type { LiveEvent } from "../../../shared/live.ts";
import { stateNames, stepLine } from "../../../shared/task.ts";
import { api, queries, read, useEvents, useLive } from "../../lib/data.ts";
import {
	Bar,
	Button,
	Choice,
	IconButton,
	Lamp,
	Linked,
	Menu,
	Page,
	Problem,
	Select,
	Stepper,
	say,
} from "../../ui/index.tsx";
import { lastProject } from "../Board.tsx";
import { AddProject } from "./AddProject.tsx";
import { Column } from "./Column.tsx";
import { FirstStart } from "./FirstStart.tsx";
import { byRank, placed } from "./order.ts";
import { ProjectSettings } from "./ProjectSettings.tsx";
import { Repeats } from "./Repeats.tsx";
import { Split } from "./Split.tsx";
import { tryAgain, verdict } from "./Trial.tsx";

type Data = { project: Project; tasks: Task[] };
const states = Object.keys(stateNames) as TaskState[];
const failed = (error: unknown) => say(error instanceof Error ? error.message : String(error));

export function ProjectBoard() {
	const id = useParams().project!;
	const navigate = useNavigate();
	const key = useMemo(() => ["board", id], [id]);
	const board = useLive(["board"], ["projects", "tasks", "approvals"], () => read(api.board.$get()));
	const here = useLive<Data>(key, ["projects", "tasks", "landings", "approvals"], () =>
		read(api.board.projects[":project"].$get({ param: { project: id } })),
	);
	const [dialog, setDialog] = useState<
		"project" | "settings" | "split" | "repeats" | { start: number } | null
	>(null);
	const [adding, setAdding] = useState(false);
	const [dragged, setDragged] = useState<Task | null>(null);
	/** The task pointed at or focused, to show what it is connected to. */
	const [at, setAt] = useState<number | null>(null);
	const [shown, setShown] = useState<TaskState | null>(null);
	const { project, tasks = [] } = here.data ?? {};

	useEffect(() => {
		if (project) localStorage.setItem(lastProject, project.id);
	}, [project]);

	// Steps come many times a second, so they go straight onto the card instead of reading the board again.
	useEvents(
		useCallback(
			(event: LiveEvent) => {
				if (event.topic !== "runs" || !event.data) return;
				const { run, step } = event.data as StepRow;
				const last = stepLine(step);
				if (!last) return;
				queries.setQueryData<Data>(
					key,
					(old) =>
						old && {
							...old,
							tasks: old.tasks.map((task) =>
								task.run?.id === run ? { ...task, run: { ...task.run, last } } : task,
							),
						},
				);
			},
			[key],
		),
	);

	useEffect(() => {
		const press = (event: KeyboardEvent) => {
			const typing = (event.target as HTMLElement).closest(
				"input, textarea, [contenteditable], [role=dialog]",
			);
			if (event.key !== "n" || event.metaKey || event.ctrlKey || event.altKey || typing) return;
			event.preventDefault();
			setShown("ready");
			setAdding(true);
		};
		window.addEventListener("keydown", press);
		return () => window.removeEventListener("keydown", press);
	}, []);

	const byId = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
	const columns = useMemo(
		() =>
			states.map((state) => ({ state, tasks: tasks.filter((task) => task.state === state).sort(byRank) })),
		[tasks],
	);

	const move = async (task: Task, state: TaskState, before?: number | null) => {
		// Shown at once, and put right by the server's answer.
		await queries.cancelQueries({ queryKey: key, exact: true });
		queries.setQueryData<Data>(
			key,
			(old) => old && { ...old, tasks: placed(old.tasks, task.id, state, before) },
		);
		try {
			await read(
				api.board.tasks[":id"].move.$post({ param: { id: String(task.id) }, json: { state, before } }),
			);
		} catch (error) {
			failed(error);
		}
		void queries.invalidateQueries({ queryKey: key });
	};
	const change = async (json: { agents: number }) => {
		queries.setQueryData<Data>(key, (old) => old && { ...old, project: { ...old.project, ...json } });
		try {
			await read(api.board.projects[":project"].$patch({ param: { project: id }, json }));
		} catch (error) {
			failed(error);
		}
		void queries.invalidateQueries({ queryKey: key });
	};
	const stopAll = async () => {
		await read(api.board.projects[":project"].stop.$post({ param: { project: id } })).catch(failed);
		void queries.invalidateQueries({ queryKey: key });
	};
	const mend = async () => {
		try {
			await read(api.board.projects[":project"].mend.$post({ param: { project: id } }));
			await queries.invalidateQueries({ queryKey: key });
			setShown("ready");
			if (project!.agents === 0) setAgents(1);
		} catch (error) {
			failed(error);
		}
	};
	const setAgents = (agents: number) => {
		// The first start is the one that needs explaining: nothing has run here yet.
		const fresh = project!.agents === 0 && !tasks.some((task) => task.run || task.branch || task.landedSha);
		if (fresh) setDialog({ start: agents });
		else void change({ agents });
	};

	if (!project)
		return (
			<Page title="Board">
				{here.error && <Problem error={here.error} retry={() => void here.refetch()} />}
				{here.error && (
					<p>
						<Button onPress={() => navigate("/board")}>Go to your projects</Button>
					</p>
				)}
			</Page>
		);

	const waiting = project.needsYou;
	const needs = waiting === 1 ? "1 task needs you" : `${waiting} tasks need you`;
	const first = tasks.find(
		(task) => task.approvals || task.stuck || (task.state === "review" && task.landing?.state === "passed"),
	);
	const { trial } = project;
	const red = trial?.state === "failed" ? verdict(project, trial) : null;
	const trying = trial?.state === "waiting" || trial?.state === "checking";
	const finishing = project.agents === 0 && project.counts.working > 0;
	const visible = shown ?? (project.counts.review ? "review" : project.counts.working ? "working" : "ready");
	const tools = (
		<div className="contents max-md:flex max-md:w-full max-md:items-center max-md:gap-2">
			<Stepper
				className="max-md:mr-auto"
				label="Agents at work"
				value={project.agents}
				min={0}
				max={8}
				onChange={setAgents}
			/>
			<Button look="bare" className="max-md:hidden" onPress={() => setDialog("repeats")}>
				Repeating
			</Button>
			<Button look="bare" className="max-md:hidden" onPress={() => setDialog("split")}>
				Split a goal
			</Button>
			<Menu
				button={
					<IconButton label="More" className="md:hidden">
						<EllipsisIcon />
					</IconButton>
				}
				items={[
					{ id: "split", label: "Split a goal", onAction: () => setDialog("split") },
					{ id: "repeats", label: "Repeating tasks", onAction: () => setDialog("repeats") },
				]}
			/>
			<Button
				look="main"
				onPress={() => {
					setShown("ready");
					setAdding(true);
				}}
			>
				Add task
			</Button>
		</div>
	);
	return (
		<main className="@container flex h-full flex-col">
			<title>{`${project.name} · Board · Roundhouse`}</title>
			<Bar title="Board" tools={tools}>
				<Select
					label="Project"
					hideLabel
					className="w-52 max-sm:min-w-0 max-sm:flex-1"
					value={project.id}
					options={[
						{
							id: "overview",
							label: "All projects",
							note: board.data?.needsYou
								? `${board.data.needsYou} waiting for you`
								: "What happened, and what waits",
						},
						...(board.data?.projects ?? [project]).map((one) => ({
							id: one.id,
							label: one.name,
							note: one.needsYou ? `${one.needsYou} waiting for you` : one.path,
						})),
						{ id: "+", label: "Add a project" },
					]}
					onChange={(to) => (to === "+" ? setDialog("project") : navigate(`/board/${to}`))}
				/>
				<IconButton label="Project settings" onPress={() => setDialog("settings")}>
					<SettingsIcon />
				</IconButton>
			</Bar>
			{(waiting > 0 || project.idle || project.note || red || trying || finishing) && (
				<ul className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b px-4 py-2 [&>li]:flex [&>li]:min-h-7 [&>li]:flex-wrap [&>li]:items-center [&>li]:gap-x-2 [&_a]:underline [&_a]:underline-offset-3">
					{waiting > 0 && (
						<li>
							<Lamp state="look" className="font-medium">
								{first ? <Link to={`/board/${id}/${first.number}`}>{needs}</Link> : needs}
							</Lamp>
						</li>
					)}
					{project.agents > 0 && project.idle && (
						<li>
							No agent is starting: <Linked>{project.idle}</Linked>
						</li>
					)}
					{project.note && <li>{project.note}</li>}
					{trying && (
						<li>
							<Lamp state="work">
								Trying the project's commands on {project.target}, before any agent needs them
							</Lamp>
						</li>
					)}
					{red && (
						<li>
							<Lamp state={red.state}>{red.words}</Lamp>
							{project.mend !== null ? (
								<span>
									<Link to={`/board/${id}/${project.mend}`}>Task {project.mend}</Link> is to fix that
								</span>
							) : (
								trial?.reason === "checks" && (
									<Button small onPress={() => void mend()}>
										Let an agent fix it
									</Button>
								)
							)}
							<Button look="bare" small onPress={() => setDialog("settings")}>
								See the output
							</Button>
							<Button look="bare" small onPress={() => void tryAgain(id)}>
								Try again
							</Button>
						</li>
					)}
					{finishing && (
						<li>
							{project.counts.working === 1 ? "1 agent is" : `${project.counts.working} agents are`} still
							finishing.
							<Button look="bare" small onPress={() => void stopAll()}>
								Stop now, keep the work
							</Button>
						</li>
					)}
				</ul>
			)}
			<div className="@4xl:hidden px-4 pt-3">
				<Choice
					label="Column"
					value={visible}
					onChange={setShown}
					className="w-full [&>*]:flex-1 [&>*]:px-1 [&>*]:text-xs"
					options={columns.map(({ state, tasks }) => ({
						id: state,
						label: `${stateNames[state]} ${tasks.length}`,
					}))}
				/>
			</div>
			<div className="grid min-h-0 flex-1 grid-cols-1 @4xl:grid-cols-5 @4xl:gap-2.5 pt-3 @4xl:px-4 @4xl:pb-4">
				{columns.map(({ state, tasks: list }) => (
					<Column
						key={state}
						state={state}
						shown={state === visible}
						tasks={list}
						byId={byId}
						at={at === null ? null : (byId.get(at) ?? null)}
						onPoint={setAt}
						project={project}
						dragged={dragged}
						onDrag={setDragged}
						onMove={move}
						adding={state === "ready" && adding}
						onAdding={setAdding}
					/>
				))}
			</div>
			<AddProject open={dialog === "project"} onClose={() => setDialog(null)} />
			<ProjectSettings open={dialog === "settings"} onClose={() => setDialog(null)} project={project} />
			<Split open={dialog === "split"} onClose={() => setDialog(null)} project={project} />
			{dialog === "repeats" && <Repeats project={project} onClose={() => setDialog(null)} />}
			<FirstStart
				agents={typeof dialog === "object" && dialog ? dialog.start : null}
				project={project}
				ready={project.counts.ready}
				onClose={() => setDialog(null)}
				onStart={(agents) => {
					setDialog(null);
					void change({ agents });
				}}
			/>
		</main>
	);
}
