import type { ReactNode } from "react";
import {
	FREE,
	formatPrice,
	type Interval,
	includes,
	PLANS,
	type Plan,
	priceOf,
} from "../../shared/plans";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";

/** Every plan side by side, or below each other where it's narrow. `action` makes a plan's button. */
export function PlanList({
	interval,
	onInterval,
	heading: Heading,
	action,
}: {
	interval: Interval;
	onInterval: (interval: Interval) => void;
	heading: "h2" | "h4";
	action: (plan: Plan) => ReactNode;
}) {
	return (
		<div className="@container space-y-8">
			<ToggleGroup
				type="single"
				variant="outline"
				spacing={0}
				aria-label="How often to pay"
				value={interval}
				onValueChange={(value) => value && onInterval(value as Interval)}
			>
				<ToggleGroupItem value="month" className="px-3!">
					Monthly
				</ToggleGroupItem>
				<ToggleGroupItem value="year" className="px-3!">
					Yearly
				</ToggleGroupItem>
			</ToggleGroup>
			<div className="divide-y border-y @2xl:grid @2xl:grid-cols-3 @2xl:divide-x @2xl:divide-y-0">
				{PLANS.map((plan) => (
					<section
						key={plan.id}
						aria-labelledby={`plan-${plan.id}`}
						className="flex flex-col items-start py-8 @2xl:px-6 @2xl:first:pl-0 @2xl:last:pr-0 @4xl:px-8"
					>
						<Heading id={`plan-${plan.id}`} className="font-semibold">
							{plan.name}
						</Heading>
						<p className="mt-1 text-muted-foreground">{plan.description}</p>
						<p className="mt-6">
							<span className="text-3xl font-semibold tracking-tight tabular-nums">
								{formatPrice(priceOf(plan, interval))}
							</span>
							{plan.id !== FREE.id && <span className="text-muted-foreground"> a {interval}</span>}
						</p>
						<p className="mt-1 min-h-5 text-sm text-muted-foreground">
							{priceNote(plan, interval)}
						</p>
						<ul className="mt-6 mb-8 flex-1 space-y-2">
							{includes(plan).map((line) => (
								<li key={line}>{line}</li>
							))}
						</ul>
						{action(plan)}
					</section>
				))}
			</div>
		</div>
	);
}

function priceNote(plan: Plan, interval: Interval) {
	if (plan.id === FREE.id) return "No card needed";
	if (interval === "month") {
		return `Or ${formatPrice(plan.yearly)} ${plan.foundingYear ? "for the founding year" : "a year"}`;
	}
	const saved = 12 * plan.monthly - plan.yearly;
	if (saved <= 0) return null;
	return plan.foundingYear
		? `Founding year, saves ${formatPrice(saved)}`
		: `${formatPrice(saved)} less than paying monthly`;
}
