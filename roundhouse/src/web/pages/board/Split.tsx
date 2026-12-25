import { XIcon } from "lucide-react";
import { useState } from "react";
import type { Project, Proposed } from "../../../shared/board.ts";
import { api, queries, read } from "../../lib/data.ts";
import { Button, Dialog, Field, IconButton, Lamp, Problem, say } from "../../ui/index.tsx";

type Row = Proposed & { key: number };
let keys = 0;

/** A goal in, a list of tasks out, and nothing on the board before a person has gone through it. */
export function Split({ open, onClose, project }: { open: boolean; onClose: () => void; project: Project }) {
	const [goal, setGoal] = useState("");
	const [rows, setRows] = useState<Row[] | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>(null);
	const run = async (work: () => Promise<void>) => {
		setBusy(true);
		setError(null);
		try {
			await work();
		} catch (problem) {
			setError(problem);
		}
		setBusy(false);
	};
	const param = { project: project.id };
	const propose = () =>
		run(async () => {
			const { tasks } = await read(
				api.board.projects[":project"].split.$post({ param, json: { goal: goal.trim() } }),
			);
			setRows(tasks.map((task) => ({ ...task, key: keys++ })));
		});
	const add = (state: "idea" | "ready") =>
		run(async () => {
			const tasks = rows!.map(({ key: _, ...task }) => ({ ...task, title: task.title.trim() }));
			await read(api.board.projects[":project"].tasks.list.$post({ param, json: { state, tasks } }));
			void queries.invalidateQueries({ queryKey: ["board"] });
			say(tasks.length === 1 ? "1 task added." : `${tasks.length} tasks added.`);
			setRows(null);
			setGoal("");
			onClose();
		});
	const edit = (at: number, change: Partial<Proposed>) =>
		setRows(rows!.map((row, index) => (index === at ? { ...row, ...change } : row)));
	const remove = (at: number) =>
		setRows(
			rows!
				.filter((_, index) => index !== at)
				// What came after it moves up one, and nothing waits for it any more.
				.map((row) => ({
					...row,
					needs: row.needs.filter((need) => need !== at).map((need) => (need > at ? need - 1 : need)),
				})),
		);
	const blank = rows?.some((row) => !row.title.trim());
	return (
		<Dialog
			open={open}
			onClose={onClose}
			title={rows ? "Tasks for this goal" : "Split a goal into tasks"}
			wide={!!rows}
			actions={
				rows ? (
					<>
						<Button look="bare" onPress={() => setRows(null)} isDisabled={busy}>
							Change the goal
						</Button>
						<Button onPress={() => void add("idea")} isDisabled={busy || blank || !rows.length}>
							Add to Ideas
						</Button>
						<Button look="main" onPress={() => void add("ready")} isDisabled={busy || blank || !rows.length}>
							Add to Ready
						</Button>
					</>
				) : (
					<>
						<Button onPress={onClose}>Cancel</Button>
						<Button look="main" onPress={() => void propose()} isDisabled={busy || !goal.trim()}>
							{busy ? "Working it out" : "Propose tasks"}
						</Button>
					</>
				)
			}
		>
			{error !== null && <Problem error={error} />}
			{rows ? (
				<ol className="grid divide-y border-y">
					{rows.map((row, index) => (
						<li key={row.key} className="flex items-start gap-3 py-4">
							<span className="w-5 pt-0.5 text-muted-foreground">{index + 1}</span>
							<div className="grid flex-1 gap-3">
								<Field
									label="Task"
									// The button that was pressed is gone, so the keyboard needs a new place.
									autoFocus={index === 0}
									value={row.title}
									onChange={(title) => edit(index, { title })}
								/>
								<Field
									label="Done when"
									rows={2}
									value={row.doneWhen}
									onChange={(doneWhen) => edit(index, { doneWhen })}
								/>
								{row.needs.length > 0 && (
									<p className="flex items-center gap-2 text-muted-foreground">
										After {row.needs.map((need) => need + 1).join(", ")}
										<Button look="bare" small onPress={() => edit(index, { needs: [] })}>
											Don't wait
										</Button>
									</p>
								)}
							</div>
							<IconButton label={`Remove task ${index + 1}`} onPress={() => remove(index)}>
								<XIcon />
							</IconButton>
						</li>
					))}
					{!rows.length && (
						<p className="py-4 text-muted-foreground">None left. Change the goal to get another list.</p>
					)}
				</ol>
			) : (
				<Field
					isReadOnly={busy}
					label="What do you want to have?"
					rows={5}
					value={goal}
					onChange={setGoal}
					autoFocus
					help={
						busy ? (
							<Lamp state="work">A model is reading the project. A local one can take minutes.</Lamp>
						) : (
							"A model reads the project and proposes tasks. You go through them before they are added."
						)
					}
				/>
			)}
		</Dialog>
	);
}
