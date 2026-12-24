import { SettingsPage } from "@/components/SettingsLayout";
import { ADMIN_ACTIONS, type AdminLogLine } from "../../../shared/admin";
import { PagedList, When } from "./parts";

export function Log() {
	return (
		<SettingsPage
			title="Admin log"
			description="Everything that admins did and looked at on these pages, for a year."
		>
			<PagedList<AdminLogLine> path="/admin/log" label="Admin log" empty="Nothing yet">
				{(line) => (
					<div className="flex flex-col gap-x-4 gap-y-0.5 py-3 text-sm sm:flex-row sm:items-baseline sm:justify-between">
						<p className="min-w-0 wrap-anywhere">
							<span className="font-medium">{line.who}</span> {ADMIN_ACTIONS[line.action]}{" "}
							{line.target}
						</p>
						<span className="shrink-0 text-muted-foreground">
							<When at={line.at} time />
						</span>
					</div>
				)}
			</PagedList>
		</SettingsPage>
	);
}
