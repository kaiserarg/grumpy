import { ArrowDown } from "@phosphor-icons/react";
import { memo, type ReactNode, useState } from "react";
import type { Run, Task } from "../../../shared/board.ts";
import { Markdown, onProseClick, wraps } from "../../chat/Markdown.tsx";
import { ago, count, duration } from "../../lib/words.ts";
import { Button, Empty, Field, Lamp, Problem, Select } from "../../ui/index.tsx";
import { Patch } from "./Diff.tsx";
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
			{/* biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to reach it */}
			<pre className="out" tabIndex={0}>
				{(cut ? text.slice(-longest) : text).trimEnd() || "No output."}
			</pre>
		</>
	);
}

function OneTool({ tool, going, writing }: { tool: Tool; going: boolean; writing?: string }) {
	const running = tool.ok === null && going;
	const waiting = useApprovals().data?.waiting ?? [];
	const held = running && tool.asked && waiting.some((one) => one.command.startsWith(tool.title));
	const took = tool.endedAt ? new Date(tool.endedAt).getTime() - new Date(tool.at).getTime() : 0;
	const failed = tool.ok === false;
	const output = tool.output ?? writing ?? null;
	const head = (
		<>
			<span className={`title ${tool.kind === "command" ? "mono" : ""}`}>{tool.title}</span>
			{held ? (
				<Lamp state="look">Waits for your yes</Lamp>
			) : running ? (
				<Lamp state="work">Running</Lamp>
			) : failed ? (
				<Lamp state="halt">{tool.code ? `Failed (${tool.code})` : "Failed"}</Lamp>
			) : tool.ok === null ? (
				<span className="quiet">Cut off</span>
			) : (
				took >= 1000 && !tool.asked && <span className="quiet dense">{duration(took)}</span>
			)}
		</>
	);
	return (
		<div className="tool">
			{output === null ? (
				<div className="head">{head}</div>
			) : (
				<details open={failed || running || undefined}>
					<summary className="head">{head}</summary>
					<Output text={output} />
				</details>
			)}
			{tool.edits.map((edit) => (
				<Edit key={edit.path + edit.diff.length} {...edit} />
			))}
		</div>
	);
}

function Edit({ path, diff }: { path: string; diff: string }) {
	const lines = diff.split("\n").filter((line) => /^[+-](?![+-]{2} )/.test(line)).length;
	return (
		<details className="edit" open={lines <= 24 || undefined}>
			<summary className="head">
				<span className="mono">{path}</span>
				<span className="quiet dense">{lines === 1 ? "1 line" : `${count(lines)} lines`}</span>
			</summary>
			<Patch patch={diff} />
		</details>
	);
}

const Said = ({ text, whole }: { text: string; whole: boolean }) => (
	<div className="said">
		<Markdown text={text} whole={whole} />
	</div>
);

type OneProps = { item: Item; going: boolean; writing?: string; label: (model: string) => string };
const One = memo(
	function One({ item, going, writing, label }: OneProps): ReactNode {
		switch (item.type) {
			case "said":
				return <Said text={item.text} whole />;
			case "thinking":
				return (
					<details className="thinking">
						<summary>Thought about it</summary>
						<p>{item.text}</p>
					</details>
				);
			case "tool":
				return <OneTool tool={item} going={going} writing={writing} />;
			case "looked":
				return (
					<details className="tool looked">
						<summary className="head">
							<span className="title">Looked at {item.tools.length} things</span>
						</summary>
						{item.tools.map((tool) => (
							<OneTool key={tool.id} tool={tool} going={going} />
						))}
					</details>
				);
			case "edit":
				return <Edit path={item.path} diff={item.diff} />;
			case "message":
				return (
					<div className="message">
						<strong>{item.from === "person" ? "You" : item.from}</strong>
						<p>{item.text}</p>
					</div>
				);
			case "model":
				return (
					<p className="note">
						{label(item.model)}
						{item.why && `. ${item.why}`}
					</p>
				);
			case "asked":
				return (
					<p className="note">
						Asked to run <code>{item.command}</code>
					</p>
				);
			case "note":
				return <p className="note">{item.text}</p>;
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
			<div className="task-run">
				<Empty>
					{task.state === "idea"
						? "This is an idea. Move it to Ready, and an agent takes it when one is free."
						: "No agent has taken this yet. What it says and does shows up here."}
				</Empty>
				<Write task={task} />
			</div>
		);
	}
	const hidden = Math.max(0, items.length - shown);
	return (
		<div className="task-run">
			{runs.length > 1 && (
				<div className="tries">
					<Select
						label="Try"
						hideLabel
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
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: only for the buttons inside code, which the keyboard clicks as well */}
			<div
				className={`pane ${wraps() ? "wrap" : ""}`}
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
						onPress={() => {
							stick.current = false;
							setShown(shown + page * 4);
						}}
					>
						Show {count(Math.min(hidden, page * 4))} earlier steps of {count(hidden)}
					</Button>
				)}
				{state instanceof Error && <Problem error={state} />}
				{items.slice(hidden).map((item) => (
					<One
						key={item.key}
						item={item}
						going={going}
						label={label}
						writing={item.type === "tool" ? writing[item.id] : undefined}
					/>
				))}
				{writing.thinking && <p className="thinking now">{writing.thinking.slice(-600)}</p>}
				{writing.said && <Said text={writing.said} whole={false} />}
				{state === "ready" && going && !items.length && <p className="note">Getting ready</p>}
				{!going && run.result && (
					<div className="end">
						<Lamp state={ended[run.result][0]}>{ended[run.result][1]}</Lamp>
						{run.note && <Said text={run.note} whole />}
					</div>
				)}
			</div>
			{away && going && (
				<Button
					small
					className="latest"
					onPress={() => {
						stick.current = true;
						setAway(false);
						if (pane.current) pane.current.scrollTop = pane.current.scrollHeight;
					}}
				>
					<ArrowDown size={14} aria-hidden /> Latest
				</Button>
			)}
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
			className="compose"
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
				rows={2}
				value={text}
				onChange={setText}
				placeholder={task.run ? "It reads this before its next step" : "It reads this first"}
			/>
			<Button type="submit" isDisabled={!text.trim() || busy}>
				Send
			</Button>
		</form>
	);
}
