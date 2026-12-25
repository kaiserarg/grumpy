import { cn } from "cn";
import { ChevronRightIcon, EllipsisIcon, PanelRightIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import type { Task as Card, Project, TaskDetail } from "../../shared/board.ts";
import { Bar, Button, Dialog, IconButton, Lamp, Loading, Menu, Page, Problem, Tabs } from "../ui/index.tsx";
import { useModels } from "./models/data.ts";
import { Checks } from "./task/Checks.tsx";
import { Changes, inWords, type Remark } from "./task/Diff.tsx";
import { act, remove, stop, useProject, useTask, write } from "./task/data.ts";
import { lampOf } from "./task/line.ts";
import { Judge, Needs } from "./task/Needs.tsx";
import { Side } from "./task/Side.tsx";
import { Transcript } from "./task/Transcript.tsx";

type View = "run" | "changes" | "checks";
const views: View[] = ["run", "changes", "checks"];

export default function Task() {
	const { project = "", number = "" } = useParams();
	// Another task is another page: nothing half-written here belongs there.
	return <Loaded key={`${project}/${number}`} project={project} number={number} />;
}

function Loaded(props: { project: string; number: string }) {
	const detail = useTask(props.project, props.number);
	const project = useProject(props.project);
	const error = detail.error ?? project.error;
	if (detail.data && project.data)
		return (
			<Whole
				detail={detail.data}
				project={project.data.project}
				tasks={project.data.tasks}
				again={detail.dataUpdatedAt}
			/>
		);
	return (
		<Page title={`Task ${props.number}`}>
			{error ? (
				<>
					<Problem
						error={error}
						retry={() => {
							void detail.refetch();
							void project.refetch();
						}}
					/>
					<p>
						<Link to="/board" className="underline underline-offset-3">
							Back to the board
						</Link>
					</p>
				</>
			) : (
				<Loading>Reading the task…</Loading>
			)}
		</Page>
	);
}

const detailsKey = "roundhouse.task-details";

function Whole(props: { detail: TaskDetail; project: Project; tasks: Card[]; again: number }) {
	const { detail, project, tasks } = props;
	const { task, runs, landings } = detail;
	const models = useModels();
	const label = (id: string) =>
		id === "auto" ? "Auto" : (models.data?.models.find((model) => model.id === id)?.label ?? id);
	const [search, setSearch] = useSearchParams();
	const reviewing = task.state === "review" && task.landing?.state === "passed";
	// What someone most likely came for, unless the address says.
	const [first] = useState<View>(reviewing || task.state === "landed" ? "changes" : "run");
	const asked = search.get("view") as View;
	const view = views.includes(asked) ? asked : first;
	const [remarks, setRemarks] = useRemarks(task);
	const [details, setDetails] = useState(() => localStorage.getItem(detailsKey) !== "0");
	const waitsFor = tasks
		.filter((one) => task.waitsFor.includes(one.id))
		.map((one) => `#${one.number}`)
		.join(", ");
	const [lamp, said] = lampOf(task, waitsFor);

	const remark = async (one: Remark) => {
		// An agent at work hears it now. In a review, remarks go back together, with the work.
		if (task.run) await act(write(task.id, inWords([one])), `Sent to ${task.run.agent}.`);
		else setRemarks([...remarks, one]);
	};
	const failed = task.landing?.state === "failed";
	return (
		<main className="@container flex h-full flex-col">
			<title>{`${task.title} · Roundhouse`}</title>
			<Bar
				trail={
					<Breadcrumb className="flex min-w-0 shrink-0 items-center gap-1.5 text-muted-foreground">
						<Link to={`/board/${project.id}`} className="max-w-48 truncate hover:text-foreground">
							{project.name}
						</Link>
						<ChevronRightIcon className="size-3.5 shrink-0" aria-hidden />
					</Breadcrumb>
				}
				title={
					<>
						<span className="mr-1 font-normal text-muted-foreground">#{task.number}</span> {task.title}
					</>
				}
				tools={
					<>
						<More task={task} project={project} />
						<IconButton
							label={details ? "Hide the details" : "Show the details"}
							className="@max-4xl:hidden"
							onPress={() => {
								localStorage.setItem(detailsKey, details ? "0" : "1");
								setDetails(!details);
							}}
						>
							<PanelRightIcon />
						</IconButton>
						{task.run && (
							<Button onPress={() => act(stop(task.id), "Stopped. Its work so far is kept.")}>
								Stop {task.run.agent}
							</Button>
						)}
						{reviewing && <Judge task={task} remarks={remarks} onSent={() => setRemarks([])} />}
					</>
				}
			>
				{/* What waits for a person says so itself, right under this. */}
				{!(task.approvals || task.stuck || reviewing) && (
					<Lamp state={lamp} className="shrink-0 md:ml-2">
						{said}
					</Lamp>
				)}
			</Bar>
			{/* With room for two regions each scrolls by itself. Without, everything is one long page. */}
			<div className="relative flex min-h-0 flex-1 flex-col @max-4xl:block @max-4xl:overflow-y-auto">
				<Needs
					task={task}
					summary={runs.find((run) => run.result === "done")?.note}
					remarks={remarks.length}
				/>
				<div
					className={cn(
						"grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)]",
						details && "@4xl:grid-cols-[minmax(0,1fr)_20rem]",
					)}
				>
					<Tabs
						label="The work"
						value={view}
						onChange={(to) => setSearch({ view: to }, { replace: true })}
						listClassName="shrink-0 px-4"
						tabs={[
							{
								id: "run",
								label: "What it did",
								panel: <Transcript task={task} runs={runs} again={props.again} label={label} />,
							},
							{
								id: "changes",
								label: "Changes",
								panel: (
									<Changes
										task={task}
										target={project.target}
										remarks={remarks}
										onRemark={task.run || task.state === "review" ? remark : undefined}
									/>
								),
							},
							{
								id: "checks",
								label: failed ? <Lamp state="halt">Checks</Lamp> : "Checks",
								panel: <Checks landings={landings} project={project} />,
							},
						]}
					/>
					<Side
						className={cn(!details && "@4xl:hidden")}
						detail={detail}
						project={project}
						tasks={tasks}
						models={models.data?.models ?? []}
						label={label}
					/>
				</div>
			</div>
		</main>
	);
}

/** Remarks of a review that wasn't sent yet. They outlive a reload, but not the browser tab. */
function useRemarks(task: Card) {
	const key = `remarks:${task.id}`;
	const [remarks, setRemarks] = useState<Remark[]>(() => {
		try {
			return JSON.parse(sessionStorage.getItem(key) ?? "[]") as Remark[];
		} catch {
			return [];
		}
	});
	useEffect(() => {
		if (remarks.length) sessionStorage.setItem(key, JSON.stringify(remarks));
		else sessionStorage.removeItem(key);
	}, [key, remarks]);
	return [remarks, setRemarks] as const;
}

function More({ task, project }: { task: Card; project: Project }) {
	const navigate = useNavigate();
	const [sure, setSure] = useState(false);
	const [busy, setBusy] = useState(false);
	const drop = async () => {
		setBusy(true);
		const gone = await act(
			remove(task.id).then(({ kept }) => {
				if (kept) throw new Error(`Deleted. Its work is still on the branch ${kept}.`);
			}),
		);
		if (gone) void navigate(`/board/${project.id}`);
		else setSure(false);
		setBusy(false);
	};
	return (
		<>
			<Menu
				button={
					<IconButton label="More">
						<EllipsisIcon />
					</IconButton>
				}
				items={[{ id: "delete", label: "Delete task", danger: true, onAction: () => setSure(true) }]}
			/>
			<Dialog
				open={sure}
				onClose={() => setSure(false)}
				title={`Delete #${task.number}?`}
				actions={
					<>
						<Button onPress={() => setSure(false)}>Keep it</Button>
						<Button look="danger" onPress={drop} isDisabled={busy}>
							Delete task
						</Button>
					</>
				}
			>
				<p>
					{task.run ? `${task.run.agent} stops. ` : ""}
					{task.state === "landed"
						? "What landed stays. Only the task and what its agents did go away."
						: "The task and what its agents did go away. Work that landed nowhere stays on its branch."}
				</p>
			</Dialog>
		</>
	);
}
