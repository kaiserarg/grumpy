import { ActivityList } from "@/components/ActivityList";
import { SettingsPage } from "@/components/SettingsLayout";
import { useWorkspace } from "@/lib/me";

export function Activity() {
	const { id } = useWorkspace();
	return (
		<SettingsPage title="Activity" description="Who changed what in this workspace.">
			<ActivityList path={`/workspaces/${id}/activity`} />
		</SettingsPage>
	);
}
