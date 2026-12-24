import { Link } from "react-router";
import { Heading } from "@/components/Heading";
import { Site } from "@/components/Site";
import { Button } from "@/components/ui/button";
import { landing } from "@/content";

export function Landing() {
	const { headline, promise, picture, features, closing } = landing;
	return (
		<Site>
			<section className="max-w-2xl pt-20 pb-24 md:pt-32 md:pb-36">
				<Heading className="text-4xl font-semibold tracking-tight text-balance md:text-5xl md:leading-[1.1]">
					{headline}
				</Heading>
				<p className="mt-6 max-w-xl text-lg text-pretty text-muted-foreground">{promise}</p>
				<div className="mt-10 flex flex-wrap gap-3">
					<Button size="lg" asChild>
						<Link to="/signup">Create an account</Link>
					</Button>
					<Button size="lg" variant="outline" asChild>
						<Link to="/pricing">See pricing</Link>
					</Button>
				</div>
			</section>
			{picture && (
				<img {...picture} alt={picture.alt} className="mb-24 h-auto w-full rounded-xl border" />
			)}
			<section className="grid gap-x-12 gap-y-8 border-t pt-12 md:grid-cols-[1fr_2fr]">
				<h2 className="max-w-60 text-xl font-semibold tracking-tight text-balance">
					{features.title}
				</h2>
				<dl className="grid gap-x-12 gap-y-10 sm:grid-cols-2">
					{features.items.map(({ title, text }) => (
						<div key={title}>
							<dt className="font-medium">{title}</dt>
							<dd className="mt-1.5 text-pretty text-muted-foreground">{text}</dd>
						</div>
					))}
				</dl>
			</section>
			<section className="mt-24 flex flex-col items-start gap-6 border-t pt-12 md:flex-row md:items-center md:justify-between">
				<h2 className="text-xl font-semibold tracking-tight">{closing}</h2>
				<Button size="lg" asChild>
					<Link to="/signup">Get started</Link>
				</Button>
			</section>
		</Site>
	);
}
