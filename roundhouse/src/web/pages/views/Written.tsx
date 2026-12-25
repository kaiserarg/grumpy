import { cn } from "cn";
import { Link } from "react-router";
import { type Bit, type Block, blocksOf, type Fact, hasChanged, type View } from "../../../shared/views.ts";
import { Lamp } from "../../ui/index.tsx";
import { Glyph } from "../memory/Picture.tsx";
import { stateWords } from "../memory/words.ts";

/* biome-ignore-start lint/suspicious/noArrayIndexKey: the text only grows at its end, so a place can stand for a name */
type Props = { view: View; here: string; chosen: string | null };
type Known = Omit<Props, "view"> & { facts: Map<number, Fact>; writing: boolean };

/** The page: its text with the facts it names, what changed under it where it matters, and the facts as a list. */
export function Written({ view, here, chosen }: Props) {
	const known: Known = {
		here,
		chosen,
		writing: view.writing,
		facts: new Map(view.facts.map((fact) => [fact.n, fact])),
	};
	// The title is over the page already.
	const blocks = blocksOf(view.body).filter(({ type }) => type !== "title");
	const news = firstNamed(blocks, view.facts.filter(hasChanged));
	return (
		<>
			<div className="grid grid-cols-[minmax(0,1fr)] gap-3 text-[0.9375rem]/relaxed" data-slot="written">
				{runs(blocks).map((run, i) =>
					run[0]!.type === "item" ? (
						<ul key={i} className="grid list-disc gap-1.5 pl-5 marker:text-muted-foreground">
							{run.map((block, j) => (
								<li key={j}>
									<Said block={block} known={known} changed={news.get(block)} />
								</li>
							))}
						</ul>
					) : run[0]!.type === "heading" ? (
						<h3 key={i} className="mt-3 font-semibold">
							<Bits bits={run[0]!.bits} known={known} />
						</h3>
					) : (
						<div key={i}>
							<Said block={run[0]!} known={known} changed={news.get(run[0]!)} />
						</div>
					),
				)}
			</div>
			{view.facts.length > 0 && (
				<section className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-2 border-t pt-4">
					<h3 className="font-semibold">The facts it comes from</h3>
					<ol className="grid gap-1.5" aria-label="The facts it comes from">
						{view.facts.map((fact) => (
							<li key={fact.n} className="grid grid-cols-[1.75rem_minmax(0,1fr)]">
								<span className="text-muted-foreground tabular-nums">{fact.n}</span>
								<span>
									<Link
										to={`${here}?piece=${fact.id}`}
										aria-current={chosen === fact.id || undefined}
										className="underline-offset-3 hover:underline aria-[current]:font-medium"
									>
										{fact.claim}
									</Link>
									{fact.now !== "holds" && (
										<Glyph state={fact.now} className="ml-2 inline-flex align-bottom text-xs">
											{stateWords[fact.now]}
										</Glyph>
									)}
								</span>
							</li>
						))}
					</ol>
				</section>
			)}
			{view.fresh.length > 0 && (
				<section className="grid grid-cols-[minmax(0,1fr)] gap-2">
					<h3 className="font-semibold">Learned since</h3>
					<ul className="grid gap-1.5" aria-label="Learned since">
						{view.fresh.map((one) => (
							<li key={one.id}>
								<Link to={`${here}?piece=${one.id}`} className="underline-offset-3 hover:underline">
									{one.claim}
								</Link>
							</li>
						))}
					</ul>
				</section>
			)}
		</>
	);
}

/** Items that follow each other are one list. */
function runs(blocks: Block[]): Block[][] {
	const all: Block[][] = [];
	for (const block of blocks) {
		const before = all.at(-1);
		if (block.type === "item" && before?.[0]?.type === "item") before.push(block);
		else all.push([block]);
	}
	return all;
}

/** Where each fact that changed is named first: told once, and only marked after that. */
function firstNamed(blocks: Block[], changed: Fact[]): Map<Block, Fact[]> {
	const found = new Map<Block, Fact[]>();
	for (const fact of changed) {
		const first = blocks.find(({ bits }) =>
			bits.some((bit) => bit.type === "cite" && bit.to.includes(String(fact.n))),
		);
		if (first) found.set(first, [...(found.get(first) ?? []), fact]);
	}
	return found;
}

function Said({ block, known, changed }: { block: Block; known: Known; changed: Fact[] | undefined }) {
	return (
		<>
			<Bits bits={block.bits} known={known} />
			{!block.backed && !known.writing && (
				<span className="ml-1.5 text-muted-foreground text-xs" title="This statement names no fact.">
					No source
				</span>
			)}
			{changed?.map((fact) => (
				<div key={fact.n} className="mt-1 text-sm" data-slot="changed">
					<Lamp state="look">{became(fact, known.here)}</Lamp>
				</div>
			))}
		</>
	);
}

function became(fact: Fact, here: string) {
	if (fact.newer)
		return (
			<>
				Now:{" "}
				<Link to={`${here}?piece=${fact.newer.id}`} className="underline underline-offset-3">
					{fact.newer.claim}
				</Link>
			</>
		);
	if (fact.now === "holds") return `Fact ${fact.n} was in doubt, and holds again.`;
	return `Fact ${fact.n} ${fact.now === "check" || fact.now === "shaken" ? "is in doubt now" : "no longer holds"}. ${fact.because ?? ""}`;
}

const Bits = ({ bits, known }: { bits: Bit[]; known: Known }) =>
	bits.map((bit, i) => {
		if (bit.type === "cite")
			return (
				<span key={i} className="whitespace-nowrap">
					{bit.to.map(Number).map((n) => (
						<Cite key={n} n={n} known={known} />
					))}
				</span>
			);
		if (bit.type === "strong") return <strong key={i}>{bit.text}</strong>;
		if (bit.type === "code")
			return (
				<code key={i} className="wrap-anywhere text-[0.8125rem]">
					{bit.text}
				</code>
			);
		return <span key={i}>{bit.text}</span>;
	});
/* biome-ignore-end lint/suspicious/noArrayIndexKey: the text only grows at its end, so a place can stand for a name */

function Cite({ n, known }: { n: number; known: Known }) {
	const fact = known.facts.get(n);
	const look = "ml-0.5 inline-block rounded px-1 align-[0.1em] text-xs/4 tabular-nums";
	if (!fact) return <span className={cn(look, "bg-muted text-muted-foreground")}>{n}</span>;
	const changed = hasChanged(fact);
	return (
		<Link
			to={`${known.here}?piece=${fact.id}`}
			title={fact.claim}
			aria-label={`Fact ${n}${changed ? ", changed" : ""}: ${fact.claim}`}
			className={cn(
				look,
				"bg-muted hover:bg-accent",
				changed && "bg-transparent text-attention ring-1 ring-attention/60",
				known.chosen === fact.id && "ring-1 ring-foreground",
			)}
		>
			{n}
		</Link>
	);
}
