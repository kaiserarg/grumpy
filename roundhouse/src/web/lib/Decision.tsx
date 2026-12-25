// How a request was routed: who was considered, what ruled each out, and what the scores are made of.
import type { Considered, Decision } from "../../shared/llm.ts";
import { kindNames, modeNames } from "../../shared/llm.ts";
import { Problem } from "../ui/index.tsx";
import { api, read, useLive } from "./data.ts";
import "./Decision.css";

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
		<div className="decision">
			<p>
				{decision.why}{" "}
				<span className="quiet">
					{decision.because ?? `${kindNames[decision.kind]}.`} Mode: {modeNames[decision.mode]}.
				</span>
			</p>
			{fits.length > 0 && (
				// biome-ignore lint/a11y/noNoninteractiveTabindex: on a phone it scrolls sideways, and the keyboard has to as well
				<section className="table-wrap" aria-label="Scores" tabIndex={0}>
					<table className="table">
						<caption className="sr">Models that could take it, best first, scored from 0 to 100</caption>
						<thead>
							<tr>
								<th scope="col">Could take it</th>
								<th scope="col" className="num">
									Score
								</th>
								{parts.map(([key, label]) => (
									<th scope="col" key={key}>
										{label}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{fits.slice(0, shown).map((one) => (
								<tr key={one.model}>
									<td>
										{one.model === decision.chosen ? <strong>{name(one.model)}</strong> : name(one.model)}
									</td>
									<td className="num">{Math.round(one.score * 100)}</td>
									{parts.map(([key]) => (
										<td key={key}>
											{one.parts ? (
												<span className="score">
													<span style={{ width: `${Math.round(one.parts[key] * 100)}%` }} />
													<span className="sr">{Math.round(one.parts[key] * 100)}</span>
												</span>
											) : (
												<span className="quiet">not scored</span>
											)}
										</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</section>
			)}
			{fits.length > shown && <p className="quiet">And {fits.length - shown} more that scored lower.</p>}
			{reasons.size > 0 && (
				<dl>
					{[...reasons].map(([reason, models]) => (
						<div key={reason}>
							<dt>{reason}</dt>
							<dd className="quiet">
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
	if (!found.data) return <p className="quiet">Reading how it was routed.</p>;
	const { decision, names, source } = found.data;
	if (decision) return <DecisionView decision={decision} names={names} />;
	return (
		<p className="quiet">
			{source === "hub"
				? "How this was routed wasn't kept."
				: "Read from that program's own log. It chose the model itself."}
		</p>
	);
}
