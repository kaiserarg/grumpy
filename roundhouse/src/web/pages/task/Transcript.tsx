import { cn } from "cn";
import { ArrowDownIcon, ChevronRightIcon } from "lucide-react";
import { memo, type ReactNode, useState } from "react";
import type { Run, Task } from "../../../shared/board.ts";
import { Markdown, onProseClick, wraps } from "../../chat/Markdown.tsx";
import { ago, count, duration } from "../../lib/words.ts";
import { Button, Empty, Field, Lamp, Problem, Select } from "../../ui/index.tsx";
import { Counts, Patch } from "./Diff.tsx";
import { act, useApprovals, useEnd, useSteps, write } from "./data.ts";
import type { Item, Tool } from "./steps.ts";

/** Shown at first. The rest is one click away, so that a run of thousands of steps opens at once. */
const page = 250;
const longest = 12_000;

/** Output of a command. The end is what matters, so that is what is kept in sight. */
function Output({ text }: { text: string }) {
	const [all, setAll] = useState(false);
	const cut = !all && text.length > longest;
	return (
		<>
			{cut && (
				<Button small onPress={() => setAll(true)}>
					Show all {count(text.length)} characters
				</Button>
			)}
			<pre
				className="wrap-anywhere max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-[0.78125rem]/[1.55] [font-variant-ligatures:none]"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to reach it
				tabIndex={0}
			>
				{(cut ? text.slice(-longest) : text).trimEnd() || "No output."}
			</pre>
		</>
	);
}

/** Everything starts at the same edge. The arrow of what opens hangs in front of it. */
const edge = "pl-9.5 pr-4";
const row = "flex min-h-7 items-start gap-3 py-1 pr-4 leading-5 pointer-coarse:py-2.5";
const quiet = "shrink-0 text-muted-foreground text-xs/5";

/** One line, that opens to the rest of it. */
function Fold(props: { head: ReactNode; open?: boolean; className?: string; children: ReactNode }) {
	return (
		<details open={props.open || undefined}>
			<summary
				className={cn(
					row,
					"list-none pl-4 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&::-webkit-details-marker]:hidden",
					props.className,
				)}
			>
				<ChevronRightIcon
					className="-mr-1 mt-[3px] size-3.5 shrink-0 text-muted-foreground [details[open]>summary>&]:rotate-90"
					aria-hidden
				/>
				{props.head}
			</summary>
			{props.children}
		</details>
	);
}

/** Lines that came and went, without the headers of a patch. */
const sizeOf = (diffs: string[]) => {
	const lines = diffs.flatMap((diff) => diff.split("\n"));
	return {
		added: lines.filter((line) => /^\+(?!\+\+ )/.test(line)).length,
		removed: lines.filter((line) => /^-(?!-- )/.test(line)).length,
	};
};
const Edited = ({ diff }: { diff: string }) => (
	<div className="overflow-hidden rounded-lg border">
		<Patch patch={diff} />
	</div>
);

function OneTool({ tool, going, writing }: { tool: Tool; going: boolean; writing?: string }) {
	const running = tool.ok === null && going;
	const waiting = useApprovals().data?.waiting ?? [];
	const held = running && tool.asked && waiting.some((one) => one.command.startsWith(tool.title));
	const took = tool.endedAt ? new Date(tool.endedAt).getTime() - new Date(tool.at).getTime() : 0;
	const failed = tool.ok === false;
	const said = tool.output ?? writing ?? null;
	// After an edit that worked, the tool only says that it did.
	const output = tool.kind === "edit" && tool.ok && tool.edits.length ? null : said;
	const head = (
		<>
			<span
				className={cn(
					"min-w-0 flex-1 truncate [details[open]>summary>&]:wrap-anywhere [details[open]>summary>&]:whitespace-pre-wrap",
					tool.kind === "command" && "font-mono text-[0.8125rem]/5",
				)}
			>
				{tool.title}
			</span>
			{tool.edits.length > 0 && <Counts file={sizeOf(tool.edits.map((edit) => edit.diff))} />}
			{held ? (
				<Lamp state="look" className="shrink-0">
					Waits for your yes
				</Lamp>
			) : running ? (
				<Lamp state="work" className="shrink-0">
					Running
				</Lamp>
			) : failed ? (
				<Lamp state="halt" className="shrink-0">
					{tool.code ? `Failed (${tool.code})` : "Failed"}
				</Lamp>
			) : tool.ok === null ? (
				<span className={quiet}>Cut off</span>
			) : (
				took >= 1000 && !tool.asked && <span className={quiet}>{duration(took)}</span>
			)}
		</>
	);
	if (output === null && !tool.edits.length) return <div className={cn(row, "pl-9.5")}>{head}</div>;
	return (
		<Fold head={head} open={failed || running}>
			<div className={cn("grid grid-cols-[minmax(0,1fr)] justify-items-stretch gap-2 pt-0.5 pb-2", edge)}>
				{tool.edits.map((edit) => (
					<div key={edit.path + edit.diff.length} className="grid grid-cols-[minmax(0,1fr)] gap-1">
						{!tool.title.includes(edit.path) && (
							<span className="wrap-anywhere font-mono text-muted-foreground text-xs">{edit.path}</span>
						)}
						<Edited diff={edit.diff} />
					</div>
				))}
				{output !== null && <Output text={output} />}
			</div>
		</Fold>
	);
}

