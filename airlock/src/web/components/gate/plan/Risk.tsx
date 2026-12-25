import type { ReactNode } from "react";
import type { Plan } from "../../../../gate/messages";
import type { Kind } from "../../../../gate/operations";

/** What undoing leaves as it is, or why there is nothing to undo. */
const NOT_UNDONE: Partial<Record<Kind, string>> = {
	"file.write": "Undo doesn't take back what programs did after reading the new file.",
	"file.edit": "Undo doesn't take back what programs did after reading the new file.",
	"file.delete": "Undo doesn't take back what programs did while the file was gone.",
	"container.start": "Undo stops it again, but not what it did while it ran.",
	"container.stop": "Undo starts it again, but requests that failed in between stay failed.",
	"container.restart": "It is down for a moment, and whatever it was doing is cut off.",
	"database.update":
		"Undo doesn't take back emails already sent, or what an app did with the new values.",
	"database.delete":
		"Undo doesn't take back emails already sent, or what an app did while the rows were gone.",
	"database.insert":
		"Undo doesn't take back emails already sent, or what an app did with the new rows.",
	undo: "It only goes ahead if nothing else has changed the same things since.",
};
const ONLY_IF: Partial<Record<Kind, string>> = {
	"file.write": "The old content comes back, unless someone changes the file again first.",
	"file.edit": "The old content comes back, unless someone changes the file again first.",
	"file.delete":
		"The file comes back with its content, owner and mode, unless a new one takes its place.",
	"container.start": "The container can be stopped again.",
	"container.stop": "The container can be started again.",
	"database.update": "The old values come back, unless someone changes these rows again first.",
	"database.delete": "The rows come back, unless something else takes their place first.",
	"database.insert": "The new rows are deleted again, unless someone changes them first.",
};

/** What can be undone and what can't, before anyone approves. */
export function Risk({ plan }: { plan: Plan }) {
	const { kind } = plan.operation;
	if (kind === "undo") {
		return (
			<p className="text-sm">
				<strong className="font-semibold">This takes back an earlier change.</strong>{" "}
				{NOT_UNDONE.undo} There is no undo for an undo.
			</p>
		);
	}
	return (
		<div className="space-y-1.5 text-sm">
			<Point word={plan.undoable ? "Can be undone." : "Can't be undone."}>
				{plan.undoable && ONLY_IF[kind]}
			</Point>
			{NOT_UNDONE[kind] && <p className="text-muted-foreground">{NOT_UNDONE[kind]}</p>}
		</div>
	);
}

const Point = ({ word, children }: { word: string; children: ReactNode }) => (
	<p>
		<strong className="font-semibold">{word}</strong> {children}
	</p>
);
