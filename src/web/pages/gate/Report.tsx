import { Printer } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { ErrorNote, Loading, Page } from "@/components/app";
import { showHidden } from "@/components/gate/ui";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useApi } from "@/lib/hooks";
import { useWorkspace } from "@/lib/me";
import type { Server } from "../../../gate/records";
import { type PlanId, planById } from "../../../shared/plans";
import { product } from "../../../shared/product";
import {
	monthsUntil,
	type ReportCounts,
	type ReportLine,
	type Report as ReportOf,
} from "../../../shared/report";

/** Months to choose from: as long as history is kept, and the one that is running. */
const MONTHS = 12;

const nameOf = (month: string) =>
	new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-US", {
		month: "long",
		year: "numeric",
		timeZone: "UTC",
	});
const timeOf = (at: number) =>
	new Date(at).toLocaleString("en-US", {
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
		timeZone: "UTC",
	});

/** What agents did in a month, for one server or all, made to print and hand to a client. */
export function Report() {
	const workspace = useWorkspace();
	const path = `/workspaces/${workspace.id}`;
	const { data: billing, error } = useApi<{ plan: PlanId }>(`${path}/billing`);
	const allowed = billing && planById(billing.plan).report;
	return (
		<Page
			title="Report"
			actions={
				allowed && (
					<Button variant="outline" size="sm" onClick={() => print()}>
						<Printer /> Print
					</Button>
				)
			}
		>
			<ErrorNote>{error?.message}</ErrorNote>
			{!billing && !error && <Loading />}
			{billing && !allowed && (
				<div className="max-w-prose space-y-4">
					<p>
						A report lists what agents changed on a server in a month, who approved it, and what was
						refused or undone. It comes with the Agency plan.
					</p>
					{workspace.role === "owner" ? (
						<Button asChild>
							<Link to={`/w/${workspace.id}/settings/billing`}>See the plans</Link>
						</Button>
					) : (
						<p className="text-muted-foreground">The workspace's owner can change the plan.</p>
					)}
				</div>
			)}
			{allowed && <Chosen />}
		</Page>
	);
}

function Chosen() {
	const workspace = useWorkspace();
	const gate = `/workspaces/${workspace.id}/gate`;
	const months = monthsUntil(Date.now(), MONTHS);
	const [month, setMonth] = useState(months[0] as string);
	const [serverId, setServerId] = useState("");
	const servers = useApi<{ servers: Server[] }>(`${gate}/servers`);
	const query = new URLSearchParams({ month, ...(serverId && { serverId }) });
	const { data, error } = useApi<ReportOf>(`${gate}/report?${query}`);
	const server = servers.data?.servers.find(({ id }) => id === serverId);
	return (
		<>
			<div className="flex flex-wrap gap-4 print:hidden">
				<Field className="w-auto">
					<FieldLabel htmlFor="month">Month</FieldLabel>
					<NativeSelect id="month" value={month} onChange={(e) => setMonth(e.target.value)}>
						{months.map((one) => (
							<NativeSelectOption key={one} value={one}>
								{nameOf(one)}
							</NativeSelectOption>
						))}
					</NativeSelect>
				</Field>
				<Field className="w-auto min-w-0">
					<FieldLabel htmlFor="server">Server</FieldLabel>
					<NativeSelect
						id="server"
						className="max-w-72"
						value={serverId}
						onChange={(e) => setServerId(e.target.value)}
					>
						<NativeSelectOption value="">All servers</NativeSelectOption>
						{servers.data?.servers.map(({ id, name }) => (
							<NativeSelectOption key={id} value={id}>
								{name}
							</NativeSelectOption>
						))}
					</NativeSelect>
				</Field>
			</div>
			<ErrorNote>{error?.message ?? servers.error?.message}</ErrorNote>
			{!data && !error && <Loading />}
			{data && (
				<article className="space-y-8">
					<header>
						<h2 className="text-2xl font-semibold tracking-tight break-words">
							{server ? showHidden(server.name) : "All servers"}, {nameOf(data.month)}
						</h2>
						<p className="mt-1 text-muted-foreground">
							What AI agents did through {product.name}. Prepared by {workspace.name}.
							{data.month === months[0] && " This month isn't over yet."}
						</p>
					</header>
					<Counts counts={data.counts} />
					<Lines lines={data.lines} more={data.more} showServer={!server} />
					<p className="max-w-prose text-sm text-muted-foreground">
						This covers only what went through {product.name}, not other access to the servers. What
						was in files and rows is left out. An undo puts back data, not emails that were already
						sent. Times are in UTC.
					</p>
				</article>
			)}
		</>
	);
}

function Counts({ counts }: { counts: ReportCounts }) {
	const rows: [string, number, string?][] = [
		[
			"Changes made",
			counts.made,
			`${counts.approved} approved by a person, ${counts.byRule} by a rule`,
		],
		["Undone afterwards", counts.undone],
		["Denied by a person", counts.denied],
		["Refused by a rule or a limit", counts.refused],
		["Expired without an answer", counts.expired],
		["Failed", counts.failed],
		["Still open", counts.open],
		["Times something was only looked at", counts.looks],
	];
	return (
		<dl className="divide-y border-y">
			{rows
				.filter(([label, count]) => count > 0 || label === "Changes made")
				.map(([label, count, note]) => (
					<div key={label} className="flex items-baseline justify-between gap-4 py-2">
						<dt>
							{label}
							{note && count > 0 && (
								<span className="block text-sm text-muted-foreground">{note}</span>
							)}
						</dt>
						<dd className="font-medium tabular-nums">{count.toLocaleString("en-US")}</dd>
					</div>
				))}
		</dl>
	);
}

/** How it ended, in words that say who decided. */
function ending({ state, decidedBy, undone }: ReportLine) {
	switch (state) {
		case "done":
			return `${decidedBy ? `Approved by ${decidedBy}` : "Allowed by a rule"}${undone ? ", undone later" : ""}`;
		case "denied":
			return decidedBy ? `Denied by ${decidedBy}` : "Denied";
		case "refused":
			return "Refused";
		case "expired":
			return "Expired without an answer";
		case "failed":
			return decidedBy ? `Approved by ${decidedBy}, but failed` : "Failed";
		default:
			return "Still open";
	}
}

function Lines({
	lines,
	more,
	showServer,
}: {
	lines: ReportLine[];
	more: number;
	showServer: boolean;
}) {
	if (lines.length === 0) {
		return <p className="text-muted-foreground">No changes were asked for in this month.</p>;
	}
	return (
		<section aria-labelledby="lines" className="space-y-3">
			<h3 id="lines" className="font-semibold">
				Every change, and what was refused
			</h3>
			<ol className="divide-y border-y">
				{lines.map((line) => (
					<li
						key={line.id}
						className="grid gap-x-6 gap-y-1 py-3 break-inside-avoid sm:grid-cols-[8rem_1fr] print:grid-cols-[8rem_1fr]"
					>
						<time
							dateTime={new Date(line.at).toISOString()}
							className="text-sm text-muted-foreground tabular-nums"
						>
							{timeOf(line.at)}
						</time>
						<div className="min-w-0">
							<p className="font-medium break-words">{showHidden(line.what)}</p>
							<p className="text-sm break-words text-muted-foreground">
								{ending(line)}. Asked for by {showHidden(line.askedBy)}
								{showServer && <> on {showHidden(line.server)}</>}.
							</p>
						</div>
					</li>
				))}
			</ol>
			{more > 0 && (
				<p className="text-sm text-muted-foreground">
					And {more.toLocaleString("en-US")} more. Choose one server to see fewer at a time.
				</p>
			)}
		</section>
	);
}
