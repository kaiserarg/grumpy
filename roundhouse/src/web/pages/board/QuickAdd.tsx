import { useState } from "react";
import { Input, Label, TextField } from "react-aria-components";
import { api, queries, read } from "../../lib/data.ts";
import { Problem } from "../../ui/index.tsx";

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
			className="board-add"
			onSubmit={(event) => {
				event.preventDefault();
				void add();
			}}
		>
			<TextField
				className="field"
				value={title}
				onChange={setTitle}
				maxLength={200}
				autoFocus
				onKeyDown={(event) => event.key === "Escape" && onClose()}
				onBlur={() => !title.trim() && onClose()}
			>
				<Label className="sr">New task</Label>
				<Input className="input" placeholder="What should be done?" enterKeyHint="done" />
			</TextField>
			<p role="status">
				{added === null
					? "Enter adds it. Open the task to say more."
					: `${added} is added at the end. Type the next one, or press Escape.`}
			</p>
			{error !== null && <Problem error={error} />}
		</form>
	);
}
