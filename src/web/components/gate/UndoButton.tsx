import { type ComponentProps, useState } from "react";
import { useNavigate } from "react-router";
import { Confirm } from "@/components/Confirm";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "@/lib/me";
import { askUndo, operationPath, useOperation } from "@/lib/operations";
import type { OperationRecord } from "../../../gate/records";

export const canUndo = ({ state, undoable, undoneBy }: OperationRecord) =>
	state === "done" && undoable && !undoneBy;

const count = (rows: number | null | undefined) =>
	rows == null ? "the rows" : rows === 1 ? "the 1 row" : `all ${rows} rows`;

/** What undoing this puts back, and what it can't, in two sentences. */
export function undoEffect({ operation, plan, serverName }: OperationRecord) {
	const rows = count(plan?.rows);
	switch (operation.kind) {
		case "file.write":
		case "file.edit":
			if (!plan) {
				return {
					restores: `Puts back what was at ${operation.path} on ${serverName} before.`,
					refused: "If the file was changed since, nothing happens.",
				};
			}
			return plan.before === null
				? {
						restores: `Removes ${operation.path} from ${serverName}, because it wasn't there before.`,
						refused: "If the file was changed since, nothing happens.",
					}
				: {
						restores: `Puts back the earlier content, owner and permissions of ${operation.path} on ${serverName}.`,
						refused: "If the file was changed since, nothing happens.",
					};
		case "file.delete":
			return {
				restores: `Puts ${operation.path} back on ${serverName}, with its content, owner and permissions.`,
				refused: "If there is a new file in its place, nothing happens.",
			};
		case "container.start":
			return {
				restores: `Stops ${operation.container} on ${serverName} again.`,
				refused: "If it was changed since, nothing happens.",
			};
		case "container.stop":
			return {
				restores: `Starts ${operation.container} on ${serverName} again.`,
				refused: "If it was changed since, nothing happens.",
			};
		case "database.insert":
			return {
				restores: `Deletes ${rows} it added to ${operation.table.name} on ${serverName}.`,
				refused: "If any of them was changed since, nothing happens, and you see which.",
			};
		case "database.delete":
			return {
				restores: `Puts back ${rows} it deleted from ${operation.table.name} on ${serverName}.`,
				refused: "If any of them is there again, nothing happens, and you see which.",
			};
		case "database.update":
			return {
				restores: `Puts back the earlier values of ${rows} in ${operation.table.name} on ${serverName}.`,
				refused: "If any of them was changed since, nothing happens, and you see which.",
			};
		default:
			return {
				restores: `Puts back what was there before on ${serverName}.`,
				refused: "If it was changed since, nothing happens.",
			};
	}
}

/** Asks once, then opens the undo, which is approved like any other change. Nothing if it can't be undone. */
export function UndoButton({
	operation,
	...props
}: { operation: OperationRecord } & Omit<ComponentProps<typeof Button>, "onClick" | "children">) {
	const [asking, setAsking] = useState(false);
	if (!canUndo(operation)) return null;
	return (
		<>
			<Button
				variant="outline"
				{...props}
				aria-label={`Undo: ${operation.summary}`}
				onClick={() => setAsking(true)}
			>
				Undo
			</Button>
			{asking && <Question operation={operation} onClose={() => setAsking(false)} />}
		</>
	);
}

function Question({ operation, onClose }: { operation: OperationRecord; onClose: () => void }) {
	const workspace = useWorkspace();
	const navigate = useNavigate();
	// In a list it comes without the plan, which knows how many rows there are.
	const whole = useOperation(operation.id).data ?? operation;
	const { restores, refused } = undoEffect(whole);
	return (
		<Confirm
			title="Undo this change?"
			description={
				<>
					{restores} {refused} It can't take back what happened in the meantime, such as emails
					already sent. You see exactly what will change, and approve it, before it runs.
				</>
			}
			action="Prepare the undo"
			destructive={false}
			onConfirm={async () => {
				const undo = await askUndo(workspace.id, operation.id);
				navigate(operationPath(workspace.id, undo.id));
			}}
			onClose={onClose}
		/>
	);
}
