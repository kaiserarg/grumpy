import { cn } from "cn";
import { EllipsisIcon, GripVerticalIcon } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DropIndicator, GridList, GridListItem, isTextDropItem, useDragAndDrop } from "react-aria-components";
import { useNavigate } from "react-router";
import { Button as ShadButton } from "@/components/ui/button";
import type { Project, Task, TaskState } from "../../../shared/board.ts";
import { stateNames, whyNot } from "../../../shared/task.ts";
import { api, read } from "../../lib/data.ts";
import { ago, duration, moneyOf } from "../../lib/words.ts";
import { Button, IconButton, Lamp, Menu, say } from "../../ui/index.tsx";
import { beforeOf } from "./order.ts";
import { QuickAdd } from "./QuickAdd.tsx";

const kind = "application/x-roundhouse-task";
const landedShown = 30;

const empty: Record<TaskState, string> = {
	idea: "Things you may want later. Agents leave them alone.",
	ready: "Agents take tasks from the top of this column.",
	working: "Nobody is working.",
	review: "Finished work waits here for you.",
	landed: "Nothing has landed yet.",
};

type Props = {
	state: TaskState;
	/** On a narrow screen there is room for one. */
	shown: boolean;
	tasks: Task[];
	byId: Map<number, Task>;
	at: Task | null;
	onPoint: (id: number | null) => void;
	project: Project;
	dragged: Task | null;
	onDrag: (task: Task | null) => void;
	onMove: (task: Task, state: TaskState, before?: number | null) => void;
	adding: boolean;
	onAdding: (adding: boolean) => void;
};

export function Column(props: Props) {
	const { state, shown, byId, at, dragged, onMove } = props;
	const [all, setAll] = useState(false);
	const tasks = state === "landed" && !all ? props.tasks.slice(0, landedShown) : props.tasks;
	const no = dragged && whyNot(dragged, state);
	const wrap = useRef<HTMLDivElement>(null);
	useSettle(wrap, tasks);

	const { dragAndDropHooks } = useDragAndDrop({
		getItems: (keys) =>
			[...keys].map((id) => ({ [kind]: String(id), "text/plain": byId.get(Number(id))?.title ?? "" })),
		acceptedDragTypes: [kind],
		getDropOperation: () => (no ? "cancel" : "move"),
		onDragStart: ({ keys }) => props.onDrag(byId.get(Number([...keys][0])) ?? null),
		onDragEnd: () => props.onDrag(null),
		onReorder: ({ keys, target }) => {
			const task = byId.get(Number([...keys][0]));
			// Landed is history: its order is when things landed.
			if (task && state !== "landed")
				onMove(task, state, beforeOf(tasks, { ...target, key: Number(target.key) }, task.id));
		},
		onInsert: async ({ items, target }) => {
			const task = await taskOf(items[0]);
			if (task) onMove(task, state, beforeOf(tasks, { ...target, key: Number(target.key) }, task.id));
		},
		onRootDrop: async ({ items }) => {
			const task = await taskOf(items[0]);
			if (task) onMove(task, state, null);
		},
		renderDropIndicator: (target) => (
			<DropIndicator
				target={target}
				className="board-drop -my-1.25 h-0.5 rounded-full outline-none data-drop-target:bg-running"
			/>
		),
	});
	async function taskOf(item: Parameters<typeof isTextDropItem>[0] | undefined) {
		if (!item || !isTextDropItem(item)) return;
		return byId.get(Number(await item.getText(kind)));
	}

	return (
		<section
			data-slot="board-column"
			data-state={state}
			className={cn(
				"flex min-h-0 min-w-0 flex-col rounded-lg bg-muted/60 dark:bg-muted/40 @max-4xl:bg-transparent!",
				!shown && "@max-4xl:hidden",
			)}
			aria-labelledby={`c-${state}`}
		>
			<h2
				id={`c-${state}`}
				className="@max-4xl:sr-only flex items-center gap-2 px-3 pt-2.5 pb-1.5 font-medium"
			>
				{stateNames[state]} <span className="font-normal text-muted-foreground">{props.tasks.length}</span>
			</h2>
			{no && <p className="px-3 pb-2 text-xs/relaxed">{no}</p>}
			{props.adding && <QuickAdd project={props.project.id} onClose={() => props.onAdding(false)} />}
			<div
				className={cn("min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-8 @max-4xl:px-4", no && "opacity-45")}
				ref={wrap}
			>
				<GridList
					aria-label={stateNames[state]}
					items={tasks}
					dependencies={[at, byId]}
					dragAndDropHooks={dragAndDropHooks}
					className="flex min-h-full flex-col gap-2 rounded-md outline-none data-drop-target:bg-running/10 data-focus-visible:ring-2 data-focus-visible:ring-ring"
					renderEmptyState={() => (
						<p className="px-1.5 py-1 text-muted-foreground text-xs/relaxed">{empty[state]}</p>
					)}
				>
					{(task) => <Card task={task} {...props} />}
				</GridList>
				{props.tasks.length > tasks.length && (
					<Button look="bare" small className="mt-2" onPress={() => setAll(true)}>
						Show all {props.tasks.length}
					</Button>
				)}
			</div>
		</section>
	);
}

