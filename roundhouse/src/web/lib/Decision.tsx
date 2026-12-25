// How a request was routed: who was considered, what ruled each out, and what the scores are made of.
import { cn } from "cn";
import {
	Table,
	TableBody,
	TableCaption,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import type { Considered, Decision } from "../../shared/llm.ts";
import { kindNames, modeNames } from "../../shared/llm.ts";
import { Loading, Problem } from "../ui/index.tsx";
import { api, read, useLive } from "./data.ts";

const parts: [keyof NonNullable<Considered["parts"]>, string][] = [
	["quality", "Quality"],
	["cost", "Cost"],
	["speed", "Speed"],
	["quota", "Limits"],
	["sticky", "Same model"],
];
const shown = 6;

export function DecisionView({ decision, names }: { decision: Decision; names: Record<string, string> }) {
	const name = (id: string) => names[id] ?? id;
	const fits = decision.considered.filter((one) => !one.out);
	const reasons = new Map<string, string[]>();
	for (const one of decision.considered)
		if (one.out) reasons.set(one.out, [...(reasons.get(one.out) ?? []), name(one.model)]);
	return (
		<div data-slot="decision" className="grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-4">
			<p>
				{decision.why}{" "}
				<span className="text-muted-foreground">
					{decision.because ?? `${kindNames[decision.kind]}.`} Mode: {modeNames[decision.mode]}.
				</span>
			</p>
			{fits.length > 0 && (
				<Table stacks>
					<TableCaption className="sr-only">
						Models that could take it, best first, scored from 0 to 100
					</TableCaption>
					<TableHeader>
						<TableRow>
							<TableHead>Could take it</TableHead>
							<TableHead className="text-right">Score</TableHead>
							{parts.map(([key, label]) => (
								<TableHead key={key} className="text-right">
									{label}
								</TableHead>
							))}
						</TableRow>
					</TableHeader>
					<TableBody>
						{fits.slice(0, shown).map((one) => {
							const chosen = one.model === decision.chosen;
							return (
								<TableRow key={one.model} className={cn(!chosen && "text-muted-foreground")}>
									<TableCell className={cn("wrap-anywhere py-1.5", chosen && "font-medium")}>
										{name(one.model)}
										{chosen && <span className="font-normal text-muted-foreground"> took it</span>}
									</TableCell>
									<TableCell data-name="Score" className="py-1.5 text-right font-medium">
										{Math.round(one.score * 100)}
									</TableCell>
									{one.parts ? (
										parts.map(([key, label]) => (
											<TableCell key={key} data-name={label} className="py-1.5 text-right">
												{Math.round(one.parts![key] * 100)}
											</TableCell>
										))
									) : (
										<TableCell colSpan={parts.length} className="py-1.5 text-right">
											Not scored
										</TableCell>
									)}
								</TableRow>
							);
						})}
					</TableBody>
				</Table>
			)}
			{fits.length > shown && (
				<p className="text-muted-foreground">And {fits.length - shown} more that scored lower.</p>
			)}
			{reasons.size > 0 && (
				<dl className="grid gap-2">
					{[...reasons].map(([reason, models]) => (
						<div key={reason}>
							<dt>{reason}</dt>
							<dd className="wrap-anywhere text-muted-foreground">
								{models.slice(0, shown).join(", ")}
								{models.length > shown && ` and ${models.length - shown} more`}
							</dd>
						</div>
					))}
				</dl>
			)}
		</div>
	);
}

/** The same, read by the number of its row in the ledger. */
export function DecisionOf({ ledger }: { ledger: number }) {
	const found = useLive(["usage", "request", ledger], [], () =>
		read(api.usage.requests[":id"].$get({ param: { id: String(ledger) } })),
	);
	if (found.error) return <Problem error={found.error} retry={found.refetch} />;
	if (!found.data) return <Loading>Reading how it was routed.</Loading>;
	const { decision, names, source } = found.data;
	if (decision) return <DecisionView decision={decision} names={names} />;
	return (
		<p className="text-muted-foreground">
			{source === "hub"
				? "How this was routed wasn't kept."
				: "Read from that program's own log. It chose the model itself."}
		</p>
	);
}
