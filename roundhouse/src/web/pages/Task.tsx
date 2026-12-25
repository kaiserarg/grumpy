import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type { Task as Card, Project, TaskDetail } from "../../shared/board.ts";
import { ago } from "../lib/words.ts";
import { Button, Dialog, Field, Lamp, Loading, Menu, Problem, Tabs } from "../ui/index.tsx";
import { useModels } from "./models/data.ts";
import { Checks } from "./task/Checks.tsx";
import { Changes, inWords, type Remark } from "./task/Diff.tsx";
import {
	act,
	allow,
	land,
	remove,
	resume,
	sendBack,
	stop,
	useApprovals,
	useProject,
	useTask,
	write,
} from "./task/data.ts";
import { lampOf, stops } from "./task/line.ts";
import { Side } from "./task/Side.tsx";
import { Transcript } from "./task/Transcript.tsx";
import "./Task.css";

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
	if (error && !(detail.data && project.data)) {
		return (
			<main className="page">
				<title>Task · Roundhouse</title>
				<h1>Task {props.number}</h1>
				<Problem
					error={error}
					retry={() => {
						void detail.refetch();
						void project.refetch();
					}}
				/>
				<p>
					<Link to="/board">Back to the board</Link>
				</p>
			</main>
		);
	}
	if (!detail.data || !project.data)
		return (
			<main className="page">
				<Loading>Reading the task…</Loading>
			</main>
		);
	return (
		<Page
			detail={detail.data}
			project={project.data.project}
			tasks={project.data.tasks}
			again={detail.dataUpdatedAt}
		/>
	);
}

