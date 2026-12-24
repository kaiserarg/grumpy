import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { PlanView, Risk } from "@/components/gate/plan";
import { StateBadge } from "@/components/gate/ui";
import { Heading } from "@/components/Heading";
import { Site } from "@/components/Site";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { demo } from "@/content";
import {
	AGENT,
	afterApproval,
	afterDenial,
	afterKeeping,
	afterUndo,
	changePlan,
	type Entry,
	investigation,
	SERVER,
	undoPlan,
} from "@/demo/story";
import { cn } from "@/lib/utils";
import type { Plan } from "../../gate/messages";

/** Time to read a step before the next one comes. */
const PAUSE = 1400;
const RUNNING = 900;

type Stage = "start" | "looking" | "change" | "changing" | "changed" | "undo" | "undoing" | "end";

/** A made-up run of the product, with its real screens for the plan. It calls no API. */
export function Demo() {
	const [stage, setStage] = useState<Stage>("start");
	const [entries, setEntries] = useState<Entry[]>([]);
	const add = (entry: Entry) => setEntries((before) => [...before, entry]);

	useEffect(() => {
		const next = (after: number, then: () => void) => {
			const timer = setTimeout(then, after);
			return () => clearTimeout(timer);
		};
		if (stage === "looking") {
			const entry = investigation[entries.length];
			return next(entries.length ? PAUSE : 0, () =>
				entry ? setEntries((before) => [...before, entry]) : setStage("change"),
			);
		}
		if (stage === "changing") {
			return next(RUNNING, () => {
				setEntries((before) => [...before, afterApproval]);
				setStage("changed");
			});
		}
		if (stage === "undoing") {
			return next(RUNNING, () => {
				setEntries((before) => [...before, afterUndo]);
				setStage("end");
			});
		}
	}, [stage, entries.length]);

	const start = () => {
		setEntries([]);
		setStage("looking");
	};
	const deny = (entry: Entry) => {
		add(entry);
		setStage("end");
	};

	return (
		<Site title={demo.title}>
			<header className="max-w-2xl pt-12 pb-10 md:pt-16">
				<Badge variant="outline" className="rounded-sm">
					Simulated
				</Badge>
				<Heading className="mt-4 text-3xl font-semibold tracking-tight text-balance">
					{demo.title}
				</Heading>
				<p className="mt-4 text-pretty text-muted-foreground">{demo.intro}</p>
				{stage === "start" && (
					<Button size="lg" className="mt-8" onClick={start}>
						Start the demo
					</Button>
				)}
			</header>
			{stage !== "start" && (
				<div className="grid items-start gap-10 lg:grid-cols-[2fr_3fr]">
					<Session entries={entries} working={stage === "looking"} />
					<YourSide key={stage === "changing" ? "change" : stage === "undoing" ? "undo" : stage}>
						{stage === "looking" && (
							<p className="text-sm text-muted-foreground">
								Nothing needs you yet. The agent is only looking around.
							</p>
						)}
						{(stage === "change" || stage === "changing") && (
							<Ask
								plan={changePlan}
								askedBy={AGENT}
								running={stage === "changing"}
								onApprove={() => setStage("changing")}
								onDeny={() => deny(afterDenial)}
							/>
						)}
						{stage === "changed" && (
							<>
								<p className="flex flex-wrap items-center gap-3">
									<StateBadge state="done" />
									<span className="font-medium">{changePlan.summary}</span>
								</p>
								<p className="text-sm text-muted-foreground">
									Changed your mind? An undo is a change too, so you see it first.
								</p>
								<Button variant="outline" onClick={() => setStage("undo")}>
									Undo
								</Button>
							</>
						)}
						{(stage === "undo" || stage === "undoing") && (
							<Ask
								plan={undoPlan}
								askedBy="You"
								running={stage === "undoing"}
								onApprove={() => setStage("undoing")}
								onDeny={() => deny(afterKeeping)}
							/>
						)}
						{stage === "end" && (
							<>
								<p className="font-medium">{demo.end.title}</p>
								<p className="text-sm text-pretty text-muted-foreground">
									{demo.end.text}{" "}
									<Link to="/limits" className="text-foreground underline underline-offset-4">
										What it doesn't protect
									</Link>
								</p>
								<div className="flex flex-wrap gap-3">
									<Button asChild>
										<Link to="/signup">Create an account</Link>
									</Button>
									<Button variant="outline" onClick={start}>
										Start again
									</Button>
								</div>
							</>
						)}
					</YourSide>
				</div>
			)}
		</Site>
	);
}

