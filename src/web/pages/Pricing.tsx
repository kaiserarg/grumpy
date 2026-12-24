import { useState } from "react";
import { Link } from "react-router";
import { Site } from "@/components/Site";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { pricing } from "@/content";
import { useMe } from "@/lib/me";
import { lastWorkspace } from "@/lib/workspace";
import {
	FREE,
	formatPrice,
	type Interval,
	LIMIT_LABELS,
	type LimitName,
	PLANS,
	type Plan,
	priceOf,
} from "../../shared/plans";

const LIMITS = Object.keys(LIMIT_LABELS) as LimitName[];

export function Pricing() {
	const [interval, setInterval] = useState<Interval>("month");
	return (
		<Site title={pricing.title}>
			<div className="pt-12 md:pt-20">
				<h1 className="text-3xl font-semibold tracking-tight md:text-4xl">{pricing.title}</h1>
				<p className="mt-4 max-w-xl text-lg text-pretty text-muted-foreground">{pricing.intro}</p>
				<ToggleGroup
					type="single"
					variant="outline"
					spacing={0}
					aria-label="How often to pay"
					className="mt-10"
					value={interval}
					onValueChange={(value) => value && setInterval(value as Interval)}
				>
					<ToggleGroupItem value="month" className="px-3!">
						Monthly
					</ToggleGroupItem>
					<ToggleGroupItem value="year" className="px-3!">
						Yearly
					</ToggleGroupItem>
				</ToggleGroup>
				<div className="mt-8 divide-y border-y md:grid md:grid-cols-3 md:divide-x md:divide-y-0">
					{PLANS.map((plan) => (
						<PlanColumn key={plan.id} plan={plan} interval={interval} />
					))}
				</div>
				{pricing.note && <p className="mt-6 text-sm text-muted-foreground">{pricing.note}</p>}
			</div>
		</Site>
	);
}

function PlanColumn({ plan, interval }: { plan: Plan; interval: Interval }) {
	const { me } = useMe();
	const workspace = me && lastWorkspace(me);
	const isFree = plan.id === FREE.id;
	const saved = 12 * plan.monthly - plan.yearly;
	const billing = `settings/billing?interval=${interval}`;
	return (
		<section
			aria-labelledby={plan.id}
			className="flex flex-col py-8 md:px-8 md:first:pl-0 md:last:pr-0"
		>
			<h2 id={plan.id} className="font-semibold">
				{plan.name}
			</h2>
			<p className="mt-1 text-muted-foreground">{plan.description}</p>
			<p className="mt-6">
				<span className="text-3xl font-semibold tracking-tight tabular-nums">
					{formatPrice(priceOf(plan, interval))}
				</span>
				{!isFree && <span className="text-muted-foreground"> a {interval}</span>}
			</p>
			<p className="mt-1 min-h-5 text-sm text-muted-foreground">
				{isFree
					? "For as long as you like"
					: interval === "year"
						? saved > 0 && `${formatPrice(saved)} less than paying monthly`
						: `Or ${formatPrice(plan.yearly)} a year`}
			</p>
			<ul className="mt-6 mb-8 flex-1 space-y-2">
				{LIMITS.map((name) => (
					<li key={name}>{LIMIT_LABELS[name](plan.limits[name])}</li>
				))}
			</ul>
			<Button size="lg" variant={isFree ? "outline" : "default"} className="self-start" asChild>
				{workspace ? (
					<Link to={`/w/${workspace.id}/${isFree ? "" : billing}`}>
						{isFree ? "Open the app" : `Choose ${plan.name}`}
					</Link>
				) : (
					<Link to={isFree ? "/signup" : `/signup?plan=${plan.id}&interval=${interval}`}>
						{isFree ? "Start free" : `Choose ${plan.name}`}
					</Link>
				)}
			</Button>
		</section>
	);
}