function Page(props: { detail: TaskDetail; project: Project; tasks: Card[]; again: number }) {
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
		<main className="page task">
			<title>{`${task.title} · Roundhouse`}</title>
			<header>
				<div className="name">
					<p className="path">
						<Link to="/board">Board</Link> / <Link to={`/board/${project.id}`}>{project.name}</Link> / #
						{task.number}
					</p>
					<h1>{task.title}</h1>
					{/* The yellow sign under the line says it better. */}
					{!(task.approvals || task.stuck || reviewing) && (
						<p>
							<Lamp state={lamp}>{said}</Lamp>
						</p>
					)}
				</div>
				<Tools task={task} project={project} />
			</header>
			<Line detail={detail} project={project} />
			<Needs
				task={task}
				summary={runs.findLast((run) => run.result === "done")?.note}
				remarks={remarks}
				onSent={() => setRemarks([])}
			/>
			<div className="body">
				<Tabs
					label="The work"
					value={view}
					onChange={(to) => setSearch({ view: to }, { replace: true })}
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
					detail={detail}
					project={project}
					tasks={tasks}
					models={models.data?.models ?? []}
					label={label}
				/>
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

function Line({ detail, project }: { detail: TaskDetail; project: Project }) {
	const [now, setNow] = useState(Date.now);
	const going = !!detail.task.run;
	useEffect(() => {
		if (!going) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [going]);
	return (
		<ol className="task-line" aria-label="Where it is">
			{stops(detail, project, now).map((stop) => (
				<li key={stop.name} className={stop.state} aria-current={stop.state === "now" ? "step" : undefined}>
					<strong>{stop.name}</strong>
					{stop.words && <span className="words">{stop.words}</span>}
					{stop.at && (
						<time
							className="quiet dense"
							dateTime={stop.at}
							title={new Date(stop.at).toLocaleString("en-US")}
						>
							{ago(stop.at, now)}
						</time>
					)}
				</li>
			))}
		</ol>
	);
}

function Tools({ task, project }: { task: Card; project: Project }) {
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
		<div className="tools">
			{task.run && (
				<Button onPress={() => act(stop(task.id), "Stopped. Its work so far is kept.")}>
					Stop {task.run.agent}
				</Button>
			)}
			<Menu
				button={<Button>More</Button>}
				items={[{ id: "delete", label: "Delete task", onAction: () => setSure(true) }]}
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
		</div>
	);
}

/** The one thing that waits for a person, if anything does. */
function Needs(props: {
	task: Card;
	/** What the agent says it did. */
	summary?: string | null;
	remarks: Remark[];
	onSent: () => void;
}) {
	const { task, summary, remarks, onSent } = props;
	const approvals = useApprovals();
	const [note, setNote] = useState("");
	const [back, setBack] = useState(false);
	const [busy, setBusy] = useState(false);
	const asks = approvals.data?.waiting.filter((one) => one.task === task.id) ?? [];
	const during = async (work: Promise<unknown>, done?: string) => {
		setBusy(true);
		const worked = await act(work, done);
		setBusy(false);
		return worked;
	};

	if (asks.length) {
		return (
			<section className="task-needs" aria-label="Waits for you">
				{asks.map((ask) => (
					<div key={ask.id} className="ask">
						<div className="top">
							<h2>{task.run?.agent ?? "The agent"} wants to run a command</h2>
							<div className="buttons">
								<Button look="main" isDisabled={busy} onPress={() => during(allow(ask.id, "yes"))}>
									Allow once
								</Button>
								<Button isDisabled={busy} onPress={() => during(allow(ask.id, "always"))}>
									Always allow here
								</Button>
								<Button isDisabled={busy} onPress={() => during(allow(ask.id, "no"))}>
									Don't run it
								</Button>
							</div>
						</div>
						<pre>{ask.command}</pre>
						<p>
							{approvals.data?.sandbox.kind === "none" &&
								"There is no sandbox on this machine, so the command could reach all your files. "}
							{ask.why}
						</p>
					</div>
				))}
			</section>
		);
	}
	if (task.stuck) {
		return (
			<section className="task-needs" aria-label="Waits for you">
				<h2>It can't go on without you</h2>
				<p className="text">{task.stuck}</p>
				<Field label="Your answer" rows={2} value={note} onChange={setNote} />
				<div className="buttons">
					<Button
						look="main"
						isDisabled={busy}
						onPress={async () => {
							if (await during(resume(task.id, note))) setNote("");
						}}
					>
						{note.trim() ? "Answer and go on" : "Try again"}
					</Button>
				</div>
			</section>
		);
	}
	if (task.state !== "review" || task.landing?.state !== "passed") return null;
	const comments = remarks.length === 1 ? "1 comment" : `${remarks.length} comments`;
	return (
		<section className="task-needs review" aria-label="Waits for you">
			<div>
				<h2>Ready for your review</h2>
				{summary && <p className="summary">{summary}</p>}
				<p>
					{remarks.length
						? `${comments} to send back with the work.`
						: "Nothing lands until you say so. Click a line's number under Changes to comment on it."}
				</p>
			</div>
			<div className="buttons">
				<Button isDisabled={busy} onPress={() => setBack(true)}>
					{remarks.length ? `Send back with ${comments}` : "Send back"}
				</Button>
				<Button look="main" isDisabled={busy} onPress={() => during(land(task.id), "In line to land.")}>
					Land it
				</Button>
			</div>
			<Dialog
				open={back}
				onClose={() => setBack(false)}
				title="Send back"
				actions={
					<>
						<Button onPress={() => setBack(false)}>Cancel</Button>
						<Button
							look="main"
							isDisabled={busy || !(note.trim() || remarks.length)}
							onPress={async () => {
								const all = [note.trim(), inWords(remarks)].filter(Boolean).join("\n\n");
								if (!(await during(sendBack(task.id, all), "Sent back."))) return;
								setBack(false);
								setNote("");
								onSent();
							}}
						>
							Send back
						</Button>
					</>
				}
			>
				<Field
					label="What should change"
					autoFocus
					help="The next agent reads this first, and goes on from the work as it is."
					rows={5}
					value={note}
					onChange={setNote}
				/>
				{remarks.length > 0 && (
					<ul className="task-remarks">
						{remarks.map((one) => (
							<li key={`${one.path}:${one.line}:${one.text}`}>
								<span className="mono quiet">
									{one.path}
									{one.line !== null && `:${one.line}`}
								</span>
								<p>{one.text}</p>
							</li>
						))}
					</ul>
				)}
			</Dialog>
		</section>
	);
}
