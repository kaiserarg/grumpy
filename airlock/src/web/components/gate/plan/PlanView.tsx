import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Plan, Preview } from "../../../../gate/messages";
import { Asked } from "./Asked";
import { Diff } from "./Diff";
import { Exact } from "./Exact";
import { hasUnseen } from "./exact";
import { amount, gapsIn, hidesSecrets } from "./gaps";
import { diffLines } from "./lines";
import { RowChanges } from "./RowChanges";

/** How much a phone draws at once. The rest is one press away, and `onFolded` tells the page. */
const FIRST_LINES = 400;
const FIRST_ROWS = 100;
const STEP = 2000;

/**
 * Everything a plan says will happen: the request, then before and after. It calls no API.
 * `onFolded` says whether some of it is still behind a button.
 */
export function PlanView({ plan, onFolded }: { plan: Plan; onFolded?: (folded: boolean) => void }) {
	const { preview, operation } = plan;
	const gaps = gapsIn(plan);
	// A file's path stands above its lines, unless the server found another one than was asked for.
	// An undo has nothing to say but the id of what it takes back, which the page links to.
	const namesItself =
		operation.kind === "undo" ||
		(preview.type === "file" && "path" in operation && operation.path === preview.path);
	const unseen = useMemo(() => hasUnseen([preview, operation]), [preview, operation]);
	return (
		<div className="space-y-5">
			{!namesItself && <Asked operation={operation} />}
			{unseen && (
				<p className="text-sm">
					<strong className="font-semibold">Contains characters that can't be seen.</strong> They
					are shown by name, in small boxes.
				</p>
			)}
			{hidesSecrets(plan) && (
				<p className="text-sm">
					<strong className="font-semibold">Contains hidden parts.</strong> The server replaced what
					looked like a secret. It recognizes many, not all.
				</p>
			)}
			{preview.type === "file" && <FileChange preview={preview} plan={plan} onFolded={onFolded} />}
			{preview.type === "rows" && <Rows preview={preview} onFolded={onFolded} />}
			{preview.type === "container" && <Container preview={preview} onFolded={onFolded} />}
			{preview.type === "look" && <Look onFolded={onFolded} />}
			{gaps.length > 0 && (
				<ul className="space-y-1 rounded-md border border-foreground/30 px-3 py-2 text-sm font-medium">
					{gaps.map((gap) => (
						<li key={gap}>{gap}</li>
					))}
				</ul>
			)}
		</div>
	);
}

type Part<T extends Preview["type"]> = {
	preview: Extract<Preview, { type: T }>;
	onFolded?: (folded: boolean) => void;
};

/** Counts how much is drawn, and tells the page while there is more. */
function useLimit(first: number, total: number, onFolded?: (folded: boolean) => void) {
	const [limit, setLimit] = useState(first);
	const left = Math.max(0, total - limit);
	useEffect(() => onFolded?.(left > 0), [left > 0, onFolded]);
	return { limit, left, more: () => setLimit(limit + STEP) };
}

function More({ left, one, onClick }: { left: number; one: string; onClick: () => void }) {
	if (!left) return null;
	return (
		<Button variant="outline" className="w-full" onClick={onClick}>
			Show {left > STEP ? amount(STEP, `more ${one}`) : `the last ${amount(left, one)}`}
		</Button>
	);
}

function FileChange({ preview, plan, onFolded }: Part<"file"> & { plan: Plan }) {
	const { path, before, after, mode } = preview;
	const lines = useMemo(() => diffLines(before ?? "", after ?? ""), [before, after]);
	const { limit, left, more } = useLimit(FIRST_LINES, lines.length, onFolded);
	const shown = useMemo(() => lines.slice(0, limit), [lines, limit]);
	const count = (type: string) => lines.filter((line) => line.type === type).length;
	const what =
		plan.before === null
			? "New file"
			: plan.after === null
				? "The whole file is deleted"
				: "The file changes";
	return (
		<section aria-label="Before and after" className="space-y-2">
			<p className="text-sm">
				<Exact className="font-mono text-[0.92em] font-medium">{path}</Exact>
				<span className="mt-0.5 block text-muted-foreground">
					{what}: {amount(count("removed"), "line")} removed, {amount(count("added"), "line")} added
					{mode && `. Mode ${mode}`}
				</span>
			</p>
			{lines.length > 0 && <Diff lines={shown} label="Lines before and after" />}
			{!lines.length && <p className="text-sm">There is no text to compare.</p>}
			<More left={left} one="line" onClick={more} />
		</section>
	);
}

function Rows({ preview, onFolded }: Part<"rows">) {
	const { limit, left, more } = useLimit(FIRST_ROWS, preview.changes.length, onFolded);
	return (
		<section aria-label="Before and after" className="space-y-2">
			<p className="text-sm">
				<Exact className="font-mono text-[0.92em] font-medium">{preview.table}</Exact>
				<span className="mt-0.5 block text-muted-foreground">
					{amount(preview.changes.length + preview.more, "row")}
				</span>
			</p>
			<RowChanges preview={preview} limit={limit} />
			<More left={left} one="row" onClick={more} />
		</section>
	);
}

function Container({ preview, onFolded }: Part<"container">) {
	useEffect(() => onFolded?.(false), [onFolded]);
	const { name, image, from, to } = preview;
	return (
		<section aria-label="Before and after" className="space-y-2 text-sm">
			<p>
				<Exact className="font-mono text-[0.92em] font-medium">{name}</Exact>
				<span className="mt-0.5 block text-muted-foreground">
					Image <Exact>{image}</Exact>
				</span>
			</p>
			<p className="flex flex-wrap gap-x-6 gap-y-1 rounded-md border px-3 py-2">
				<span>
					Now: <Exact className="font-medium">{from}</Exact>
				</span>
				<span>
					Afterwards: <Exact className="font-medium">{to}</Exact>
				</span>
			</p>
		</section>
	);
}

function Look({ onFolded }: Pick<Part<"look">, "onFolded">) {
	useEffect(() => onFolded?.(false), [onFolded]);
	return (
		<p className="text-sm">
			<strong className="font-semibold">Nothing changes.</strong> The agent gets to read the answer.
		</p>
	);
}
