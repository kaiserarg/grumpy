import { Heading } from "@/components/Heading";
import { Site } from "@/components/Site";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { privacy, terms } from "@/content";

function Legal({ title, notice, sections }: typeof terms) {
	return (
		<Site title={title}>
			<article className="max-w-2xl pt-12 md:pt-20">
				<Heading className="text-3xl font-semibold tracking-tight">{title}</Heading>
				<Alert className="mt-8">
					<AlertTitle>Not written yet</AlertTitle>
					<AlertDescription>{notice}</AlertDescription>
				</Alert>
				<h2 className="mt-12 text-lg font-semibold">What this page has to cover</h2>
				<dl className="mt-6 space-y-6">
					{sections.map((section) => (
						<div key={section.title}>
							<dt className="font-medium">{section.title}</dt>
							<dd className="mt-1 text-muted-foreground">{section.text}</dd>
						</div>
					))}
				</dl>
			</article>
		</Site>
	);
}

export const Terms = () => <Legal {...terms} />;
export const Privacy = () => <Legal {...privacy} />;
