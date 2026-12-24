import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { OperationState } from "../../../../gate/records";

/** Only `waiting` has the signal color: it is the one state that needs a person. */
const STATES: Record<OperationState, { label: string; look: string }> = {
	sent: { label: "Sent to server", look: "border-dashed text-muted-foreground" },
	waiting: {
		label: "Waiting for approval",
		look: "border-signal bg-signal text-signal-foreground",
	},
	approved: { label: "Approved, running", look: "border-foreground/40" },
	done: { label: "Done", look: "" },
	refused: { label: "Refused", look: "bg-muted" },
	denied: { label: "Denied", look: "bg-muted" },
	expired: { label: "Expired", look: "border-dashed text-muted-foreground" },
	failed: { label: "Failed", look: "border-destructive/60 text-destructive" },
};

/** Where an operation stands. */
export function StateBadge({ state, className }: { state: OperationState; className?: string }) {
	const { label, look } = STATES[state];
	return (
		<Badge variant="outline" className={cn("rounded-sm", look, className)}>
			{label}
		</Badge>
	);
}
