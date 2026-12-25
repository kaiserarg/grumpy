import { Heading } from "@/components/Heading";
import { Site } from "@/components/Site";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { limits, preview } from "@/content";

/** What the product doesn't protect against, said before anyone relies on it. */
export function Limits() {
	return (
		<Site title={limits.title}>
			<article className="max-w-2xl pt-12 md:pt-20">
				<Heading className="text-3xl font-semibold tracking-tight">{limits.title}</Heading>
				<p className="mt-4 text-lg text-pretty text-muted-foreground">{limits.intro}</p>
				<Alert className="mt-8">
					<AlertTitle>{preview.short}</AlertTitle>
					<AlertDescription>{preview.rest}</AlertDescription>
				</Alert>
				{limits.sections.map(({ title, text, list }) => (
					<section key={title} className="mt-10">
						<h2 className="text-lg font-semibold tracking-tight">{title}</h2>
						<p className="mt-2 text-pretty">{text}</p>
						{list && (
							<ul className="mt-4 list-disc space-y-2 pl-5 marker:text-muted-foreground">
								{list.map((item) => (
									<li key={item} className="text-pretty">
										{item}
									</li>
								))}
							</ul>
						)}
					</section>
				))}
			</article>
		</Site>
	);
}
