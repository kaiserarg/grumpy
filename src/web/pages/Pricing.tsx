import { useState } from "react";
import { Link } from "react-router";
import { Heading } from "@/components/Heading";
import { PlanList } from "@/components/PlanList";
import { Site } from "@/components/Site";
import { Button } from "@/components/ui/button";
import { pricing } from "@/content";
import { useMe } from "@/lib/me";
import { FREE, type Interval } from "../../shared/plans";

export function Pricing() {
	const { me } = useMe();
	const [interval, setInterval] = useState<Interval>("month");
	return (
		<Site title={pricing.title}>
			<div className="pt-12 md:pt-20">
				<Heading className="text-3xl font-semibold tracking-tight md:text-4xl">
					{pricing.title}
				</Heading>
				<p className="mt-4 mb-10 max-w-xl text-lg text-pretty text-muted-foreground">
					{pricing.intro}
				</p>
				<PlanList
					heading="h2"
					interval={interval}
					onInterval={setInterval}
					action={(plan) =>
						plan.id === FREE.id ? (
							<Button size="lg" variant="outline" asChild>
								<Link to={me ? "/" : "/signup"}>{me ? "Open the app" : "Start free"}</Link>
							</Button>
						) : (
							<Button size="lg" asChild>
								<Link to={`/billing?interval=${interval}`}>Choose {plan.name}</Link>
							</Button>
						)
					}
				/>
				{pricing.note && <p className="mt-6 text-sm text-muted-foreground">{pricing.note}</p>}
			</div>
		</Site>
	);
}
