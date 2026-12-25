import { ChevronRight } from "lucide-react";
import { Link } from "react-router";
import { ErrorNote, Loading, Page } from "@/components/app";
import { Exact } from "@/components/gate/plan/Exact";
import { ServerDot, StateBadge, TimeLeft } from "@/components/gate/ui";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { useAction } from "@/lib/hooks";
import { useWorkspace } from "@/lib/me";
import { operationPath, useOnline, useOperations } from "@/lib/operations";
import { type OperationRecord, WAITING_TIME } from "../../../gate/records";

/** What waits for a person, and under it what is running after someone approved. */
export function Approvals() {
	const { id } = useWorkspace();
	const { data, more, error, live, loadMore } = useOperations({ states: ["waiting", "approved"] });
	const older = useAction(loadMore);
	const waiting = data?.filter(({ state }) => state === "waiting") ?? [];
	const running = data?.filter(({ state }) => state === "approved") ?? [];
	return (
		<Page title="Approvals">
			<ErrorNote>{error?.message}</ErrorNote>
			{!data && !error && <Loading />}
			{data && !waiting.length && (
				<Empty className="py-12">
					<EmptyHeader>
						<EmptyTitle>Nothing waits for you</EmptyTitle>
						<EmptyDescription>
							When an agent asks for a change that needs approval, it shows up here by itself. What
							happened before is in the <Link to={`/w/${id}/history`}>history</Link>. To hear about
							it when this page is closed,{" "}
							<Link to={`/w/${id}/settings/devices`}>turn on alerts</Link>.
						</EmptyDescription>
					</EmptyHeader>
				</Empty>
			)}
			<Group title="Waiting for approval" operations={waiting} />
			<Group title="Approved and running" operations={running} />
			<ErrorNote>{older.error}</ErrorNote>
			{more && (
				<Button variant="outline" disabled={older.busy} onClick={() => older.run()}>
					Show older
				</Button>
			)}
			{data && !live && (
				<p className="animate-in text-sm text-muted-foreground delay-2000 duration-300 fill-mode-backwards fade-in">
					Not connected right now. This page looks for news every few seconds.
				</p>
			)}
		</Page>
	);
}

function Group({ title, operations }: { title: string; operations: OperationRecord[] }) {
	if (!operations.length) return null;
	return (
		<section aria-label={title}>
			<h2 className="mb-2 text-sm font-medium text-muted-foreground">
				{title} <span>({operations.length})</span>
			</h2>
			<ul className="divide-y rounded-md border">
				{operations.map((operation) => (
					<Row key={operation.id} operation={operation} />
				))}
			</ul>
		</section>
	);
}

function Row({ operation }: { operation: OperationRecord }) {
	const { id } = useWorkspace();
	const online = useOnline();
	const { summary, serverId, serverName, askedBy, state, createdAt } = operation;
	return (
		<li>
			<Link
				to={operationPath(id, operation.id)}
				className="flex items-center gap-3 px-3 py-3.5 outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 md:px-4"
			>
				<span className="min-w-0 flex-1 space-y-1">
					<span className="block font-medium">
						<Exact>{summary}</Exact>
					</span>
					<span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
						<span className="inline-flex min-w-0 items-center gap-1.5">
							{online && <ServerDot online={online.includes(serverId)} quiet />}
							<Exact>{serverName}</Exact>
						</span>
						<span>
							asked by <Exact>{askedBy}</Exact>
						</span>
						{state === "waiting" ? (
							<span>
								<TimeLeft until={createdAt + WAITING_TIME} /> left
							</span>
						) : (
							<StateBadge state={state} />
						)}
					</span>
				</span>
				<ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
			</Link>
		</li>
	);
}
