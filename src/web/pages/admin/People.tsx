import { useState } from "react";
import { useParams } from "react-router";
import { toast } from "sonner";
import { ActivityList } from "@/components/ActivityList";
import { ErrorNote, Loading } from "@/components/app";
import { Confirm } from "@/components/Confirm";
import { SettingsPage, SettingsSection } from "@/components/SettingsLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useAction, useApi } from "@/lib/hooks";
import type { Person, PersonDetails } from "../../../shared/admin";
import { Fact, Facts, PagedList, RowLink, SearchField, When } from "./parts";

export function People() {
	return (
		<SettingsPage title="People">
			<SearchField label="Name or email" />
			<PagedList<Person> path="/admin/people" label="People" empty="Nobody has signed up yet">
				{(person) => (
					<RowLink
						to={`/admin/people/${person.id}`}
						title={person.name}
						detail={person.email}
						end={
							person.suspendedAt ? (
								<Badge variant="destructive">Suspended</Badge>
							) : (
								<When at={person.createdAt} />
							)
						}
					/>
				)}
			</PagedList>
		</SettingsPage>
	);
}

/** The button that suspends, and the one that takes its place. */
const TOGGLE = "suspend-or-restore";

export function PersonPage() {
	const { id } = useParams();
	const { data: person, error, reload } = useApi<PersonDetails>(`/admin/people/${id}`);
	const [asking, setAsking] = useState(false);
	const suspend = async () => {
		await api("POST", `/admin/people/${id}/suspend`);
		await reload();
		toast.success("Suspended");
	};
	const restore = useAction(async () => {
		await api("POST", `/admin/people/${id}/restore`);
		await reload();
		toast.success("Restored");
	});
	if (error) return <ErrorNote>{error.message}</ErrorNote>;
	if (!person) return <Loading />;
	return (
		<SettingsPage
			title={person.name}
			description={<span className="wrap-anywhere">{person.email}</span>}
			actions={
				person.suspendedAt ? (
					<Button
						id={TOGGLE}
						variant="outline"
						disabled={restore.busy}
						onClick={() => restore.run()}
					>
						Restore
					</Button>
				) : (
					!person.admin && (
						<Button id={TOGGLE} variant="destructive" onClick={() => setAsking(true)}>
							Suspend
						</Button>
					)
				)
			}
		>
			<ErrorNote>{restore.error}</ErrorNote>
			<Facts>
				<Fact name="Status">
					{person.suspendedAt ? (
						<>
							Suspended since <When at={person.suspendedAt} time />
						</>
					) : person.admin ? (
						"Runs this business"
					) : (
						"Can sign in"
					)}
				</Fact>
				<Fact name="Email confirmed">{person.confirmed ? "Yes" : "No"}</Fact>
				<Fact name="Signed up">
					<When at={person.createdAt} time />
				</Fact>
				<Fact name="Last seen">
					{person.lastSeenAt ? <When at={person.lastSeenAt} time /> : "Never"}
				</Fact>
			</Facts>
			<SettingsSection title="Workspaces">
				{person.workspaces.length ? (
					<ul className="divide-y">
						{person.workspaces.map((workspace) => (
							<li key={workspace.id}>
								<RowLink
									to={`/admin/workspaces/${workspace.id}`}
									title={workspace.name}
									detail={workspace.role}
								/>
							</li>
						))}
					</ul>
				) : (
					<p className="text-sm text-muted-foreground">Not in any workspace.</p>
				)}
			</SettingsSection>
			<SettingsSection title="Recent activity">
				<ActivityList path={`/admin/people/${id}/activity`} showWorkspace />
			</SettingsSection>
			{asking && (
				<Confirm
					title={`Suspend ${person.name}?`}
					description="They are signed out everywhere, and can't sign in until you restore them. Nothing is deleted, and their workspaces keep working for everyone else."
					action="Suspend"
					onConfirm={suspend}
					onClose={() => setAsking(false)}
					returnTo={TOGGLE}
				/>
			)}
		</SettingsPage>
	);
}
