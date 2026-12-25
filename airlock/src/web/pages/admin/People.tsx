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
	const [asking, setAsking] = useState<"suspend" | "two-step">();
	const turnOffTwoStep = async () => {
		await api("POST", `/admin/people/${id}/two-step-off`);
		await reload();
		toast.success("Two-step sign-in is off");
	};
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
						<Button id={TOGGLE} variant="destructive" onClick={() => setAsking("suspend")}>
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
				<Fact name="Two-step sign-in">
					{person.twoStep ? (
						<span className="flex flex-wrap items-center gap-2">
							On
							<Button variant="outline" size="sm" onClick={() => setAsking("two-step")}>
								Turn off…
							</Button>
						</span>
					) : (
						"Off"
					)}
				</Fact>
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
			{asking === "suspend" && (
				<Confirm
					title={`Suspend ${person.name}?`}
					description="They are signed out everywhere, and can't sign in until you restore them. Nothing is deleted, and their workspaces keep working for everyone else."
					action="Suspend"
					onConfirm={suspend}
					onClose={() => setAsking(undefined)}
					returnTo={TOGGLE}
				/>
			)}
			{asking === "two-step" && (
				<Confirm
					title={`Turn off two-step sign-in for ${person.name}?`}
					description="Do this only if they lost their phone and recovery codes, and you're sure it is them who asked: call or write to them in a way you already know. We'll tell them by email."
					action="Turn off"
					onConfirm={turnOffTwoStep}
					onClose={() => setAsking(undefined)}
					returnTo={TOGGLE}
				/>
			)}
		</SettingsPage>
	);
}
