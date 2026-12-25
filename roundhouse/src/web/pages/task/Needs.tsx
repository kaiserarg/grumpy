// What waits for a person: a question of an agent, or its finished work.
import { cn } from "cn";
import { type ReactNode, useState } from "react";
import type { Task } from "../../../shared/board.ts";
import { Button, Dialog, Field, Lamp } from "../../ui/index.tsx";
import { inWords, type Remark } from "./Diff.tsx";
import { act, allow, land, resume, sendBack, useApprovals } from "./data.ts";

/** One thing at a time: while it is on its way, its buttons rest. */
function useBusy() {
	const [busy, setBusy] = useState(false);
	const during = async (work: Promise<unknown>, done?: string) => {
		setBusy(true);
		const worked = await act(work, done);
		setBusy(false);
		return worked;
	};
	return [busy, during] as const;
}

const Strip = ({ children, className }: { children: ReactNode; className?: string }) => (
	<section
		aria-label="Waits for you"
		className={cn(
			"grid shrink-0 grid-cols-[minmax(0,1fr)] gap-3 border-attention/40 border-b bg-attention/8 px-4 py-3",
			className,
		)}
	>
		{children}
	</section>
);
const Title = ({ children }: { children: ReactNode }) => (
	<h2 className="font-semibold">
		<Lamp state="look">{children}</Lamp>
	</h2>
);
/** As wide as the words of the title above it, which stand after its lamp. */
const inset = "pl-5 @max-lg:pl-0";
const words = "wrap-anywhere max-h-40 max-w-[100ch] overflow-y-auto whitespace-pre-line";

/** The one thing that waits for a person, if anything does. */
export function Needs({
	task,
	summary,
	remarks,
}: {
	task: Task;
	/** What the agent says it did. */
	summary?: string | null;
	remarks: number;
}) {
	const approvals = useApprovals();
	const [note, setNote] = useState("");
	const [busy, during] = useBusy();
	const asks = approvals.data?.waiting.filter((one) => one.task === task.id) ?? [];

	if (asks.length)
		return (
			<Strip className="@4xl:max-h-1/2 @4xl:overflow-y-auto">
				{asks.map((ask) => (
					<div key={ask.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
						<Title>{task.run?.agent ?? "The agent"} wants to run a command</Title>
						<div className="flex flex-wrap gap-2 @max-lg:order-last">
							<Button isDisabled={busy} onPress={() => during(allow(ask.id, "no"))}>
								Don't run it
							</Button>
							<Button isDisabled={busy} onPress={() => during(allow(ask.id, "always"))}>
								Always allow here
							</Button>
							<Button look="main" isDisabled={busy} onPress={() => during(allow(ask.id, "yes"))}>
								Allow once
							</Button>
						</div>
						<div className={cn("grid w-full grid-cols-[minmax(0,1fr)] gap-2", inset)}>
							<pre
								className="wrap-anywhere max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border bg-background px-3 py-2 text-[0.8125rem]"
								// biome-ignore lint/a11y/noNoninteractiveTabindex: it may scroll, so the keyboard has to reach it
								tabIndex={0}
							>
								{ask.command}
							</pre>
							<p className="max-w-[100ch]">
								{approvals.data?.sandbox.kind === "none" &&
									"There is no sandbox on this machine, so the command could reach all your files. "}
								{ask.why}
							</p>
						</div>
					</div>
				))}
			</Strip>
		);
	if (task.stuck)
		return (
			<Strip className="gap-2">
				<Title>It can't go on without you</Title>
				<div className={cn("grid gap-3", inset)}>
					<p className={words}>{task.stuck}</p>
					<form
						className="flex max-w-[100ch] items-end gap-2 @max-lg:flex-col"
						onSubmit={async (event) => {
							event.preventDefault();
							if (await during(resume(task.id, note))) setNote("");
						}}
					>
						<Field
							label="Your answer"
							rows={1}
							value={note}
							onChange={setNote}
							className="[&_textarea]:max-h-48 [&_textarea]:resize-none [&_textarea]:bg-background"
						/>
						<Button look="main" type="submit" isDisabled={busy} className="h-10">
							{note.trim() ? "Answer and go on" : "Try again"}
						</Button>
					</form>
				</div>
			</Strip>
		);
	if (task.state !== "review" || task.landing?.state !== "passed") return null;
	return (
		<Strip className="gap-1">
			<Title>Ready for your review</Title>
			<div className={cn("grid gap-1", inset)}>
				{summary && <p className={words}>{summary}</p>}
				<p className="text-muted-foreground">
					{remarks
						? `${commentsOf(remarks)} to send back with the work.`
						: "Nothing lands until you say so. Click a line's number under Changes to comment on it."}
				</p>
			</div>
		</Strip>
	);
}

const commentsOf = (n: number) => (n === 1 ? "1 comment" : `${n} comments`);

/** Finished work: land it, or send it back. */
export function Judge({ task, remarks, onSent }: { task: Task; remarks: Remark[]; onSent: () => void }) {
	const [note, setNote] = useState("");
	const [back, setBack] = useState(false);
	const [busy, during] = useBusy();
	return (
		<>
			<Button isDisabled={busy} onPress={() => setBack(true)}>
				{remarks.length ? `Send back with ${commentsOf(remarks.length)}` : "Send back"}
			</Button>
			<Button look="main" isDisabled={busy} onPress={() => during(land(task.id), "In line to land.")}>
				Land it
			</Button>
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
					<ul
						className="grid max-h-64 divide-y overflow-auto border-y"
						// biome-ignore lint/a11y/noNoninteractiveTabindex: it may scroll, so the keyboard has to reach it
						tabIndex={0}
						aria-label="Comments that go with it"
					>
						{remarks.map((one) => (
							<li key={`${one.path}:${one.line}:${one.text}`} className="wrap-anywhere grid gap-0.5 py-2">
								<span className="font-mono text-muted-foreground text-xs">
									{one.path}
									{one.line !== null && `:${one.line}`}
								</span>
								<p className="whitespace-pre-wrap">{one.text}</p>
							</li>
						))}
					</ul>
				)}
			</Dialog>
		</>
	);
}
