import { Link, useSearchParams } from "react-router";
import { ErrorNote, Loading, Page } from "@/components/app";
import { OperationRow } from "@/components/gate/OperationRow";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { dayName } from "@/lib/dates";
import { useAction, useApi } from "@/lib/hooks";
import { useWorkspace } from "@/lib/me";
import { type OperationFilter, useOperations } from "@/lib/operations";
import type { AgentToken, OperationState, Server } from "../../../gate/records";
import { PLANS, type PlanId, planById } from "../../../shared/plans";

const STATES: Record<string, { label: string; states: OperationState[] }> = {
	waiting: { label: "Waiting for approval", states: ["waiting"] },
	underway: { label: "Under way", states: ["sent", "approved"] },
	done: { label: "Done", states: ["done"] },
	stopped: { label: "Didn't happen", states: ["refused", "denied", "expired"] },
	failed: { label: "Failed", states: ["failed"] },
};

/** Everything agents asked for and people undid. The filters are in the address, so a view can be shared. */
export function History() {
	const workspace = useWorkspace();
	const [search, setSearch] = useSearchParams();
	const servers = useApi<{ servers: Server[] }>(`/workspaces/${workspace.id}/gate/servers`);
	const agents = useApi<{ agents: AgentToken[] }>(`/workspaces/${workspace.id}/gate/agents`);
	const state = search.get("state") ?? "";
	const show = search.get("show") ?? "";
	const server = search.get("server") ?? "";
	const agentId = search.get("agent") ?? "";
	const agent = agents.data?.agents.find(({ id }) => id === agentId);
	const isFiltered = Boolean(state || server || agentId || show);
	const choose = (name: string) => (value: string) =>
		setSearch(
			(old) => {
				const next = new URLSearchParams(old);
				if (value) next.set(name, value);
				else next.delete(name);
				return next;
			},
			{ replace: true },
		);
	return (
		<Page
			title="History"
			actions={
				<Button variant="outline" size="sm" asChild>
					<Link to={`/w/${workspace.id}/report`}>Monthly report</Link>
				</Button>
			}
		>
			<div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
				<Filter
					label="Show"
					all="Everything"
					value={show}
					onChange={choose("show")}
					options={[["changes", "Only changes"]]}
				/>
				<Filter
					label="Server"
					all="All servers"
					value={server}
					onChange={choose("server")}
					options={servers.data?.servers.map(({ id, name }) => [id, name])}
				/>
				<Filter
					label="Agent"
					all="All agents"
					value={agentId}
					onChange={choose("agent")}
					options={agents.data?.agents.map(({ id, name }) => [id, name])}
				/>
				<Filter
					label="State"
					all="All states"
					value={state}
					onChange={choose("state")}
					options={Object.entries(STATES).map(([key, { label }]) => [key, label])}
				/>
			</div>
			{agentId && !agent && !agents.error && !agents.data ? (
				// Its name is needed to tell which live changes belong here.
				<Loading />
			) : (
				<Operations
					filter={{
						states: STATES[state]?.states,
						changes: show === "changes",
						serverId: server || undefined,
						agent: agentId ? { id: agentId, name: agent?.name ?? "" } : undefined,
					}}
					clear={isFiltered ? () => setSearch({}, { replace: true }) : undefined}
				/>
			)}
		</Page>
	);
}

function Filter({
	label,
	all,
	value,
	onChange,
	options = [],
}: {
	label: string;
	all: string;
	value: string;
	onChange: (value: string) => void;
	options?: [value: string, label: string][];
}) {
	const id = `filter-${label.toLowerCase()}`;
	return (
		<Field>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<NativeSelect
				id={id}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				className="w-full"
			>
				<NativeSelectOption value="">{all}</NativeSelectOption>
				{/* Something removed since, from an old link. */}
				{value && !options.some(([known]) => known === value) && (
					<NativeSelectOption value={value}>Removed</NativeSelectOption>
				)}
				{options.map(([key, name]) => (
					<NativeSelectOption key={key} value={key}>
						{name}
					</NativeSelectOption>
				))}
			</NativeSelect>
		</Field>
	);
}

function Operations({ filter, clear }: { filter: OperationFilter; clear?: () => void }) {
	const { data, error, more, loadMore } = useOperations(filter);
	const older = useAction(loadMore);
	if (error) return <ErrorNote>{error.message}</ErrorNote>;
	if (!data) return <Loading />;
	if (!data.length) {
		return (
			<Empty>
				<EmptyHeader>
					<EmptyTitle>{clear ? "Nothing matches" : "Nothing yet"}</EmptyTitle>
					<EmptyDescription>
						{clear
							? "No operation fits these filters."
							: "Everything an agent asks for shows up here, with who approved it and how it went."}
					</EmptyDescription>
				</EmptyHeader>
				{clear && (
					<Button variant="outline" onClick={clear}>
						Clear the filters
					</Button>
				)}
			</Empty>
		);
	}
	return (
		<div className="space-y-6">
			{[...Map.groupBy(data, ({ createdAt }) => dayName(createdAt))].map(([name, group]) => (
				<section key={name} aria-label={name}>
					<h2 className="border-b pb-2 text-sm font-medium text-muted-foreground">{name}</h2>
					<ul className="divide-y">
						{group.map((operation) => (
							<OperationRow key={operation.id} operation={operation} showUndo showDay={false} />
						))}
					</ul>
				</section>
			))}
			<ErrorNote>{older.error}</ErrorNote>
			{more && (
				<Button variant="outline" disabled={older.busy} onClick={() => older.run()}>
					Show older
				</Button>
			)}
			{!more && <HowFarBack />}
		</div>
	);
}

/** At the end of the list, because an old change that is missing would otherwise be a riddle. */
function HowFarBack() {
	const { id, role } = useWorkspace();
	const { data } = useApi<{ plan: PlanId }>(`/workspaces/${id}/billing`);
	if (!data) return null;
	const { name, historyDays } = planById(data.plan);
	const isLongest = PLANS.every((plan) => plan.historyDays <= historyDays);
	return (
		<p className="text-sm text-muted-foreground">
			The {name} plan shows the last {historyDays} days.
			{!isLongest && role === "owner" && (
				<>
					{" "}
					<Link
						to={`/w/${id}/settings/billing`}
						className="underline underline-offset-4 hover:text-foreground"
					>
						See the plans
					</Link>
				</>
			)}
		</p>
	);
}
