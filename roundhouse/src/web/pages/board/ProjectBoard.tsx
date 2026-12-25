import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { type Project, type StepRow, stateNames, type Task, TaskState } from "../../../shared/board.ts";
import type { LiveEvent } from "../../../shared/live.ts";
import { api, queries, read, useEvents, useLive } from "../../lib/data.ts";
import { Button, Choice, Lamp, Page, Problem, Select, Stepper, say } from "../../ui/index.tsx";
import { lastProject } from "../Board.tsx";
import { AddProject } from "./AddProject.tsx";
import { Column } from "./Column.tsx";
import { FirstStart } from "./FirstStart.tsx";
import { byRank, needsPerson, placed } from "./order.ts";
import { Split } from "./Split.tsx";

type Data = { project: Project; tasks: Task[] };
const states = TaskState.options;
const failed = (error: unknown) => say(error instanceof Error ? error.message : String(error));

export function ProjectBoard() {
	const id = useParams().project!;
	const navigate = useNavigate();
	const key = useMemo(() => ["board", id], [id]);
	const board = useLive(["board"], ["projects", "tasks", "approvals"], () => read(api.board.$get()));
	const here = useLive<Data>(key, ["projects", "tasks", "landings", "approvals"], () =>
		read(api.board.projects[":project"].$get({ param: { project: id } })),
	);
	const [dialog, setDialog] = useState<"project" | "split" | { start: number } | null>(null);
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
				const last = step.type === "tool" ? step.title : step.type === "note" ? step.text : null;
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

	const waiting = tasks.filter(needsPerson).length;
	const visible = shown ?? (project.counts.review ? "review" : project.counts.working ? "working" : "ready");
	return (
		<main className="board">
			<title>{`${project.name} · Board · Roundhouse`}</title>
			<header>
				<h1>Board</h1>
				<Select
					label="Project"
					hideLabel
					value={project.id}
					options={[
						...(board.data?.projects ?? [project]).map((one) => ({
							id: one.id,
							label: one.name,
							note: one.needsYou ? `${one.needsYou} waiting for you` : one.path,
						})),
						{ id: "+", label: "Add a project" },
					]}
					onChange={(to) => (to === "+" ? setDialog("project") : navigate(`/board/${to}`))}
				/>
				<div className="tools">
					<Stepper label="Agents at work" value={project.agents} min={0} max={8} onChange={setAgents} />
					<Button onPress={() => setDialog("split")}>Split a goal</Button>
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
			</header>
			{(waiting > 0 || project.idle || project.note) && (
				<ul className="board-notes">
					{waiting > 0 && (
						<li>
							<Lamp state="look">{waiting === 1 ? "1 task needs you" : `${waiting} tasks need you`}</Lamp>
						</li>
					)}
					{project.agents > 0 && project.idle && <li>No agent is starting: {project.idle}</li>}
					{project.note && <li>{project.note}</li>}
				</ul>
			)}
			<div className="board-switch">
				<Choice
					label="Column"
					value={visible}
					onChange={setShown}
					options={columns.map(({ state, tasks }) => ({
						id: state,
						label: `${stateNames[state]} ${tasks.length}`,
					}))}
				/>
			</div>
			<div className="board-columns" data-shown={visible}>
				{columns.map(({ state, tasks: list }) => (
					<Column
						key={state}
						state={state}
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
			<Split open={dialog === "split"} onClose={() => setDialog(null)} project={project} />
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