/** Cards that changed place slide there, so that a board that moves by itself can be followed. */
function useSettle(wrap: React.RefObject<HTMLDivElement | null>, tasks: Task[]) {
	const before = useRef<Map<string, number> | null>(null);
	useLayoutEffect(() => {
		const now = new Map<string, number>();
		const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
		for (const row of wrap.current?.querySelectorAll<HTMLElement>("[data-task]") ?? []) {
			const id = row.dataset.task!;
			const top = row.offsetTop;
			now.set(id, top);
			if (!before.current || calm) continue;
			const was = before.current.get(id);
			const options = { duration: 180, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" };
			if (was === undefined) row.animate([{ opacity: 0 }, { opacity: 1 }], options);
			else if (was !== top) row.animate([{ translate: `0 ${was - top}px` }, { translate: "0 0" }], options);
		}
		before.current = now;
	}, [tasks]);
}

/** Now, again every 30 seconds. */
function useNow(on: boolean) {
	const [now, setNow] = useState(Date.now());
	useEffect(() => {
		if (!on) return;
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, [on]);
	return now;
}

const act = (work: Promise<unknown>) =>
	work.catch((error) => say(error instanceof Error ? error.message : String(error)));

function Card({ task, state, byId, at, onPoint, project, onMove }: Props & { task: Task }) {
	const navigate = useNavigate();
	const tie =
		!at || at.id === task.id
			? null
			: at.needs.includes(task.id)
				? `${at.number} needs this`
				: task.needs.includes(at.id)
					? `Needs ${at.number}`
					: null;
	const page = `/board/${project.id}/${task.number}`;
	const param = { id: String(task.id) };
	const to = (id: TaskState) => {
		const why = whyNot(task, id);
		return {
			id,
			label:
				id === "landed"
					? task.state === "review"
						? "Land it"
						: "Mark as landed"
					: `Move to ${stateNames[id]}`,
			note: why ?? undefined,
			disabled: !!why,
			onAction: () => onMove(task, id),
		};
	};
	return (
		<GridListItem
			id={task.id}
			textValue={`${task.number} ${task.title}`}
			data-slot="board-card"
			className={cn(
				"group/card relative grid cursor-pointer gap-1.5 rounded-lg border bg-card px-3 py-2.5 shadow-xs outline-none transition-[border-color,box-shadow] data-hovered:border-foreground/25 data-focus-visible:ring-2 data-focus-visible:ring-ring data-dragging:opacity-40 pointer-coarse:pr-12",
				waits(task) && "border-attention/50",
				tie && "border-running/60 ring-1 ring-running/60",
				state === "landed" && "bg-transparent shadow-none dark:bg-transparent",
			)}
			href={page}
			data-task={task.id}
			onHoverStart={() => onPoint(task.id)}
			onHoverEnd={() => onPoint(null)}
			// Pointing works by keyboard too.
			onFocus={() => onPoint(task.id)}
			onBlur={() => onPoint(null)}
		>
			<span className="wrap-anywhere leading-snug">
				<span className="mr-1.5 text-muted-foreground">{task.number}</span>
				<span data-slot="title" className={cn(state !== "landed" && "font-medium")}>
					{task.title}
				</span>
			</span>
			<Status task={task} byId={byId} />
			{tie && (
				<span data-slot="tie" className="font-medium text-running text-xs">
					{tie}
				</span>
			)}
			<span className="absolute top-1.5 right-1.5 flex rounded-md bg-card opacity-0 shadow-xs ring-1 ring-border focus-within:opacity-100 has-aria-expanded:opacity-100 group-data-focus-visible/card:opacity-100 group-data-hovered/card:opacity-100 pointer-coarse:bg-transparent pointer-coarse:opacity-100 pointer-coarse:shadow-none pointer-coarse:ring-0">
				<ShadButton slot="drag" variant="ghost" size="icon-xs" className="cursor-grab pointer-coarse:hidden">
					<GripVerticalIcon aria-hidden />
				</ShadButton>
				<Menu
					button={
						<IconButton label={`More for ${task.number}`} small className="size-6">
							<EllipsisIcon />
						</IconButton>
					}
					items={[
						{ id: "open", label: "Open", onAction: () => navigate(page) },
						...(state === "ready" || state === "idea"
							? [
									{
										id: "first",
										label: "Put first",
										onAction: () => onMove(task, state, firstOf(byId, task)),
									},
								]
							: []),
						...(["idea", "ready", "landed"] as const).filter((one) => one !== state).map(to),
						...(state === "working"
							? [
									{
										id: "stop",
										label: "Stop the agent",
										onAction: () => void act(read(api.board.tasks[":id"].stop.$post({ param }))),
									},
								]
							: []),
					]}
				/>
			</span>
		</GridListItem>
	);
}

/** Nothing goes on with it until a person has done something. */
const waits = (task: Task) =>
	!!task.approvals || !!task.stuck || (task.state === "review" && task.landing?.state === "passed");

const firstOf = (byId: Map<number, Task>, task: Task) =>
	[...byId.values()]
		.filter((one) => one.state === task.state && one.id !== task.id)
		.sort((a, b) => a.rank - b.rank || a.id - b.id)[0]?.id ?? null;

const time = (iso: string) =>
	new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** The one or two lines under the title: who, how long, checks, cost. */
function Status({ task, byId }: { task: Task; byId: Map<number, Task> }) {
	const now = useNow(task.state === "working" || task.state === "landed");
	const cost = (task.cost > 0 || task.unpriced) && (
		<span className="shrink-0 text-muted-foreground">{moneyOf(task)}</span>
	);
	const line = (lamp: ReactNode, more?: ReactNode, code?: boolean) => (
		<>
			<span className="flex items-start justify-between gap-2 text-xs/relaxed">
				{lamp ?? <span />}
				{cost}
			</span>
			{more && (
				<span
					className={cn(
						"wrap-anywhere text-muted-foreground text-xs/relaxed",
						code ? "truncate font-mono text-[0.6875rem]" : "line-clamp-2",
					)}
				>
					{more}
				</span>
			)}
		</>
	);
	if (task.approvals) return line(<Lamp state="look">Needs a yes</Lamp>, "It wants to run a command.");
	if (task.stuck) return line(<Lamp state="look">Stuck</Lamp>, task.stuck);
	if (task.state === "landed")
		return line(<span className="text-muted-foreground">{ago(task.updatedAt, now)}</span>);
	if (task.state === "review") {
		const at = task.landing?.state;
		if (at === "checking") return line(<Lamp state="work">Checking</Lamp>);
		if (at === "failed") return line(<Lamp state="halt">Checks failed</Lamp>, task.landing?.note);
		if (at === "passed") return line(<Lamp state="look">Ready for you</Lamp>, task.landing?.note);
		if (at === "stopped") return line(<Lamp state="idle">Checks stopped</Lamp>, task.landing?.note);
		return line(<Lamp state="idle">In line</Lamp>);
	}
	if (task.run && !task.run.endedAt)
		return line(
			<Lamp state="work">
				{task.run.agent}
				{now - Date.parse(task.run.startedAt) >= 60_000 &&
					`, ${duration(now - Date.parse(task.run.startedAt))}`}
			</Lamp>,
			task.run.last,
			true,
		);
	if (task.retryAt && Date.parse(task.retryAt) > now)
		return line(<Lamp state="idle">Again at {time(task.retryAt)}</Lamp>);
	if (task.waitsFor.length) {
		const numbers = task.waitsFor.map((id) => byId.get(id)?.number).filter((one) => one !== undefined);
		return line(<Lamp state="idle">After {numbers.join(", ")}</Lamp>);
	}
	return cost ? line(null) : null;
}
