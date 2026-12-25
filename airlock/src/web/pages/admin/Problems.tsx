import { useParams } from "react-router";
import { ErrorNote, Loading } from "@/components/app";
import { SettingsPage } from "@/components/SettingsLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useAction, useApi } from "@/lib/hooks";
import type { Problem, ProblemDetails } from "../../../shared/admin";
import { Fact, Facts, PagedList, RowLink, ShowOnly, When } from "./parts";

const times = (count: number) =>
	count === 1 ? "Once" : `${new Intl.NumberFormat("en").format(count)} times`;
const where = ({ source, place }: Problem) =>
	source === "browser" ? `In the browser, at ${place}` : `On the server, in ${place}`;

export function Problems() {
	return (
		<SettingsPage
			title="Problems"
			description="Errors in the app that people ran into. The same one is listed once."
		>
			<ShowOnly label="Show only" options={{ fixed: "Fixed" }} />
			<PagedList<Problem> path="/admin/problems" label="Problems" empty="No problems">
				{(problem) => (
					<RowLink
						to={`/admin/problems/${problem.id}`}
						title={problem.message}
						detail={where(problem)}
						end={
							<>
								<span className="hidden sm:inline">
									<When at={problem.lastAt} time />
								</span>
								<Badge variant="secondary">{times(problem.count)}</Badge>
							</>
						}
					/>
				)}
			</PagedList>
		</SettingsPage>
	);
}

export function ProblemPage() {
	const { id } = useParams();
	const { data: problem, error, reload } = useApi<ProblemDetails>(`/admin/problems/${id}`);
	const fix = useAction(async () => {
		await api("POST", `/admin/problems/${id}/fixed`);
		await reload();
	});
	if (error) return <ErrorNote>{error.message}</ErrorNote>;
	if (!problem) return <Loading />;
	return (
		<SettingsPage title="Problem">
			<p className="font-medium wrap-anywhere">{problem.message}</p>
			<Facts>
				<Fact name="Where">{where(problem)}</Fact>
				<Fact name="How often">{times(problem.count)}</Fact>
				<Fact name="First">
					<When at={problem.firstAt} time />
				</Fact>
				<Fact name="Last">
					<When at={problem.lastAt} time />
				</Fact>
			</Facts>
			{problem.stack && (
				<section aria-labelledby="stack" className="space-y-2">
					<h3 id="stack" className="font-medium">
						For the developer
					</h3>
					<pre className="rounded-lg border p-4 text-xs whitespace-pre-wrap wrap-anywhere">
						{problem.stack}
					</pre>
				</section>
			)}
			<ErrorNote>{fix.error}</ErrorNote>
			{problem.fixedAt ? (
				<p className="text-sm text-muted-foreground">
					Marked as fixed on <When at={problem.fixedAt} />. It comes back to the list if it happens
					again.
				</p>
			) : (
				<Button variant="outline" disabled={fix.busy} onClick={() => fix.run()}>
					Mark as fixed
				</Button>
			)}
		</SettingsPage>
	);
}
