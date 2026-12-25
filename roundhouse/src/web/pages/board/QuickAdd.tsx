import { useState } from "react";
import { api, queries, read } from "../../lib/data.ts";
import { Field, Problem } from "../../ui/index.tsx";

/** Type, Enter, type the next one. Escape when done. */
export function QuickAdd({ project, onClose }: { project: string; onClose: () => void }) {
	const [title, setTitle] = useState("");
	const [added, setAdded] = useState<number | null>(null);
	const [error, setError] = useState<unknown>(null);
	const add = async () => {
		const wanted = title.trim();
		if (!wanted) return onClose();
		setTitle("");
		setError(null);
		try {
			const task = await read(
				api.board.projects[":project"].tasks.$post({ param: { project }, json: { title: wanted } }),
			);
			setAdded(task.number);
			void queries.invalidateQueries({ queryKey: ["board"] });
		} catch (problem) {
			// What was typed isn't lost, unless the next one is being typed already.
			setTitle((now) => now || wanted);
			setError(problem);
		}
	};
	return (
		<form
			className="mx-2 mt-1 mb-1.5 grid gap-1.5 rounded-lg border bg-card p-2 @max-4xl:mx-4"
			onSubmit={(event) => {
				event.preventDefault();
				void add();
			}}
		>
			<Field
				label="New task"
				hideLabel
				placeholder="What should be done?"
				enterKeyHint="done"
				value={title}
				onChange={setTitle}
				maxLength={200}
				autoFocus
				onKeyDown={(event) => event.key === "Escape" && onClose()}
				onBlur={() => !title.trim() && onClose()}
			/>
			<p role="status" className="px-0.5 text-muted-foreground text-xs">
				{added === null
					? "Enter adds it. Open the task to say more."
					: `${added} is added at the end. Type the next one, or press Escape.`}
			</p>
			{error !== null && <Problem error={error} />}
		</form>
	);
}
