import { useState } from "react";
import { ErrorNote, Loading } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { api } from "@/lib/api";
import { useAction, useApi } from "@/lib/hooks";
import type { Activity, ActivityPage } from "../../shared/activity";

const day = new Intl.DateTimeFormat("en", { day: "numeric", month: "long", year: "numeric" });
const time = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" });

function dayName(at: number) {
	const yesterday = new Date();
	yesterday.setDate(yesterday.getDate() - 1);
	const name = day.format(at);
	if (name === day.format(new Date())) return "Today";
	return name === day.format(yesterday) ? "Yesterday" : name;
}

/** Activity from an API path that answers with an ActivityPage: grouped by day, newest first. */
export function ActivityList({ path, showWorkspace }: { path: string; showWorkspace?: boolean }) {
	return <Pages key={path} path={path} showWorkspace={showWorkspace} />;
}

function Pages({ path, showWorkspace }: { path: string; showWorkspace?: boolean }) {
	// Not refreshed: a newer first page would leave a gap before the older ones.
	const { data: first, error } = useApi<ActivityPage>(path, { refresh: false });
	const [older, setOlder] = useState<ActivityPage[]>([]);
	const next = (older.at(-1) ?? first)?.next;
	const more = useAction(async () => {
		const page = await api<ActivityPage>("GET", `${path}?before=${next}`);
		setOlder((pages) => [...pages, page]);
	});
	if (error) return <ErrorNote>{error.message}</ErrorNote>;
	if (!first) return <Loading />;
	const lines = [first, ...older].flatMap((page) => page.activity);
	if (!lines.length) {
		return (
			<Empty>
				<EmptyHeader>
					<EmptyTitle>No activity yet</EmptyTitle>
					<EmptyDescription>
						Changes to members, settings and billing show up here.
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}
	return (
		<div className="space-y-6">
			{[...Map.groupBy(lines, (line) => dayName(line.at))].map(([name, group]) => (
				<section key={name} aria-label={name}>
					<h3 className="mb-1 text-sm font-medium text-muted-foreground">{name}</h3>
					<ul className="divide-y">
						{group.map((line) => (
							<Line key={line.id} line={line} showWorkspace={showWorkspace} />
						))}
					</ul>
				</section>
			))}
			<ErrorNote>{more.error}</ErrorNote>
			{next && (
				<Button variant="outline" disabled={more.busy} onClick={() => more.run()}>
					Show older
				</Button>
			)}
		</div>
	);
}

function Line({ line, showWorkspace }: { line: Activity; showWorkspace?: boolean }) {
	return (
		<li className="flex items-baseline justify-between gap-4 py-3 text-sm">
			<p className="min-w-0 wrap-anywhere">
				<span className="font-medium">{line.who ?? "The app"}</span> {line.what}
				{showWorkspace && (
					<span className="block text-muted-foreground">{line.workspace.name}</span>
				)}
			</p>
			<time
				dateTime={new Date(line.at).toISOString()}
				className="shrink-0 text-muted-foreground tabular-nums"
			>
				{time.format(line.at)}
			</time>
		</li>
	);
}
