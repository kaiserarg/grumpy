import type { Landing, Project } from "../../../shared/board.ts";
import { api, read, useLive } from "../../lib/data.ts";
import { Button, Lamp, type State, say } from "../../ui/index.tsx";

export const tryAgain = (project: string) =>
	read(api.board.projects[":project"].check.$post({ param: { project } })).catch((error) =>
		say(error instanceof Error ? error.message : String(error)),
	);

/** What came of running the project's commands on its target before anyone changed it. */
export function verdict(project: Pick<Project, "target">, trial: Landing): { state: State; words: string } {
	const { target } = project;
	if (trial.state === "waiting") return { state: "idle", words: `Will be tried on ${target}` };
	if (trial.state === "checking") return { state: "work", words: `Being tried on ${target}` };
	if (trial.state === "passed" || trial.state === "landed")
		return { state: "go", words: `These pass on ${target}` };
	if (trial.reason === "setup") return { state: "halt", words: `Setup fails on ${target} as it is` };
	if (trial.reason === "time") return { state: "halt", words: `The checks ran out of time on ${target}` };
	return { state: "halt", words: `The checks fail on ${target} as it is, before any agent's work` };
}

export function Trial({ project, edited }: { project: Project; edited: boolean }) {
	const { trial } = project;
	const going = trial?.state === "waiting" || trial?.state === "checking";
	if (edited)
		return (
			<p className="col-span-full text-muted-foreground">Save to try the new commands on {project.target}.</p>
		);
	if (!project.checks.trim() && !project.setup.trim()) return null;
	const found = trial && verdict(project, trial);
	return (
		<div className="col-span-full grid grid-cols-[minmax(0,1fr)] gap-2">
			<div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
				{found ? <Lamp state={found.state}>{found.words}</Lamp> : <Lamp state="idle">Not tried yet</Lamp>}
				<Button small onPress={() => void tryAgain(project.id)} isDisabled={going}>
					{trial ? "Try again" : `Try on ${project.target}`}
				</Button>
			</div>
			{trial?.state === "failed" && project.mend !== null && (
				<p className="text-muted-foreground">
					Task {project.mend} is to fix this. The other tasks wait for it.
				</p>
			)}
			{trial?.state === "failed" && project.mend === null && (
				<p className="text-muted-foreground">
					Until this passes, every agent's work will come back. Commands can't see your home folder, and have
					no network unless you allow it.
				</p>
			)}
			{trial && trial.state !== "waiting" && <Output key={trial.id} trial={trial} />}
		</div>
	);
}

function Output({ trial }: { trial: Landing }) {
	const got = useLive(["landing", trial.id, trial.state], ["landings"], () =>
		read(api.board.landings[":id"].$get({ param: { id: String(trial.id) } })),
	);
	if (!got.data?.output) return null;
	return (
		<details open={trial.state === "failed"}>
			<summary>Output</summary>
			{/* The end is where it says what went wrong. */}
			<pre
				className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg border bg-muted/50 p-3 text-xs/relaxed"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to reach it
				tabIndex={0}
				ref={(node) => {
					if (node) node.scrollTop = node.scrollHeight;
				}}
			>
				{got.data.output.slice(-20_000)}
			</pre>
		</details>
	);
}