const Edit = ({ path, diff }: { path: string; diff: string }) => (
	<Fold
		head={
			<>
				<span className="min-w-0 flex-1 truncate font-mono text-[0.8125rem]/5">{path}</span>
				<Counts file={sizeOf([diff])} />
			</>
		}
	>
		<div className={cn("pt-0.5 pb-2", edge)}>
			<Edited diff={diff} />
		</div>
	</Fold>
);

const Said = ({ text, whole }: { text: string; whole: boolean }) => (
	<div className={cn("max-w-[86ch] py-1.5 [&_.chat-prose]:text-sm!", edge)}>
		<Markdown text={text} whole={whole} />
	</div>
);

const noteLook = cn("wrap-anywhere py-1 text-muted-foreground", edge);
const thought = cn("wrap-anywhere max-w-[86ch] whitespace-pre-wrap text-muted-foreground", edge);

type OneProps = { item: Item; going: boolean; writing?: string; label: (model: string) => string };
const One = memo(
	function One({ item, going, writing, label }: OneProps): ReactNode {
		switch (item.type) {
			case "said":
				return <Said text={item.text} whole />;
			case "thinking":
				return (
					<Fold head="Thought about it" className="text-muted-foreground">
						<p className={cn(thought, "pt-0.5 pb-2")}>{item.text}</p>
					</Fold>
				);
			case "tool":
				return <OneTool tool={item} going={going} writing={writing} />;
			case "looked":
				return (
					<Fold head={`Looked at ${item.tools.length} things`}>
						<div className="pl-5.5">
							{item.tools.map((tool) => (
								<OneTool key={tool.id} tool={tool} going={going} />
							))}
						</div>
					</Fold>
				);
			case "edit":
				return <Edit path={item.path} diff={item.diff} />;
			case "message":
				return (
					<div className={cn("py-1.5", edge)}>
						<div className="w-fit max-w-[80ch] rounded-lg bg-muted px-3 py-2">
							<strong className="font-medium text-xs">{item.from === "person" ? "You" : item.from}</strong>
							<p className="wrap-anywhere whitespace-pre-wrap">{item.text}</p>
						</div>
					</div>
				);
			case "model":
				return (
					<p className={noteLook}>
						{label(item.model)}
						{item.why && `. ${item.why}`}
					</p>
				);
			case "asked":
				return (
					<p className={noteLook}>
						Asked to run <code>{item.command}</code>
					</p>
				);
			case "note":
				return <p className={noteLook}>{item.text}</p>;
		}
	},
	// Items are made anew each time; one with as many rows as before is the same one.
	(a, b) =>
		a.item.key === b.item.key &&
		a.item.rows === b.item.rows &&
		a.item.type === b.item.type &&
		// The names of models may arrive after the steps do.
		(a.item.type !== "model" || a.label(a.item.model) === b.label(a.item.model)) &&
		a.going === b.going &&
		a.writing === b.writing,
);

const ended = {
	done: ["go", "Finished"],
	stuck: ["look", "Got stuck"],
	failed: ["halt", "Broke"],
	stopped: ["idle", "Stopped"],
	lost: ["halt", "Lost: the hub closed or the agent went silent"],
} as const;

