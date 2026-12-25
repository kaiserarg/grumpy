import { useParams } from "react-router";
import { ActivityList } from "@/components/ActivityList";
import { ErrorNote, Loading } from "@/components/app";
import { SettingsPage, SettingsSection } from "@/components/SettingsLayout";
import { Badge } from "@/components/ui/badge";
import { useApi } from "@/lib/hooks";
import type { AdminWorkspace, AdminWorkspaceDetails } from "../../../shared/admin";
import { planById } from "../../../shared/plans";
import { Fact, Facts, PagedList, RowLink, SearchField, ShowOnly, When } from "./parts";

const members = (count: number) => (count === 1 ? "1 member" : `${count} members`);

export function Workspaces() {
	return (
		<SettingsPage title="Workspaces">
			<SearchField label="Workspace name" />
			<ShowOnly label="Show only" options={{ problem: "Payment problems" }} />
			<PagedList<AdminWorkspace>
				path="/admin/workspaces"
				label="Workspaces"
				empty="No workspaces yet"
			>
				{(workspace) => (
					<RowLink
						to={`/admin/workspaces/${workspace.id}`}
						title={workspace.name}
						detail={`${members(workspace.members)} · ${planById(workspace.plan).name}`}
						end={<When at={workspace.createdAt} />}
					/>
				)}
			</PagedList>
		</SettingsPage>
	);
}

export function WorkspacePage() {
	const { id } = useParams();
	const { data: workspace, error } = useApi<AdminWorkspaceDetails>(`/admin/workspaces/${id}`);
	if (error) return <ErrorNote>{error.message}</ErrorNote>;
	if (!workspace) return <Loading />;
	return (
		<SettingsPage title={workspace.name}>
			<Facts>
				<Fact name="Created">
					<When at={workspace.createdAt} time />
				</Fact>
				<Fact name="Plan">
					{planById(workspace.plan).name}
					{workspace.paymentProblem && " (payment problem)"}
				</Fact>
				<Fact name="Id">{workspace.id}</Fact>
			</Facts>
			<SettingsSection title={members(workspace.members)}>
				<ul className="divide-y">
					{workspace.people.map((person) => (
						<li key={person.id}>
							<RowLink
								to={`/admin/people/${person.id}`}
								title={person.name}
								detail={person.email}
								end={
									person.suspended ? (
										<Badge variant="destructive">Suspended</Badge>
									) : (
										<Badge variant="secondary">{person.role}</Badge>
									)
								}
							/>
						</li>
					))}
				</ul>
				{workspace.people.length < workspace.members && (
					<p className="text-sm text-muted-foreground">
						Only the first {workspace.people.length} are shown.
					</p>
				)}
			</SettingsSection>
			<SettingsSection title="Recent activity">
				<ActivityList path={`/admin/workspaces/${id}/activity`} />
			</SettingsSection>
		</SettingsPage>
	);
}
