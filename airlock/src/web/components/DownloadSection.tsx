import { Download } from "lucide-react";
import { ErrorNote } from "@/components/app";
import { SettingsSection } from "@/components/SettingsLayout";
import { Button } from "@/components/ui/button";
import { apiFile } from "@/lib/api";
import { useAction } from "@/lib/hooks";

/** Saves the JSON file at `path` as `file`. */
export function DownloadSection({
	title,
	description,
	path,
	file,
}: {
	title: string;
	description: string;
	path: string;
	file: string;
}) {
	const { run, busy, error } = useAction(async () => {
		const url = URL.createObjectURL(await apiFile(path));
		const link = document.createElement("a");
		link.href = url;
		link.download = file;
		link.click();
		// Browsers read the address after click() returns.
		setTimeout(() => URL.revokeObjectURL(url), 60_000);
	});
	return (
		<SettingsSection title={title} description={description}>
			<ErrorNote>{error}</ErrorNote>
			<Button variant="outline" disabled={busy} onClick={() => run()}>
				<Download aria-hidden />
				{busy ? "Preparing…" : "Download"}
			</Button>
		</SettingsSection>
	);
}
