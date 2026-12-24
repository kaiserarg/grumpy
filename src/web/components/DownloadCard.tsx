import { Download } from "lucide-react";
import { ErrorNote } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { apiFile } from "@/lib/api";
import { useAction } from "@/lib/hooks";

/** Saves the JSON file at `path` as `file`. */
export function DownloadCard({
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
		<Card>
			<CardHeader>
				<CardTitle>{title}</CardTitle>
				<CardDescription>{description}</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				<ErrorNote>{error}</ErrorNote>
				<Button variant="outline" disabled={busy} onClick={() => run()}>
					<Download aria-hidden />
					{busy ? "Preparing…" : "Download"}
				</Button>
			</CardContent>
		</Card>
	);
}
