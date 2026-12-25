import { Link } from "react-router";
import { PlanView } from "@/components/gate/plan";
import { StateBadge } from "@/components/gate/ui";
import { Heading } from "@/components/Heading";
import { Site } from "@/components/Site";
import { Button } from "@/components/ui/button";
import { landing, preview } from "@/content";
import { examplePlan } from "@/demo/example";

const section = "grid gap-x-12 gap-y-8 border-t pt-12 pb-20 md:grid-cols-[1fr_2fr]";
const sectionTitle = "max-w-60 text-xl font-semibold tracking-tight text-balance";

export function Landing() {
	const { headline, promise, example, steps, operations, limits, closing } = landing;
	return (
		<Site>
			<section className="max-w-2xl pt-16 pb-16 md:pt-28 md:pb-20">
				<Heading className="text-4xl font-semibold tracking-tight text-balance md:text-5xl md:leading-[1.1]">
					{headline}
				</Heading>
				<p className="mt-6 max-w-xl text-lg text-pretty text-muted-foreground">{promise}</p>
				<div className="mt-10 flex flex-wrap gap-3">
					<Button size="lg" asChild>
						<Link to="/demo">Try the demo</Link>
					</Button>
					<Button size="lg" variant="outline" asChild>
						<Link to="/signup">Create an account</Link>
					</Button>
				</div>
				<p className="mt-6 text-sm text-pretty">
					<strong className="font-semibold">{preview.short}</strong> {preview.rest}
				</p>
			</section>
			<section className={section}>
				<div>
					<h2 className={sectionTitle}>{example.title}</h2>
					<p className="mt-3 text-sm text-pretty text-muted-foreground">{example.text}</p>
				</div>
				<div className="min-w-0 space-y-4 rounded-lg border p-4 md:p-6">
					<p className="flex flex-wrap items-center justify-between gap-2 text-sm">
						<StateBadge state="waiting" />
						<span className="text-muted-foreground">Simulated example</span>
					</p>
					<PlanView plan={examplePlan} />
				</div>
			</section>
			<section className={section}>
				<h2 className={sectionTitle}>{steps.title}</h2>
				<ol className="space-y-8">
					{steps.items.map(({ title, text }, index) => (
						<li key={title} className="grid grid-cols-[2rem_1fr]">
							<span aria-hidden className="font-mono text-sm leading-6 text-muted-foreground">
								{index + 1}
							</span>
							<div>
								<h3 className="font-medium">{title}</h3>
								<p className="mt-1.5 text-pretty text-muted-foreground">{text}</p>
							</div>
						</li>
					))}
				</ol>
			</section>
			<section className={section}>
				<div>
					<h2 className={sectionTitle}>{operations.title}</h2>
					<p className="mt-3 text-sm text-pretty text-muted-foreground">{operations.text}</p>
				</div>
				<dl className="divide-y border-y">
					{operations.items.map(({ what, how, undo }) => (
						<div key={what} className="grid gap-x-6 gap-y-1 py-3 sm:grid-cols-[1fr_1fr]">
							<dt className="font-medium">{what}</dt>
							<dd className="text-sm text-muted-foreground sm:leading-6">
								{how} {undo}
							</dd>
						</div>
					))}
				</dl>
			</section>
			<section className={section}>
				<h2 className={sectionTitle}>{limits.title}</h2>
				<div className="space-y-4 text-pretty">
					<p>{limits.text}</p>
					<Link to="/limits" className="inline-block font-medium underline underline-offset-4">
						{limits.link}
					</Link>
				</div>
			</section>
			<section className="flex flex-col items-start gap-6 border-t pt-12 md:flex-row md:items-center md:justify-between">
				<h2 className="text-xl font-semibold tracking-tight">{closing}</h2>
				<Button size="lg" asChild>
					<Link to="/demo">Try the demo</Link>
				</Button>
			</section>
		</Site>
	);
}
