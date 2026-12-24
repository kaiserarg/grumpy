import type { ReactNode } from "react";
import { Link } from "react-router";
import { Mono, StateBadge, showHidden } from "@/components/gate/ui";
import { isToday } from "@/lib/dates";
import { useWorkspace } from "@/lib/me";
import { operationPath } from "@/lib/operations";
import type { OperationRecord } from "../../../gate/records";
import { UndoButton } from "./UndoButton";

const time = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" });

const link = "text-muted-foreground underline underline-offset-4 hover:text-foreground";

const day = new Intl.DateTimeFormat("en", { day: "numeric", month: "short" });

/** Why it didn't happen, or who decided. For an undo this is where the rows that changed since are listed. */
export function outcome({ state, answer, decidedBy, planHash }: OperationRecord) {
	if (state === "refused" && answer?.state === "refused") return answer.decision.reason;
	if (state === "failed" && answer?.state === "failed") return answer.message;
	if (state === "denied")
		return decidedBy
			? `Denied by ${decidedBy}.`
			: "Dropped, because the agent's token was revoked.";
	if (state === "expired")
		return planHash
			? "Nobody approved it in time, so nothing happened."
			: "The server didn't answer in time, so nothing happened.";
	if (decidedBy && (state === "approved" || state === "done")) return `Approved by ${decidedBy}.`;
	return null;
}

/** One line of a list of operations: what, where, who, when, and how it went. It opens the whole thing. */
export function OperationRow({
	operation,
	showUndo = false,
	showDay = true,
	children,
}: {
	operation: OperationRecord;
	showUndo?: boolean;
	/** Turn off under a heading that says the day. */
	showDay?: boolean;
	/** More for the right side, such as the time left. */
	children?: ReactNode;
}) {
	const workspace = useWorkspace();
	const { id, summary, serverName, askedBy, createdAt, state, undoneBy, undoes } = operation;
	const why = outcome(operation);
	return (
		<li className="grid gap-x-6 gap-y-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
			<div className="min-w-0 space-y-1 text-sm">
				<Link
					to={operationPath(workspace.id, id)}
					className="font-medium underline-offset-4 wrap-anywhere hover:underline"
				>
					<bdi>{showHidden(summary)}</bdi>
				</Link>
				<p className="text-muted-foreground wrap-anywhere">
					<Mono>{serverName}</Mono>
					{" · "}
					<bdi>{showHidden(askedBy)}</bdi>
					{" · "}
					<time dateTime={new Date(createdAt).toISOString()} className="tabular-nums">
						{showDay && !isToday(createdAt) && `${day.format(createdAt)}, `}
						{time.format(createdAt)}
					</time>
				</p>
				{why && (
					<p className="line-clamp-6 whitespace-pre-line text-muted-foreground wrap-anywhere">
						<bdi>{showHidden(why)}</bdi>
					</p>
				)}
				{undoneBy && (
					<p>
						<Link to={operationPath(workspace.id, undoneBy)} className={link}>
							Undone
						</Link>
					</p>
				)}
				{undoes && (
					<p>
						<Link to={operationPath(workspace.id, undoes)} className={link}>
							See the change this undoes
						</Link>
					</p>
				)}
			</div>
			<div className="flex items-center gap-3 self-start sm:justify-end">
				<StateBadge state={state} />
				{children}
				{showUndo && <UndoButton operation={operation} size="sm" />}
			</div>
		</li>
	);
}
