import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import type { Preview } from "../../../../gate/messages";
import { Exact, Value } from "./Exact";

type Rows = Extract<Preview, { type: "rows" }>;
type Change = Rows["changes"][number];
type Cells = Change["before"];

const what = ({ before, after }: Change) => (!before ? "added" : !after ? "deleted" : "changed");
const WORDS = { added: "Added", deleted: "Deleted", changed: "Changed" };
/** Missing on one side counts as a difference, so nothing slips by unmarked. */
const differs = ({ before, after }: Change, at: number) =>
	!!before && !!after && before[at] !== after[at];

/** Rows of a table before and after: a table, or a card for each row on a phone. */
export function RowChanges({ preview, limit }: { preview: Rows; limit: number }) {
	const isPhone = useIsMobile();
	const changes = preview.changes.slice(0, limit);
	return isPhone ? (
		<ul aria-label="Rows" className="space-y-3">
			{changes.map((change, index) => (
				<RowCard key={index} change={change} preview={preview} />
			))}
		</ul>
	) : (
		<RowTable changes={changes} preview={preview} />
	);
}

function RowCard({ change, preview: { columns, key } }: { change: Change; preview: Rows }) {
	const cells = change.before ?? change.after;
	const isKey = (column: string) => key.includes(column);
	const all = columns.map((column, at) => ({ column, at, changed: differs(change, at) }));
	const kind = what(change);
	// A key that changes is shown with both values below, like any other cell.
	const first = all.filter(({ changed }) => changed);
	const rest = all.filter(({ column, changed }) => !changed && !isKey(column));
	return (
		<li className="overflow-hidden rounded-md border">
			<p className="flex items-baseline justify-between gap-3 border-b bg-muted/60 px-3 py-2 text-sm">
				<span className="min-w-0 font-mono font-medium">
					{all
						.filter(({ column }) => isKey(column))
						.map(({ column, at }) => (
							<span key={column} className="mr-3">
								<Exact>{column}</Exact> <Value>{cells?.[at]}</Value>
							</span>
						))}
				</span>
				<span className="shrink-0 text-xs">{WORDS[kind]}</span>
			</p>
			<dl className="divide-y text-sm">
				{(kind === "changed" ? first : rest).map(({ column, at }) => (
					<div key={column} className="grid grid-cols-[minmax(5rem,2fr)_5fr] gap-3 px-3 py-1.5">
						<dt className="text-xs leading-5">
							<Exact>{column}</Exact>
						</dt>
						<dd className="min-w-0 font-mono text-[0.8125rem]">
							<Cell change={change} at={at} />
						</dd>
					</div>
				))}
			</dl>
			{kind === "changed" && rest.length > 0 && (
				<p className="flex flex-wrap gap-x-3 border-t px-3 py-1.5 text-xs text-muted-foreground">
					Stays:
					{rest.map(({ column, at }) => (
						<span key={column} className="min-w-0">
							<Exact>{column}</Exact>{" "}
							<span className="font-mono text-foreground">
								<Value>{cells?.[at]}</Value>
							</span>
						</span>
					))}
				</p>
			)}
			{kind === "changed" && !first.length && (
				<p className="border-t px-3 py-2 text-xs">Every value shown stays the same.</p>
			)}
		</li>
	);
}

function RowTable({ changes, preview: { columns, key } }: { changes: Change[]; preview: Rows }) {
	return (
		// The table scrolls sideways inside its own box, which the keyboard must be able to reach.
		// biome-ignore lint/a11y/noNoninteractiveTabindex: see above
		<section aria-label="Rows" tabIndex={0} className="overflow-x-auto rounded-md border">
			<Table className="text-[0.8125rem]">
				<TableHeader>
					<TableRow>
						<TableHead>
							<span className="sr-only">What happens</span>
						</TableHead>
						{columns.map((column) => (
							<TableHead key={column}>
								<Exact>{column}</Exact>
								{key.includes(column) && (
									<span className="ml-1.5 text-xs font-normal text-muted-foreground">key</span>
								)}
							</TableHead>
						))}
					</TableRow>
				</TableHeader>
				<TableBody>
					{changes.map((change, index) => (
						<TableRow key={index} className="align-top hover:bg-transparent">
							<TableCell className="text-xs">{WORDS[what(change)]}</TableCell>
							{columns.map((column, at) => (
								<TableCell key={column} className="max-w-96 min-w-20 font-mono whitespace-normal">
									<Cell change={change} at={at} />
								</TableCell>
							))}
						</TableRow>
					))}
				</TableBody>
			</Table>
		</section>
	);
}

function Cell({ change, at }: { change: Change; at: number }) {
	const { before, after } = change;
	if (before && after && !differs(change, at)) return <Value>{before[at]}</Value>;
	return (
		<>
			{before && <Side cells={before} at={at} removed />}
			{after && <Side cells={after} at={at} />}
		</>
	);
}

function Side({
	cells,
	at,
	removed,
}: {
	cells: NonNullable<Cells>;
	at: number;
	removed?: boolean;
}) {
	const Tag = removed ? "del" : "ins";
	return (
		<Tag
			className={cn(
				"flex gap-1.5 px-1.5 py-0.5 no-underline",
				removed ? "bg-removed text-removed-foreground" : "bg-added text-added-foreground",
			)}
		>
			<span aria-hidden className="shrink-0 font-semibold select-none">
				{removed ? "-" : "+"}
			</span>
			<span className="sr-only">{removed ? "Before: " : "After: "}</span>
			<span className="min-w-0">
				<Value>{cells[at]}</Value>
			</span>
		</Tag>
	);
}
