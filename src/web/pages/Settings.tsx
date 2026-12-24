import { toast } from "sonner";
import { ErrorNote, TextField } from "@/components/app";
import { DownloadCard } from "@/components/DownloadCard";
import { SettingsPage } from "@/components/SettingsLayout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
			<Card>
				<CardHeader>
					<CardTitle>Workspace</CardTitle>
				</CardHeader>
				<CardContent>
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
				</CardContent>
			</Card>
			{workspace.role === "owner" && (
				<DownloadCard
					title="Workspace data"
					description="A JSON file with the settings, members, invites and activity."
					path={`/workspaces/${workspace.id}/export`}
					file="workspace-data.json"
				/>
			)}
		</SettingsPage>
	);
}