export function Transcript(props: {
	task: Task;
	runs: Run[];
	again: number;
	label: (model: string) => string;
}) {
	const { task, label } = props;
	const runs = [...props.runs].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
	const [chosen, setChosen] = useState<string | null>(null);
	const run = runs.find((one) => one.id === chosen) ?? runs[0];
	const going = !!run && run.endedAt === null;
	const { items, writing, state } = useSteps(run?.id ?? null, props.again);
	const [shown, setShown] = useState(page);
	const { pane, stick, scrolled } = useEnd<HTMLDivElement>();
	const [away, setAway] = useState(false);

	if (!run) {
		return (
			<div className="flex flex-col @4xl:h-full">
				<div className="flex-1 p-4">
					<Empty>
						{task.state === "idea"
							? "This is an idea. Move it to Ready, and an agent takes it when one is free."
							: "No agent has taken this yet. What it says and does shows up here."}
					</Empty>
				</div>
				<Write task={task} />
			</div>
		);
	}
	const hidden = Math.max(0, items.length - shown);
	return (
		<div className="flex flex-col @4xl:h-full">
			{runs.length > 1 && (
				<div className="flex min-h-11 shrink-0 items-center border-b px-4 py-1.5">
					<Select
						label="Try"
						hideLabel
						small
						className="w-auto min-w-0"
						value={run.id}
						onChange={(id) => {
							stick.current = true;
							setShown(page);
							setChosen(id);
						}}
						options={runs.map((one, index) => ({
							id: one.id,
							label: `Try ${runs.length - index}, ${one.agent}`,
							note: `${ago(one.startedAt)}${one.model ? `, ${label(one.model)}` : ""}`,
						}))}
					/>
				</div>
			)}
			<div className="relative min-h-0 flex-1">
				{/* biome-ignore lint/a11y/useKeyWithClickEvents: only for the buttons inside code, which the keyboard clicks as well */}
				<div
					className={cn(
						// A log of its own on a phone too: it can have thousands of lines, and what comes after it must stay near.
						"relative overflow-y-auto overscroll-contain py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @4xl:h-full @max-4xl:max-h-[65dvh]",
						wraps() && "wrap",
					)}
					onClick={onProseClick}
					ref={pane}
					// biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to reach it
					tabIndex={0}
					role="log"
					aria-live="off"
					aria-label="What the agent did"
					onScroll={() => setAway(!scrolled())}
				>
					{hidden > 0 && (
						<Button
							small
							className="mx-4 my-1"
							onPress={() => {
								stick.current = false;
								setShown(shown + page * 4);
							}}
						>
							Show {count(Math.min(hidden, page * 4))} earlier steps of {count(hidden)}
						</Button>
					)}
					{state instanceof Error && (
						<div className="p-4">
							<Problem error={state} />
						</div>
					)}
					{items.slice(hidden).map((item) => (
						<One
							key={item.key}
							item={item}
							going={going}
							label={label}
							writing={item.type === "tool" ? writing[item.id] : undefined}
						/>
					))}
					{writing.thinking && <p className={cn(thought, "py-1")}>{writing.thinking.slice(-600)}</p>}
					{writing.said && <Said text={writing.said} whole={false} />}
					{state === "ready" && going && !items.length && <p className={noteLook}>Getting ready</p>}
					{!going && run.result && (
						<div className="mt-2 border-t pt-2.5">
							<p className="px-4">
								<Lamp state={ended[run.result][0]} className="gap-2 font-medium">
									{ended[run.result][1]}
								</Lamp>
							</p>
							{run.note && <Said text={run.note} whole />}
						</div>
					)}
				</div>
				{away && going && (
					<div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
						<Button
							small
							className="pointer-events-auto shadow-md dark:bg-background"
							onPress={() => {
								stick.current = true;
								setAway(false);
								if (pane.current) pane.current.scrollTop = pane.current.scrollHeight;
							}}
						>
							<ArrowDownIcon aria-hidden /> Latest
						</Button>
					</div>
				)}
			</div>
			<Write task={task} />
		</div>
	);
}

function Write({ task }: { task: Task }) {
	const [text, setText] = useState("");
	const [busy, setBusy] = useState(false);
	if (task.state === "landed") return null;
	const send = async () => {
		if (!text.trim() || busy) return;
		setBusy(true);
		const said = task.run ? undefined : "Kept for the next agent.";
		if (await act(write(task.id, text.trim()), said)) setText("");
		setBusy(false);
	};
	return (
		<form
			className="flex shrink-0 items-end gap-2 border-t px-4 py-3"
			onSubmit={(event) => {
				event.preventDefault();
				void send();
			}}
			onKeyDown={(event) => {
				if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void send();
			}}
		>
			<Field
				label={task.run ? `Write to ${task.run.agent}` : "Write to the next agent"}
				hideLabel
				rows={1}
				className="[&_textarea]:max-h-40 [&_textarea]:resize-none"
				value={text}
				onChange={setText}
				placeholder={
					task.run
						? `Write to ${task.run.agent}. It reads this before its next step.`
						: "Write to the next agent. It reads this first."
				}
			/>
			<Button type="submit" className="h-10" isDisabled={!text.trim() || busy}>
				Send
			</Button>
		</form>
	);
}
