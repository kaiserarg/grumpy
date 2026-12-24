import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorNote, Loading } from "@/components/app";
import { SettingsSection } from "@/components/SettingsLayout";
import { Button } from "@/components/ui/button";
import { alertsHere, alertsPath, canAlert, tryOut, turnOff, turnOn } from "@/lib/alerts";
import { useAction, useApi } from "@/lib/hooks";
import type { Alerts as Data } from "../../../shared/alerts";

/** Whether this browser tells its person when a change waits, also when the app is closed. */
export function Alerts({ workspaceId }: { workspaceId: string }) {
	return (
		<SettingsSection
			title="Alerts in this browser"
			description="Hear about a change that waits for you, also when this page is closed. The alert names the server, who asks and what for. Approving still happens here."
		>
			{canAlert() ? <Switch workspaceId={workspaceId} /> : <Unsupported />}
		</SettingsSection>
	);
}

function Unsupported() {
	const isApple = /iPhone|iPad/.test(navigator.userAgent);
	return (
		<p className="text-muted-foreground">
			{isApple
				? "On an iPhone or iPad, alerts only work from the Home Screen. Tap Share, then Add to Home Screen, and open it from there."
				: "This browser can't show alerts."}
		</p>
	);
}

function Switch({ workspaceId }: { workspaceId: string }) {
	const { data, error, reload } = useApi<Data>(alertsPath(workspaceId));
	/** The id of this browser's alerts: undefined while it is looked up, null when they are off. */
	const [here, setHere] = useState<string | null>();
	useEffect(() => {
		if (data) alertsHere(workspaceId, data.ids).then(setHere, () => setHere(null));
	}, [workspaceId, data]);

	const change = useAction(async () => {
		if (here) await turnOff(workspaceId, here);
		else if (data) await turnOn(workspaceId, data.publicKey);
		await reload();
		toast.success(here ? "Alerts are off" : "Alerts are on");
	});
	const test = useAction(async () => {
		if (here) await tryOut(workspaceId, here);
		toast.success("Sent. It should show up within seconds");
	});

	if (error) return <ErrorNote>{error.message}</ErrorNote>;
	if (here === undefined) return <Loading />;
	if (Notification.permission === "denied") {
		return (
			<p className="text-muted-foreground">
				This browser blocks alerts from this site. Allow notifications in the site's settings, then
				reload the page.
			</p>
		);
	}
	return (
		<>
			<p>
				{here
					? "Alerts are on. They stop when you sign out here."
					: "Alerts are off in this browser."}
			</p>
			<ErrorNote>{change.error ?? test.error}</ErrorNote>
			<div className="flex flex-wrap gap-2">
				<Button
					variant={here ? "outline" : "default"}
					disabled={change.busy}
					onClick={() => change.run()}
				>
					{here ? "Turn alerts off" : "Turn alerts on"}
				</Button>
				{here && (
					<Button variant="outline" disabled={test.busy} onClick={() => test.run()}>
						Send a test alert
					</Button>
				)}
			</div>
		</>
	);
}
