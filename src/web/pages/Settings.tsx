import { useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { ErrorNote, TextField } from "@/components/app";
import { Confirm } from "@/components/Confirm";
import { DownloadSection } from "@/components/DownloadSection";
import { SettingsPage, SettingsSection } from "@/components/SettingsLayout";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { fields, useAction } from "@/lib/hooks";
import { useMe, useWorkspace } from "@/lib/me";

export function Settings() {
	const workspace = useWorkspace();
	const { reload } = useMe();
	const { run, busy, error } = useAction(async (input: object) => {
		await api("PATCH", `/workspaces/${workspace.id}/settings`, input);
		await reload();
		toast.success("Saved");
	});
	const isAdmin = workspace.role !== "member";
	return (
		<SettingsPage title="General">
			<SettingsSection title="Name" description="Everyone in the workspace sees it.">
				<form key={workspace.id} onSubmit={(e) => run(fields(e))} className="max-w-sm space-y-4">
					<TextField
						label="Workspace name"
						name="name"
						defaultValue={workspace.name}
						disabled={!isAdmin}
						required
					/>
					<ErrorNote>{error}</ErrorNote>
					{isAdmin && (
						<Button type="submit" disabled={busy}>
							Save
						</Button>
					)}
				</form>
			</SettingsSection>
			{workspace.role === "owner" && (
				<DownloadSection
					title="Workspace data"
					description="A JSON file with the settings, members, invites and activity."
					path={`/workspaces/${workspace.id}/export`}
					file="workspace-data.json"
				/>
			)}
			<Leaving />
		</SettingsPage>
	);
}

/** The owner can delete the workspace; everyone else can leave it. */
function Leaving() {
	const workspace = useWorkspace();
	const { me, reload } = useMe();
	const navigate = useNavigate();
	const [asking, setAsking] = useState(false);
	const path = `/workspaces/${workspace.id}`;
	const isOwner = workspace.role === "owner";
	const leave = async ({ confirmName }: Record<string, string>) => {
		if (isOwner) await api("DELETE", path, { name: confirmName });
		else await api("DELETE", `${path}/members/${me?.user.id}`);
		toast.success(isOwner ? `${workspace.name} was deleted` : `You left ${workspace.name}`);
		await reload();
		navigate("/", { replace: true });
	};
	const title = isOwner ? "Delete workspace" : "Leave workspace";
	return (
		<SettingsSection
			title={title}
			description={
				isOwner
					? "Deletes the workspace and everything in it, for everyone. To leave without deleting it, make someone else the owner first."
					: "You lose access until someone invites you again."
			}
		>
			<Button variant="destructive" onClick={() => setAsking(true)}>
				{title}…
			</Button>
			{asking && (
				<Confirm
					title={isOwner ? `Delete ${workspace.name}?` : `Leave ${workspace.name}?`}
					description={
						isOwner
							? "Everyone loses access and everything in it is deleted. This can't be undone."
							: "You lose access until someone invites you again."
					}
					action={title}
					onConfirm={leave}
					onClose={() => setAsking(false)}
				>
					{isOwner && (
						<TextField
							label={`Type “${workspace.name}” to confirm`}
							name="confirmName"
							autoComplete="off"
							required
						/>
					)}
				</Confirm>
			)}
		</SettingsSection>
	);
}