function Session({ entries, working }: { entries: Entry[]; working: boolean }) {
	return (
		<section aria-labelledby="session">
			<h2 id="session" className="border-b pb-3 font-semibold">
				The agent's session
			</h2>
			<div role="log" aria-label="The agent's session">
				<ol className="divide-y">
					{entries.map((entry, index) => (
						<li key={index} className="space-y-1.5 py-4 text-sm">
							<p className="text-xs text-muted-foreground">
								{{ you: "You", agent: "Agent", door: "Through the door" }[entry.from]}
							</p>
							{entry.asked && <p className="font-medium">{entry.asked}</p>}
							{entry.code && (
								<pre className="rounded-md border bg-muted/50 px-3 py-2 font-mono text-[0.8125rem] whitespace-pre-wrap wrap-anywhere">
									{entry.code}
								</pre>
							)}
							<p className={cn(entry.asked && "text-muted-foreground")}>{entry.text}</p>
						</li>
					))}
				</ol>
			</div>
			{working && <p className="py-4 text-sm text-muted-foreground">Working…</p>}
		</section>
	);
}

/** What is asked of the visitor. On a phone it is below the session, so it is brought into view. */
function YourSide({ children }: { children: ReactNode }) {
	const section = useRef<HTMLElement>(null);
	useEffect(() => {
		const { top } = section.current?.getBoundingClientRect() ?? { top: 0 };
		if (top > innerHeight * 0.6 || top < 0) section.current?.scrollIntoView();
	}, []);
	return (
		<section ref={section} aria-labelledby="yours" className="scroll-mt-4 space-y-5">
			<h2 id="yours" className="border-b pb-3 font-semibold">
				What you see
			</h2>
			{children}
		</section>
	);
}

function Ask({
	plan,
	askedBy,
	running,
	onApprove,
	onDeny,
}: {
	plan: Plan;
	askedBy: string;
	running: boolean;
	onApprove: () => void;
	onDeny: () => void;
}) {
	return (
		<>
			<StateBadge state={running ? "approved" : "waiting"} />
			<h3 className="text-xl font-semibold tracking-tight">{plan.summary}</h3>
			<dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-1.5 text-sm">
				<dt className="text-muted-foreground">Server</dt>
				<dd>{SERVER}</dd>
				<dt className="text-muted-foreground">Asked by</dt>
				<dd>{askedBy}</dd>
				<dt className="text-muted-foreground">Why it waits</dt>
				<dd>{plan.decision.reason}</dd>
			</dl>
			<Risk plan={plan} />
			{/* It scrolls in its own box, which the keyboard must be able to reach. */}
			<section
				aria-label="What would change"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: see above
				tabIndex={0}
				className="relative max-h-112 overflow-y-auto border-b"
			>
				<PlanView plan={plan} />
			</section>
			<div className="flex flex-col gap-3 md:flex-row">
				<Button
					className="h-12 text-base md:h-10 md:min-w-40 md:text-sm"
					disabled={running}
					onClick={onApprove}
				>
					Approve
				</Button>
				<Button
					variant="outline"
					className="h-12 text-base md:h-10 md:min-w-40 md:text-sm"
					disabled={running}
					onClick={onDeny}
				>
					Deny
				</Button>
			</div>
		</>
	);
}
